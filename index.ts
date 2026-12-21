import { Plugin } from "@opencode/plugin"
import { createHash } from "node:crypto"
import { access, readFile } from "node:fs/promises"
import { basename, resolve } from "node:path"
import { Handoff, type CandidatesResult, type ForkResult, type HandoffGraph, type HandoffKind, type HandoffNode, type HandoffStatus, type LinkResult, type StageWindowInput, type StageWindowResult, type SubagentList, type TagResult, type UnlinkResult, type WindowGroup } from "./rpc"
import { createAutoHandoffManager, parseAutoHandoffOptions, type AutoHandoffCompactionEvent, type AutoHandoffHost, type AutoHandoffManager, type AutoHandoffSession } from "./src/auto-handoff"
import { applyHandoffContinuation, continuationTarget, formatSubagentRerouteNotice, isForkContinuation, lastAssistantText, reportToTarget, resolveLatestContinuation, subagentFallbackBody, withReportRoute } from "./src/continuation"
import { handoffForkText } from "./src/handoff-prompts"
import { parseResultStatus, resultHash, type HandoffResultStatus } from "./src/report"

const KEYS = ["goal", "state", "done", "todo", "branch", "worktree", "acceptance", "forbidden", "next"] as const

type GenericHandoff = Record<(typeof KEYS)[number], string>

type HandoffState = {
  sessionID: string
  prompted: boolean
  contentHash: string
  title?: string
  resultPath?: string
}

type HandoffMeta = {
  parent?: string
  kind?: HandoffKind
  at?: number
  tag?: string
  /** fork 分身：继续原会话工作，不向旧会话回报完成结果。 */
  fork?: boolean
  /** 旧式派单子会话的回报目标；原回报对象交棒后改路到最新继续会话。 */
  reportTo?: string
  /** 旧式派单子会话的结果文件；fork 不再生成。 */
  result?: string
}

type HandoffReport = {
  hash: string
  at: number
  parent: string
  status: HandoffResultStatus
}

type SubagentJobInfo = {
  kind?: string
  status?: string
  sessionID?: string
  childSessionID?: string
  description?: string
  title?: string
  time?: { started?: number; completed?: number }
}

type SessionMetadata = NonNullable<Parameters<Plugin.Context["session"]["update"]>[0]["metadata"]>

type SessionInfo = {
  id: string
  parentID?: string
  agent?: string
  title?: string
  model?: { id?: string; providerID?: string; variant?: string }
  location?: { directory?: string }
  metadata?: Record<string, unknown>
  outcome?: "succeeded" | "failed" | "interrupted"
  archived?: boolean
  time?: { created?: unknown; updated?: unknown; busy?: unknown; idle?: unknown }
}

const PAGE = 200
const MAX_PAGES = 10
const MAX_NODES = 500
const MAX_SUBAGENTS = 500
const WINDOW_KEY = "window-group"
const WINDOW_TTL = 5 * 60_000

function parseGenericHandoff(md: string): GenericHandoff | null {
  const out: Record<string, string> = {}
  for (const key of KEYS) {
    const match = md.match(new RegExp("^\\| `" + key + "` \\| (.*) \\|$", "m"))
    if (!match) return null
    out[key] = match[1].trim()
  }
  return out as GenericHandoff
}

function strip(value: string): string {
  return value.replaceAll("`", "").trim()
}

function firstCode(value: string): string {
  const match = value.match(/`([^`]+)`/)
  return (match ? match[1] : strip(value)).trim()
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function contentHash(path: string, md: string): string {
  return createHash("sha256").update(resolve(path)).update("\0").update(md).digest("hex")
}

function readState(value: unknown): HandoffState | null {
  if (typeof value !== "string") return null
  try {
    const parsed = JSON.parse(value) as Partial<HandoffState>
    if (typeof parsed.sessionID !== "string" || typeof parsed.prompted !== "boolean") return null
    return parsed as HandoffState
  } catch {
    return null
  }
}

async function validateGeneric(handoffPath: string, nextOverride?: string) {
  let md: string
  try {
    md = await readFile(handoffPath, "utf8")
  } catch {
    return { ok: false, errors: [`handoff not found: ${handoffPath}`], handoff: null, hash: "" }
  }

  const handoff = parseGenericHandoff(md)
  if (!handoff) {
    return { ok: false, errors: ["handoff 缺少 9 个字段之一"], handoff: null, hash: "" }
  }

  const errors: string[] = []
  for (const key of KEYS) {
    if (key === "next" && nextOverride?.trim()) continue
    if (!strip(handoff[key])) errors.push(`empty field: ${key}`)
  }

  const branch = firstCode(handoff.branch)
  const worktree = firstCode(handoff.worktree)
  if ((branch.includes("N/A") || worktree.includes("N/A")) && !md.includes("不是 git 仓库")) {
    errors.push("branch/worktree N/A without reason")
  }
  if (worktree.startsWith("/")) {
    try {
      await access(worktree)
    } catch {
      errors.push(`worktree not found: ${worktree}`)
    }
  }

  return { ok: errors.length === 0, errors, handoff, hash: contentHash(handoffPath, md) }
}

function firstHeading(md: string): string | null {
  const match = md.match(/^#\s+(.+)$/m)
  return match ? match[1].trim() : null
}

function millis(value: unknown): number {
  if (typeof value === "number") return value
  if (value instanceof Date) return value.getTime()
  if (value && typeof value === "object") {
    const time = value as { epochMillis?: unknown; epochMilliseconds?: unknown }
    if (typeof time.epochMillis === "number") return time.epochMillis
    if (typeof time.epochMilliseconds === "number") return time.epochMilliseconds
  }
  return 0
}

function metaOf(info: SessionInfo): HandoffMeta {
  const value = info.metadata?.handoff
  if (!value || typeof value !== "object") return {}
  const record = value as Record<string, unknown>
  return {
    parent: typeof record.parent === "string" ? record.parent : undefined,
    kind: record.kind === "pipeline" ? "pipeline" : record.kind === "handoff" ? "handoff" : undefined,
    at: typeof record.at === "number" ? record.at : undefined,
    tag: typeof record.tag === "string" && record.tag ? record.tag : undefined,
    fork: record.fork === true ? true : undefined,
    reportTo: typeof record.reportTo === "string" && record.reportTo ? record.reportTo : undefined,
    result: typeof record.result === "string" && record.result ? record.result : undefined,
  }
}

function statusOf(info: SessionInfo): HandoffStatus {
  const busy = millis(info.time?.busy)
  const idle = millis(info.time?.idle)
  if (busy > 0 && busy > idle) return "running"
  if (info.outcome === "failed") return "failed"
  return "idle"
}

// A session waiting on a running subagent is idle itself, but the user still sees the work as in
// progress. Propagate a running descendant up its parentID chain so the handoff card stays blue.
function runningSessions(map: Map<string, SessionInfo>): Set<string> {
  const running = new Set<string>()
  for (const info of map.values()) if (statusOf(info) === "running") running.add(info.id)
  for (const id of [...running]) {
    let cursor = map.get(id)
    const seen = new Set<string>()
    while (cursor?.parentID && !seen.has(cursor.parentID)) {
      running.add(cursor.parentID)
      seen.add(cursor.parentID)
      cursor = map.get(cursor.parentID)
    }
  }
  return running
}

function titleOf(info: SessionInfo): string {
  return info.title?.trim() || info.agent || info.id
}

function readReport(value: unknown): HandoffReport | null {
  if (typeof value !== "string") return null
  try {
    const parsed = JSON.parse(value) as Partial<HandoffReport>
    if (typeof parsed.hash !== "string" || typeof parsed.parent !== "string") return null
    if (typeof parsed.at !== "number" || typeof parsed.status !== "string") return null
    return parsed as HandoffReport
  } catch {
    return null
  }
}

async function resultPathOf(ctx: Plugin.Context, sessionID: string, meta: HandoffMeta): Promise<string | null> {
  if (meta.result) return meta.result
  const fallback = await ctx.storage.get(`handoff-result:${sessionID}`)
  return typeof fallback === "string" && fallback ? fallback : null
}

async function sessionInfo(ctx: Plugin.Context, sessionID: string): Promise<SessionInfo | undefined> {
  return (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
}

async function updateSessionMetadata(
  ctx: Plugin.Context,
  sessionID: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await ctx.session.update({ sessionID, metadata: metadata as SessionMetadata })
}

async function recordHandoffContinuation(
  ctx: Plugin.Context,
  oldSessionID: string,
  newSessionID: string,
  at: number,
): Promise<void> {
  const old = await sessionInfo(ctx, oldSessionID)
  if (!old) return
  if (continuationTarget(old.metadata) === newSessionID) return
  await updateSessionMetadata(ctx, oldSessionID, applyHandoffContinuation(old.metadata, {
    from: oldSessionID,
    to: newSessionID,
    at,
  }))
}

/**
 * 旧式派单子会话结束 → 给回报对象发一条结构化消息。fork 分身不回报；
 * 原回报对象已交棒时转交最新继续会话，并把子会话的 reportTo 改到新路由。
 * 同一个结果 hash（按目标会话区分）只发一次，返修后结果文件变化才再次回报。
 */
async function reportHandoff(
  ctx: Plugin.Context,
  sessionID: string,
  source: "idle" | "failed" | "interrupted",
  detail?: string,
): Promise<void> {
  const info = await sessionInfo(ctx, sessionID)
  if (!info || info.parentID) return
  const meta = metaOf(info)
  if (!meta.parent || meta.parent === sessionID) return
  if (meta.fork || isForkContinuation(info.metadata)) return

  const resultPath = await resultPathOf(ctx, sessionID, meta)
  if (!resultPath) return

  let content = ""
  let missing = false
  try {
    content = await readFile(resultPath, "utf8")
  } catch {
    missing = true
  }
  // idle 但没写结果文件，可能只是停在等用户输入；不当作完成，避免误报。
  if (source === "idle" && missing) return
  if (missing) content = `（没有找到结果文件：${resultPath}）`

  let status: HandoffResultStatus = "needs_review"
  if (source === "failed") {
    status = "failed"
  } else if (source === "interrupted") {
    status = "blocked"
  } else if (content) {
    status = parseResultStatus(content)
    if (status === "unknown") status = "needs_review"
  }

  const routeStart = meta.reportTo ?? meta.parent
  const target = await resolveLatestContinuation((id) => sessionInfo(ctx, id), routeStart)
  const forwarded = target !== meta.parent
  const hash = resultHash([source, detail ?? "", content, target].join("\0"))
  const key = `handoff-report:${sessionID}`
  const prior = readReport(await ctx.storage.get(key))
  if (prior?.hash === hash) return

  const header = status === "done"
    ? "[handoff 完成]"
    : status === "blocked"
      ? "[handoff 阻塞]"
      : status === "failed"
        ? "[handoff 失败]"
        : "[handoff 待确认]"
  const body = content.length > 3000 ? `${content.slice(0, 3000)}\n…（已截断，完整内容见结果文件）` : content
  const lines = [
    `${header} 子会话「${titleOf(info)}」(${sessionID}) 已结束。`,
    detail ? `原因：${detail}` : "",
    forwarded ? `原回报对象 ${meta.parent} 已交棒，本回执已转交给最新继续会话 ${target}。` : "",
    `结果文件：${resultPath}`,
    "",
    body,
    "",
    `回报对象：${target}。请据此决定下一步；不要重复该子会话的工作。`,
  ].filter(Boolean)

  try {
    await ctx.session.prompt({ sessionID: target, text: lines.join("\n") })
  } catch (error) {
    console.error("[handoff] report to target failed", errorText(error))
    return
  }
  if (forwarded && meta.reportTo !== target) {
    try {
      await updateSessionMetadata(ctx, sessionID, withReportRoute(info.metadata, target))
    } catch (error) {
      console.error("[handoff] child report route update failed", errorText(error))
    }
  }
  await ctx.storage.set(key, JSON.stringify({ hash, at: Date.now(), parent: target, status }))
}

/** idle 钩子不覆盖失败 / 中断；这两个事件单独监听，避免失败时父会话永远收不到消息。 */
async function pumpExecutionEvents(ctx: Plugin.Context, stopped: { value: boolean }): Promise<void> {
  try {
    for await (const raw of ctx.event.subscribe({
      types: ["session.execution.failed", "session.execution.interrupted"],
    })) {
      if (stopped.value) return
      const event = raw as unknown as {
        type: string
        data?: { sessionID?: string; error?: { message?: string }; reason?: string }
      }
      const sessionID = event.data?.sessionID
      if (!sessionID) continue
      if (event.type === "session.execution.failed") {
        await reportHandoff(ctx, sessionID, "failed", event.data?.error?.message ?? "execution failed")
      } else {
        await reportHandoff(ctx, sessionID, "interrupted", `interrupted: ${event.data?.reason ?? "unknown"}`)
      }
    }
  } catch (error) {
    if (!stopped.value) console.error("[handoff] execution event pump failed", errorText(error))
  }
}

function created(info: SessionInfo): number {
  return millis(info.time?.created)
}

function autoHandoffHost(ctx: Plugin.Context): AutoHandoffHost {
  return {
    getSession: async (sessionID) =>
      (await ctx.session.get({ sessionID }).catch(() => undefined)) as AutoHandoffSession | undefined,
    createSession: async (input) => {
      const created = await ctx.session.create({
        title: input.title,
        agent: input.agent,
        ...(input.location ? { location: input.location } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      })
      return { id: created.id }
    },
    promptSession: async (input) => {
      await ctx.session.prompt({ sessionID: input.sessionID, text: input.text })
    },
    updateSession: async (input) => {
      await ctx.session.update({
        sessionID: input.sessionID,
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata as SessionMetadata } : {}),
      })
    },
    removeSession: async (input) => {
      await ctx.session.remove({ sessionID: input.sessionID })
    },
    interruptSession: async (input) => {
      await ctx.session.interrupt({ sessionID: input.sessionID })
    },
    storage: {
      get: (key) => ctx.storage.get(key),
      set: (key, value) => ctx.storage.set(key, value),
      remove: (key) => ctx.storage.remove(key),
    },
    now: () => Date.now(),
    log: (message) => console.log(message),
    error: (message, cause) => console.error(message, errorText(cause)),
  }
}

async function pumpCompactionEvents(
  ctx: Plugin.Context,
  stopped: { value: boolean },
  autoHandoff: AutoHandoffManager,
): Promise<void> {
  if (!autoHandoff.enabled) return
  try {
    for await (const raw of ctx.event.subscribe({
      types: ["session.compaction.ended"],
    })) {
      if (stopped.value) return
      const event = raw as unknown as {
        id?: string
        type: string
        data?: { sessionID?: string }
      }
      const sessionID = event.data?.sessionID
      if (!sessionID) continue
      const { count, counted } = await autoHandoff.handleCompactionEnded(sessionID, event.id)
      console.log(
        `[handoff] compaction ${count}/${autoHandoff.threshold} session ${sessionID}${counted ? "" : " (intercepted)"}`,
      )
    }
  } catch (error) {
    if (!stopped.value) console.error("[handoff] compaction event pump failed", errorText(error))
  }
}

async function forwardSubagentReport(ctx: Plugin.Context, info: SubagentJobInfo): Promise<void> {
  if (info.kind !== "subagent" || typeof info.sessionID !== "string" || typeof info.childSessionID !== "string") return
  if (!info.status || info.status === "running") return
  const oldParentID = info.sessionID
  const childID = info.childSessionID
  const child = await sessionInfo(ctx, childID)
  const routeStart = reportToTarget(child?.metadata) ?? oldParentID
  const target = await resolveLatestContinuation((id) => sessionInfo(ctx, id), routeStart)
  if (!target || target === oldParentID) return

  const messages = await ctx.session.context({ sessionID: childID }).catch(() => [])
  const text = lastAssistantText(messages)
  const body = text || subagentFallbackBody(info.status)
  const description = info.description?.trim() || info.title?.trim() || "Subagent"
  const hash = resultHash([info.status, description, body, String(info.time?.completed ?? info.time?.started ?? "")].join("\0"))
  const key = `handoff-subagent-forward:${childID}`
  const prior = readReport(await ctx.storage.get(key))
  if (prior?.hash === hash) return

  const notice = formatSubagentRerouteNotice({
    oldParentID,
    targetID: target,
    childID,
    status: info.status,
    description,
    body,
  })
  try {
    await ctx.session.prompt({ sessionID: target, text: notice })
  } catch (error) {
    console.error("[handoff] subagent receipt forward failed", errorText(error))
    return
  }
  if (child && reportToTarget(child.metadata) !== target) {
    try {
      await updateSessionMetadata(ctx, childID, withReportRoute(child.metadata, target))
    } catch (error) {
      console.error("[handoff] subagent route metadata update failed", errorText(error))
    }
  }
  await ctx.storage.set(key, JSON.stringify({ hash, at: Date.now(), parent: target, status: "done" }))
}

async function pumpSubagentJobEvents(ctx: Plugin.Context, stopped: { value: boolean }): Promise<void> {
  try {
    for await (const raw of ctx.event.subscribe({
      types: ["experimental.job.updated"],
    })) {
      if (stopped.value) return
      const event = raw as unknown as {
        type: string
        data?: { info?: SubagentJobInfo }
      }
      const info = event.data?.info
      if (!info) continue
      await forwardSubagentReport(ctx, info).catch((error) => {
        console.error("[handoff] subagent job event failed", errorText(error))
      })
    }
  } catch (error) {
    if (!stopped.value) console.error("[handoff] job event pump failed", errorText(error))
  }
}

function updated(info: SessionInfo): number {
  return millis(info.time?.updated)
}

type ListInput = {
  limit?: number
  order?: "asc" | "desc"
  parentID?: string
  directory?: string
  cursor?: string
}

async function listSessions(ctx: Plugin.Context, input: ListInput) {
  const response = await ctx.session.list(input as never)
  return {
    data: (response?.data ?? []) as unknown as SessionInfo[],
    next: response?.cursor?.next as string | undefined,
  }
}

async function collectSessions(ctx: Plugin.Context, directory?: string) {
  const map = new Map<string, SessionInfo>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await listSessions(ctx, {
      limit: PAGE,
      order: "desc",
      ...(directory ? { directory } : {}),
      ...(cursor ? { cursor } : {}),
    })
    for (const info of response.data) map.set(info.id, info)
    cursor = response.next
    if (!cursor) break
  }
  return map
}

// The session list can be scoped to a directory, so a parent that is not listed may still exist.
// Fetch it instead of drawing a ghost node; only a failed get means the session is gone.
async function ensureSession(ctx: Plugin.Context, map: Map<string, SessionInfo>, sessionID: string) {
  const existing = map.get(sessionID)
  if (existing) return existing
  try {
    const info = (await ctx.session.get({ sessionID })) as unknown as SessionInfo
    map.set(info.id, info)
    return info
  } catch {
    return undefined
  }
}

async function buildGraph(ctx: Plugin.Context, sessionID: string): Promise<HandoffGraph> {
  const current = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  if (!current) throw new Error(`找不到会话 ${sessionID}`)

  let truncated = false
  let map: Map<string, SessionInfo>
  try {
    map = await collectSessions(ctx)
  } catch {
    map = new Map()
  }
  map.set(current.id, current)

  // A server that scopes list() by directory can still answer for the current session's directory.
  if (map.size <= 1 && current.location?.directory) {
    try {
      const local = await collectSessions(ctx, current.location.directory)
      for (const [id, info] of local) if (!map.has(id)) map.set(id, info)
    } catch {}
  }

  // Walk up the handoff chain. The last reachable node is the root; a missing parent becomes a ghost root
  // so the edge is kept and the panel can show a grey placeholder instead of detaching the subtree.
  let rootID = current.id
  let cursorInfo: SessionInfo = current
  const chain = new Set([current.id])
  for (let depth = 0; depth < MAX_NODES; depth++) {
    // A subagent belongs to its parent's timeline, not the handoff chain. Stop there instead of
    // following the metadata it inherited, which points at its parent's handoff source.
    const parentID = cursorInfo.parentID ? undefined : metaOf(cursorInfo).parent
    if (!parentID) {
      rootID = cursorInfo.id
      break
    }
    if (chain.has(parentID)) {
      rootID = cursorInfo.id
      break
    }
    const parent = await ensureSession(ctx, map, parentID)
    if (!parent) {
      rootID = parentID
      break
    }
    chain.add(parentID)
    cursorInfo = parent
    rootID = parent.id
  }

  const running = runningSessions(map)

  const children = new Map<string, SessionInfo[]>()
  const subagentCounts = new Map<string, number>()
  for (const info of map.values()) {
    // Sessions with parentID are subagents; they inherit metadata from their parent, so they must never
    // be treated as handoff children or they would appear in the tree as if a handoff created them.
    if (info.parentID) {
      subagentCounts.set(info.parentID, (subagentCounts.get(info.parentID) ?? 0) + 1)
      continue
    }
    const parentID = metaOf(info).parent
    if (!parentID) continue
    const siblings = children.get(parentID)
    if (siblings) siblings.push(info)
    else children.set(parentID, [info])
  }
  for (const siblings of children.values()) {
    siblings.sort((left, right) => created(left) - created(right) || left.id.localeCompare(right.id))
  }

  const nodes: HandoffNode[] = []
  const edges: HandoffGraph["edges"] = []
  const visited = new Set<string>()
  const queue: string[] = [rootID]

  while (queue.length > 0) {
    const id = queue.shift() as string
    if (visited.has(id)) continue
    visited.add(id)
    if (nodes.length >= MAX_NODES) {
      truncated = true
      break
    }

    const info = map.get(id)
    const meta = info ? metaOf(info) : {}
    const idleAt = info ? millis(info.time?.idle) : 0
    nodes.push({
      id,
      ...(meta.parent ? { parentID: meta.parent } : {}),
      title: info ? titleOf(info) : "会话已删除",
      ...(info?.agent ? { agent: info.agent } : {}),
      ...(info?.location?.directory ? { directory: info.location.directory } : {}),
      created: info ? created(info) : 0,
      ...(info ? { updated: updated(info) } : {}),
      ...(idleAt > 0 ? { idle: idleAt } : {}),
      status: info ? (running.has(info.id) ? "running" : statusOf(info)) : "deleted",
      subagentCount: subagentCounts.get(id) ?? 0,
      ...(info ? {} : { missing: true }),
      ...(meta.kind ? { kind: meta.kind } : {}),
      ...(meta.tag ? { tag: meta.tag } : {}),
    })

    for (const child of children.get(id) ?? []) {
      if (visited.has(child.id)) continue
      const childMeta = metaOf(child)
      edges.push({ from: id, to: child.id, at: childMeta.at ?? created(child) })
      queue.push(child.id)
    }
  }

  const present = new Set(nodes.map((node) => node.id))
  return {
    rootID,
    currentID: current.id,
    nodes,
    edges: edges.filter((edge) => present.has(edge.from) && present.has(edge.to)),
    ...(truncated ? { truncated: true } : {}),
  }
}

function titleFromPrompt(prompt: string): string {
  const line = prompt.split("\n").map((value) => value.trim()).find(Boolean) ?? ""
  const title = line.replace(/^#{1,6}\s+/, "").trim() || "交棒会话"
  return title.length > 60 ? `${title.slice(0, 60)}…` : title
}

// The model writes the child title with the parent as context. A programmatic prefix would grow
// with every handoff level, so the title stays one concise line instead of a composed path.
function cleanGeneratedTitle(text: string): string {
  const line = text.split("\n").map((value) => value.trim()).find(Boolean) ?? ""
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(title|标题)\s*[:：]\s*/i, "")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/[。.!！?？；;:,，]+$/, "")
    .slice(0, 48)
    .trim()
}

async function generatedTitle(ctx: Plugin.Context, parent: SessionInfo, prompt: string): Promise<string> {
  const parentTitle = parent.title?.trim() ?? ""
  const model =
    parent.model?.id && parent.model?.providerID
      ? {
          id: parent.model.id,
          providerID: parent.model.providerID,
          ...(parent.model.variant ? { variant: parent.model.variant } : {}),
        }
      : undefined
  try {
    const result = await ctx.experimental.generate.text({
      prompt: [
        "Write a title for a child session in a handoff tree.",
        `Parent session title: ${parentTitle || "(untitled)"}`,
        "Child task:",
        prompt.slice(0, 2000),
        "Rules:",
        "- Return only one title line. No explanation, quotes, or trailing punctuation.",
        "- Keep it short: at most 24 Chinese characters or 40 Latin characters.",
        "- You may keep the parent's issue tag such as #1813 for grouping.",
        "- Do not repeat the full parent title or stack titles from earlier levels.",
      ].join("\n"),
      ...(model ? { model } : {}),
    })
    return cleanGeneratedTitle(result.text)
  } catch (error) {
    console.error("[handoff] title generation failed", errorText(error))
    return ""
  }
}

// A fork from the tree takes only the next prompt. The new session gets the same directory and a
// metadata.handoff link, but no parentID, so it stays a top-level session in its own tab.
async function buildFork(ctx: Plugin.Context, sessionID: string, prompt: string): Promise<ForkResult> {
  const parent = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  if (!parent) return { ok: false, error: `找不到会话 ${sessionID}` }

  const text = prompt.trim()
  if (!text) return { ok: false, error: "提示词为空" }

  const title = (await generatedTitle(ctx, parent, text)) || titleFromPrompt(text)
  const createInput: {
    title: string
    agent: string
    location?: { directory: string }
    metadata: { handoff: { parent: string; kind: HandoffKind; at: number; fork: boolean } }
  } = {
    title,
    agent: "build",
    metadata: { handoff: { parent: sessionID, kind: "handoff", at: Date.now(), fork: true } },
  }
  if (parent.location?.directory) createInput.location = { directory: parent.location.directory }

  let created: { id: string }
  try {
    created = await ctx.session.create(createInput)
  } catch (error) {
    return { ok: false, error: `创建 session 失败: ${errorText(error)}` }
  }

  let error: string | undefined
  try {
    await ctx.session.prompt({
      sessionID: created.id,
      text: `${text}\n\n你是原会话的分叉分身（fork），继续推进工作，不需要向原会话回传完成结果。发起交棒的 session：${sessionID}`,
    })
  } catch (cause) {
    error = errorText(cause)
    console.error("[handoff] fork prompt failed", error)
  }

  return {
    ok: true,
    sessionID: created.id,
    title,
    prompted: error === undefined,
    ...(error ? { error } : {}),
  }
}

type StoredWindowGroup = {
  server: string
  sessions: string[]
  focus?: string
  at: number
}

async function stageWindowGroup(ctx: Plugin.Context, input: StageWindowInput): Promise<StageWindowResult> {
  const sessions = [...new Set(input.sessions.filter((id) => typeof id === "string" && id.length > 0))].slice(0, 200)
  if (sessions.length === 0) return { ok: false, error: "没有可打开的会话" }

  const group: StoredWindowGroup = {
    server: input.server,
    sessions,
    ...(input.focus && sessions.includes(input.focus) ? { focus: input.focus } : {}),
    at: Date.now(),
  }
  await ctx.storage.set(WINDOW_KEY, JSON.stringify(group))
  return { ok: true }
}

// The new window's plugin instance claims this once. The stage is kept for a short time so a window
// the user opens by hand (Cmd+Shift+N) can still pick it up, and a stale stage cannot surprise them later.
async function claimWindowGroup(ctx: Plugin.Context): Promise<WindowGroup> {
  const raw = await ctx.storage.get(WINDOW_KEY)
  if (typeof raw !== "string" || !raw) return { sessions: [] }
  await ctx.storage.set(WINDOW_KEY, "")

  let parsed: StoredWindowGroup
  try {
    parsed = JSON.parse(raw) as StoredWindowGroup
  } catch {
    return { sessions: [] }
  }
  if (typeof parsed.server !== "string" || !Array.isArray(parsed.sessions) || typeof parsed.at !== "number") {
    return { sessions: [] }
  }
  if (Date.now() - parsed.at > WINDOW_TTL) return { sessions: [] }

  const sessions = parsed.sessions.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 200)
  const focus = typeof parsed.focus === "string" && sessions.includes(parsed.focus) ? parsed.focus : undefined
  return {
    server: parsed.server,
    sessions,
    ...(focus ? { focus } : {}),
  }
}

async function buildCandidates(ctx: Plugin.Context, sessionID: string): Promise<CandidatesResult> {
  const current = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  if (!current) return { rows: [] }

  let map: Map<string, SessionInfo>
  try {
    map = await collectSessions(ctx)
  } catch {
    map = new Map()
  }
  map.set(current.id, current)

  const rows = [...map.values()]
    .filter((info) => !info.parentID && info.id !== sessionID)
    .sort((left, right) => updated(right) - updated(left) || titleOf(left).localeCompare(titleOf(right)))
    .slice(0, 200)
    .map((info) => ({
      id: info.id,
      title: titleOf(info),
      ...(info.agent ? { agent: info.agent } : {}),
      ...(info.location?.directory ? { directory: info.location.directory } : {}),
      ...(updated(info) > 0 ? { updated: updated(info) } : {}),
    }))

  const parent = metaOf(current).parent
  return { rows, ...(parent ? { parent } : {}) }
}

async function buildLink(ctx: Plugin.Context, sessionID: string, parentID: string): Promise<LinkResult> {
  const child = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  if (!child) return { ok: false, error: `找不到会话 ${sessionID}` }
  if (child.parentID) return { ok: false, error: "子代理会话不能作为交棒节点" }

  const parent = (await ctx.session.get({ sessionID: parentID }).catch(() => undefined)) as SessionInfo | undefined
  if (!parent) return { ok: false, error: `找不到上游会话 ${parentID}` }
  if (parent.parentID) return { ok: false, error: "不能关联到子代理会话" }
  if (child.id === parent.id) return { ok: false, error: "不能关联到自身" }

  const seen = new Set<string>()
  let cursor: SessionInfo | undefined = parent
  while (cursor) {
    if (cursor.id === child.id) return { ok: false, error: "关联会形成循环" }
    if (seen.has(cursor.id)) break
    seen.add(cursor.id)
    const next = metaOf(cursor).parent
    if (!next) break
    cursor = (await ctx.session.get({ sessionID: next }).catch(() => undefined)) as SessionInfo | undefined
  }

  const prior = child.metadata?.handoff
  const base = prior && typeof prior === "object" ? (prior as Record<string, unknown>) : {}
  const metadata = {
    ...(child.metadata ?? {}),
    handoff: { ...base, parent: parentID, kind: "handoff" as HandoffKind, at: Date.now() },
  }
  try {
    await ctx.session.update({ sessionID: child.id, metadata })
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
  return { ok: true }
}

async function buildUnlink(ctx: Plugin.Context, sessionID: string): Promise<UnlinkResult> {
  const info = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  if (!info) return { ok: false, error: `找不到会话 ${sessionID}` }
  const current = info.metadata?.handoff
  if (!current || typeof current !== "object") return { ok: true }

  // Unlinking removes the tree relation but keeps a user tag, so marking a session done is not lost
  // when its parent edge is later replaced.
  const rest = { ...(current as Record<string, unknown>) }
  delete rest.parent
  delete rest.kind
  delete rest.at
  const metadata = { ...info.metadata } as Record<string, unknown>
  if (Object.keys(rest).length > 0) metadata.handoff = rest
  else delete metadata.handoff
  try {
    await ctx.session.update({ sessionID: info.id, metadata: metadata as SessionMetadata })
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
  return { ok: true }
}

const TAG_MAX = 24

async function buildTag(ctx: Plugin.Context, sessionID: string, tag: string): Promise<TagResult> {
  const info = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
  if (!info) return { ok: false, error: `找不到会话 ${sessionID}` }
  if (info.parentID) return { ok: false, error: "子代理会话不能设置标签" }

  const value = tag.trim().slice(0, TAG_MAX)
  const current = info.metadata?.handoff
  const handoff = current && typeof current === "object" ? { ...(current as Record<string, unknown>) } : {}
  if (value) handoff.tag = value
  else delete handoff.tag

  const metadata = { ...(info.metadata ?? {}) } as Record<string, unknown>
  if (Object.keys(handoff).length > 0) metadata.handoff = handoff
  else delete metadata.handoff
  try {
    await ctx.session.update({ sessionID: info.id, metadata: metadata as SessionMetadata })
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
  return { ok: true }
}

async function buildSubagents(ctx: Plugin.Context, sessionID: string, limit: number): Promise<SubagentList> {
  const map = new Map<string, SessionInfo>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES && map.size < MAX_SUBAGENTS; page++) {
    const response = await listSessions(ctx, {
      parentID: sessionID,
      order: "desc",
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    })
    for (const info of response.data) map.set(info.id, info)
    cursor = response.next
    if (!cursor) break
  }

  const sorted = [...map.values()].sort((left, right) => {
    const leftCreated = created(left) || updated(left)
    const rightCreated = created(right) || updated(right)
    return leftCreated - rightCreated || left.id.localeCompare(right.id)
  })

  const running = runningSessions(map)

  return {
    rows: sorted.slice(0, limit).map((info) => {
      const status = running.has(info.id) ? "running" : statusOf(info)
      return {
        id: info.id,
        title: titleOf(info),
        ...(info.agent ? { agent: info.agent } : {}),
        status: status === "deleted" ? "idle" : status,
        created: created(info),
        ...(updated(info) > 0 ? { updated: updated(info) } : {}),
      }
    }),
    total: sorted.length,
  }
}

export default Plugin.define({
  id: "handoff",
  async setup(ctx) {
    const stopped = { value: false }
    const config = parseAutoHandoffOptions(ctx.options)
    const autoHandoff = createAutoHandoffManager(autoHandoffHost(ctx), config)
    let idle: { dispose: () => Promise<void> } | undefined
    try {
      idle = await ctx.session.hook("experimental.idle", async (input) => {
        // 原先 background 非空直接 return；子会话常把 ./bin/dev 留在后台，导致写完结果也不回传。
        // reportHandoff 只在结果文件存在时回报，没有结果文件直接忽略，不会误报。
        await reportHandoff(ctx, input.sessionID, "idle").catch((error) => {
          console.error("[handoff] idle report failed", errorText(error))
        })
        await autoHandoff.handoffIfNeeded(input.sessionID).catch((error) => {
          console.error("[handoff] auto handoff idle check failed", errorText(error))
        })
      })
    } catch (error) {
      console.error("[handoff] idle hook registration failed", errorText(error))
    }
    if (config.enabled) {
      try {
        await ctx.session.hook("compaction", async (event) => {
          await autoHandoff.interceptCompaction(event as unknown as AutoHandoffCompactionEvent).catch((error) => {
            console.error("[handoff] compaction intercept failed", errorText(error))
          })
        })
      } catch (error) {
        console.error("[handoff] compaction hook registration failed", errorText(error))
      }
    }
    void pumpExecutionEvents(ctx, stopped)
    void pumpCompactionEvents(ctx, stopped, autoHandoff)
    void pumpSubagentJobEvents(ctx, stopped)

    await ctx.rpc.register(Handoff, {
      graph: async (input) => {
        const { sessionID } = input as { sessionID?: string }
        if (!sessionID) throw new Error("缺少 sessionID")
        return buildGraph(ctx, sessionID)
      },
      subagents: async (input) => {
        const { sessionID, limit } = input as { sessionID?: string; limit?: number }
        if (!sessionID) throw new Error("缺少 sessionID")
        const size = Math.min(MAX_SUBAGENTS, Math.max(1, Math.round(limit ?? 50)))
        return buildSubagents(ctx, sessionID, size)
      },
      fork: async (input) => {
        const { sessionID, prompt } = input as { sessionID?: string; prompt?: string }
        if (!sessionID) return { ok: false, error: "缺少 sessionID" }
        if (typeof prompt !== "string" || !prompt.trim()) return { ok: false, error: "提示词为空" }
        return buildFork(ctx, sessionID, prompt)
      },
      stageWindow: async (input) => {
        const { server, sessions, focus } = input as { server?: string; sessions?: string[]; focus?: string }
        if (!server) return { ok: false, error: "缺少 server" }
        if (!Array.isArray(sessions)) return { ok: false, error: "缺少 sessions" }
        return stageWindowGroup(ctx, { server, sessions, ...(focus ? { focus } : {}) })
      },
      claimWindow: async () => claimWindowGroup(ctx),
      candidates: async (input) => {
        const { sessionID } = input as { sessionID?: string }
        if (!sessionID) return { rows: [] }
        return buildCandidates(ctx, sessionID)
      },
      link: async (input) => {
        const { sessionID, parentID } = input as { sessionID?: string; parentID?: string }
        if (!sessionID) return { ok: false, error: "缺少 sessionID" }
        if (!parentID) return { ok: false, error: "缺少 parentID" }
        return buildLink(ctx, sessionID, parentID)
      },
      unlink: async (input) => {
        const { sessionID } = input as { sessionID?: string }
        if (!sessionID) return { ok: false, error: "缺少 sessionID" }
        return buildUnlink(ctx, sessionID)
      },
      tag: async (input) => {
        const { sessionID, tag } = input as { sessionID?: string; tag?: string }
        if (!sessionID) return { ok: false, error: "缺少 sessionID" }
        return buildTag(ctx, sessionID, tag ?? "")
      },
    })

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "handoff_status",
        description: "Read the handoff graph for a session.",
        input: {
          type: "object",
          properties: { sessionID: { type: "string" } },
          additionalProperties: false,
        },
        execute: async (input, context) => {
          const args = input as { sessionID?: string }
          const sessionID = args.sessionID ?? context.sessionID
          const graph = await buildGraph(ctx, sessionID)
          return { content: JSON.stringify({ graph }) }
        },
      })

      editor.add({
        name: "session_status",
        description: "Read one session's status, outcome, timing and handoff metadata.",
        input: {
          type: "object",
          properties: { sessionID: { type: "string" } },
          required: ["sessionID"],
          additionalProperties: false,
        },
        execute: async (input) => {
          const { sessionID } = input as { sessionID: string }
          const info = (await ctx.session.get({ sessionID }).catch(() => undefined)) as SessionInfo | undefined
          if (!info) throw new Error(`session not found: ${sessionID}`)
          const compactions = await autoHandoff.readCompactionCount(sessionID).catch(() => 0)
          return {
            content: JSON.stringify({
              sessionID,
              status: statusOf(info),
              outcome: info.outcome ?? null,
              time: info.time ?? {},
              compactions,
              metadataHandoff: info.metadata?.handoff ?? null,
            }),
          }
        },
      })

      editor.add({
        name: "session_handoff",
        description:
          "Hand off the current work to a new build session using a generic handoff file. Use for manual mid-task handoff; not for /pipeline Phase A->B.",
        input: {
          type: "object",
          properties: {
            handoff: { type: "string", description: "Absolute path to the generic handoff.md" },
            next: { type: "string", description: "Optional override for the next step" },
            title: { type: "string", description: "Optional new session title; when omitted a short title is generated from the parent and handoff" },
          },
          required: ["handoff"],
          additionalProperties: false,
        },
        execute: async (input, context) => {
          const args = input as { handoff: string; next?: string; title?: string }
          const result = await validateGeneric(args.handoff, args.next)
          if (!result.ok || !result.handoff) {
            throw new Error(`session_handoff: ${result.errors.join("; ")}`)
          }

          const next = (args.next?.trim() || strip(result.handoff.next)).trim()
          if (!next) throw new Error("session_handoff: next 为空")

          // The parent id belongs in the key: two sessions using the same handoff text and next step are
          // two different handoffs and must not reuse each other's child session.
          const key = `session-handoff:${context.sessionID}:${result.hash}:${next}`
          const prior = readState(await ctx.storage.get(key))

          const md = await readFile(args.handoff, "utf8")
          const rawTitle = args.title?.trim() || firstHeading(md) || `handoff: ${basename(args.handoff, ".md")}`
          const worktree = firstCode(result.handoff.worktree)

          let sessionID = prior?.sessionID ?? ""
          if (sessionID) {
            try {
              await ctx.session.get({ sessionID })
            } catch {
              sessionID = ""
            }
          }
          if (prior?.prompted && sessionID) {
            await recordHandoffContinuation(ctx, context.sessionID, sessionID, Date.now()).catch((error) => {
              console.error("[handoff] continuation pointer update failed", errorText(error))
            })
            return { content: `Handoff already started: ${sessionID}` }
          }

          let title = prior?.title?.trim() || rawTitle
          let created = false
          const now = Date.now()
          if (!sessionID) {
            const parent = await sessionInfo(ctx, context.sessionID)
            const generated = args.title?.trim() || !parent ? "" : await generatedTitle(ctx, parent, `${rawTitle}\n\n${md}`)
            title = generated || rawTitle
            const createInput: {
              title: string
              agent: string
              location?: { directory: string }
              metadata: { handoff: { parent: string; kind: HandoffKind; at: number; fork: boolean } }
            } = {
              title,
              agent: "build",
              metadata: { handoff: { parent: context.sessionID, kind: "handoff", at: now, fork: true } },
            }
            if (worktree.startsWith("/")) createInput.location = { directory: worktree }
            try {
              const session = await ctx.session.create(createInput)
              sessionID = session.id
              created = true
            } catch (error) {
              throw new Error(`session_handoff: 创建 session 失败: ${errorText(error)}`)
            }
          }

          const current = await sessionInfo(ctx, sessionID)
          if (current) {
            const rawHandoff = current.metadata?.handoff
            const existingHandoff =
              rawHandoff && typeof rawHandoff === "object" ? { ...(rawHandoff as Record<string, unknown>) } : {}
            const currentMeta = metaOf(current)
            try {
              await updateSessionMetadata(ctx, sessionID, {
                ...(current.metadata ?? {}),
                handoff: {
                  ...existingHandoff,
                  parent: currentMeta.parent ?? context.sessionID,
                  kind: currentMeta.kind ?? "handoff",
                  at: currentMeta.at ?? now,
                  fork: true,
                },
              })
            } catch (error) {
              console.error("[handoff] fork metadata update failed", errorText(error))
            }
          }
          await recordHandoffContinuation(ctx, context.sessionID, sessionID, now).catch((error) => {
            console.error("[handoff] continuation pointer update failed", errorText(error))
          })

          const state: HandoffState = {
            sessionID,
            prompted: false,
            contentHash: result.hash,
            title,
          }
          await ctx.storage.set(key, JSON.stringify(state))

          try {
            await ctx.session.prompt({
              sessionID,
              text: handoffForkText({ handoff: args.handoff, next, oldSessionID: context.sessionID }),
            })
          } catch (error) {
            const message = errorText(error)
            console.error("[handoff] session_handoff prompt failed", message)
            return {
              content: `Handoff session created: ${sessionID}; prompt failed: ${message}. Retry session_handoff with the same handoff to resend the prompt; do not create another session.`,
            }
          }

          const done: HandoffState = { ...state, prompted: true }
          await ctx.storage.set(key, JSON.stringify(done))
          return { content: created ? `Handoff started: ${sessionID}` : `Handoff prompt resent: ${sessionID}` }
        },
      })
    })

    return async () => {
      stopped.value = true
      await idle?.dispose()
    }
  },
})
