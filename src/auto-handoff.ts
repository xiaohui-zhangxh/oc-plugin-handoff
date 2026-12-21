import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"
import { applyHandoffContinuation, handoffFields } from "./continuation"

export type AutoHandoffRule = {
  directory: string
  resumeFiles: string[]
  instructions: string
}

export type AutoHandoffConfig = {
  enabled: boolean
  afterCompactions: number
  resumeFiles: string[]
  instructions: string
  rules: AutoHandoffRule[]
}

export type AutoHandoffPromptInput = {
  parentID: string
  parentTitle: string
  directory?: string
  compactions: number
  threshold: number
  resumeFiles: readonly string[]
  instructions?: string
  intercepted?: boolean
}

export type AutoHandoffSession = {
  id: string
  parentID?: string
  agent?: string
  title?: string
  location?: { directory?: string }
  metadata?: Record<string, unknown>
  archived?: boolean
  time?: { created?: unknown; updated?: unknown; busy?: unknown; idle?: unknown }
}

export type AutoHandoffStorage = {
  get(key: string): Promise<unknown>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export type AutoHandoffHost = {
  getSession(sessionID: string): Promise<AutoHandoffSession | undefined>
  createSession(input: {
    title: string
    agent: string
    location?: { directory?: string }
    metadata?: Record<string, unknown>
  }): Promise<{ id: string }>
  promptSession(input: { sessionID: string; text: string }): Promise<void>
  updateSession(input: { sessionID: string; archived?: boolean; metadata?: Record<string, unknown> }): Promise<void>
  removeSession?(input: { sessionID: string }): Promise<void>
  interruptSession?(input: { sessionID: string }): Promise<unknown>
  storage: AutoHandoffStorage
  now?: () => number
  log?: (message: string) => void
  error?: (message: string, cause?: unknown) => void
}

export type AutoHandoffCompactionEvent = {
  sessionID: string
  result?: { summary: string; metadata?: Record<string, unknown>; native?: unknown; tokens?: unknown }
}

export type AutoHandoffCompactionEnded = {
  count: number
  counted: boolean
}

export const AUTO_HANDOFF_COMPACTIONS_KEY = "handoff-compactions:"
export const AUTO_HANDOFF_MARKER_KEY = "handoff-auto:"
export const AUTO_HANDOFF_INTERCEPT_KEY = "handoff-auto-intercept:"
export const AUTO_HANDOFF_SUMMARY_PREFIX = "【自动接棒】"

const EMPTY: AutoHandoffConfig = {
  enabled: false,
  afterCompactions: 0,
  resumeFiles: [],
  instructions: "",
  rules: [],
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function fileList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(text).filter(Boolean)
}

function positiveInt(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(text(value))
  if (!Number.isFinite(number) || number <= 0) return undefined
  return Math.floor(number)
}

function ruleList(value: unknown): AutoHandoffRule[] {
  if (!Array.isArray(value)) return []
  const rules: AutoHandoffRule[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const record = entry as Record<string, unknown>
    const directory = text(record.directory)
    if (!directory) continue
    rules.push({
      directory: resolve(directory),
      resumeFiles: fileList(record.resumeFiles),
      instructions: text(record.instructions),
    })
  }
  return rules
}

export function parseAutoHandoffOptions(raw: unknown): AutoHandoffConfig {
  const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const value = root.autoHandoff
  if (value === undefined || value === null || value === false) return EMPTY
  if (typeof value === "number") {
    const afterCompactions = positiveInt(value)
    return afterCompactions ? { ...EMPTY, enabled: true, afterCompactions } : EMPTY
  }
  if (typeof value !== "object") return EMPTY
  const options = value as Record<string, unknown>
  const afterCompactions = positiveInt(options.afterCompactions ?? options.threshold)
  if (options.enabled === false || !afterCompactions) return EMPTY
  return {
    enabled: true,
    afterCompactions,
    resumeFiles: fileList(options.resumeFiles),
    instructions: text(options.instructions),
    rules: ruleList(options.directoryRules),
  }
}

export function expandHome(path: string, home = homedir()): string {
  if (path === "~") return home
  if (path.startsWith("~/")) return resolve(home, path.slice(2))
  return path
}

export function resolveAutoHandoffFiles(
  config: AutoHandoffConfig,
  directory?: string,
): { resumeFiles: string[]; instructions: string } {
  let selected: AutoHandoffRule | undefined
  if (directory) {
    const current = resolve(directory)
    for (const rule of config.rules) {
      const matches = current === rule.directory || current.startsWith(`${rule.directory}/`)
      if (!matches) continue
      if (!selected || rule.directory.length > selected.directory.length) selected = rule
    }
  }
  const baseDirectory = selected?.directory ?? (directory ? resolve(directory) : process.cwd())
  const files = selected?.resumeFiles?.length ? selected.resumeFiles : config.resumeFiles
  const instructions = selected?.instructions || config.instructions
  return {
    resumeFiles: files.map((file) => {
      const expanded = expandHome(file)
      return isAbsolute(expanded) ? expanded : resolve(baseDirectory, expanded)
    }),
    instructions,
  }
}

export function autoHandoffTitle(title: string): string {
  const base = title
    .replace(/\s*[·\-—]\s*自动续接(?:[^]*)$/, "")
    .replace(/\s*（自动续接）\s*$/, "")
    .trim()
  return `${base || "会话"} · 自动续接`
}

export function autoHandoffSummary(): string {
  return (
    AUTO_HANDOFF_SUMMARY_PREFIX +
    "本次上下文压缩已拦截（未调用摘要模型），工作已直接交接到自动续接的新会话；原会话已停止并归档。"
  )
}

export function autoHandoffPrompt(input: AutoHandoffPromptInput): string {
  const threshold = input.intercepted
    ? `达到上下文压缩阈值（第 ${input.threshold} 次压缩触发时已拦截，未调用摘要模型；此前已完成 ${input.compactions} 次压缩）`
    : `达到上下文压缩阈值（${input.compactions}/${input.threshold}）`
  const lines = [
    `【自动接棒】原会话「${input.parentTitle}」${threshold}，旧会话已停止并归档。`,
    "这是干净的新会话，也是原会话的分身（fork）继续工作，不是向旧会话汇报的下级；不需要写结果文件或向旧会话回传完成结果。不要依赖旧会话的压缩摘要；以当前文件和仓库状态为准重建上下文。",
    "旧会话是在压缩触发时立即停下的，可能正做到一半：先检查工作区 git status / 未提交改动、当前任务目录的 task.md / handoff.md 与恢复文件，确认哪些工作已经完成，再继续。",
    "第一步必须先读当前工作区根 AGENTS.md，以及它指向的项目规则、设计原则和流程文档（用工具实际读取；若在 worktree 或子目录，向上找到仓库根）。",
  ]
  if (input.directory) lines.push(`当前工作目录：${input.directory}`)
  if (input.resumeFiles.length > 0) {
    lines.push("再读取以下恢复文件：")
    for (const file of input.resumeFiles) lines.push(`- ${file}`)
  } else {
    lines.push("如存在当前任务目录的 task.md、handoff.md 或台账/状态文件，请一并读取并以其当前状态为准。")
  }
  if (input.instructions) lines.push(input.instructions)
  lines.push("完成读取后先向操作者复述：当前目标、已完成、待处理、关键决定与禁区、下一步建议。除非原会话有明确可继续且无需新决策的任务，否则先待命再行动。")
  lines.push(`原会话：${input.parentID}`)
  return lines.join("\n")
}

function parseCountState(raw: unknown): { count: number; lastEvent?: string } {
  if (typeof raw !== "string" || !raw) return { count: 0 }
  try {
    const parsed = JSON.parse(raw) as { count?: unknown; lastEvent?: unknown }
    return {
      count: typeof parsed.count === "number" && parsed.count >= 0 ? Math.floor(parsed.count) : 0,
      ...(typeof parsed.lastEvent === "string" ? { lastEvent: parsed.lastEvent } : {}),
    }
  } catch {
    return { count: 0 }
  }
}

export function hasAutoHandoffMetadata(metadata: Record<string, unknown> | undefined): boolean {
  const value = handoffFields(metadata).autoHandoff
  return Boolean(value && typeof value === "object")
}

function isRunning(info: AutoHandoffSession): boolean {
  const busy = typeof info.time?.busy === "number" ? info.time.busy : 0
  const idle = typeof info.time?.idle === "number" ? info.time.idle : 0
  return busy > 0 && busy > idle
}

export class AutoHandoffManager {
  readonly config: AutoHandoffConfig
  private readonly host: AutoHandoffHost
  private readonly inFlight = new Set<string>()

  constructor(host: AutoHandoffHost, config: AutoHandoffConfig) {
    this.host = host
    this.config = config
  }

  get enabled(): boolean {
    return this.config.enabled
  }

  get threshold(): number {
    return this.config.afterCompactions
  }

  private markerKey(sessionID: string): string {
    return `${AUTO_HANDOFF_MARKER_KEY}${sessionID}`
  }

  private interceptKey(sessionID: string): string {
    return `${AUTO_HANDOFF_INTERCEPT_KEY}${sessionID}`
  }

  private eligible(info: AutoHandoffSession | undefined): info is AutoHandoffSession {
    if (!info || info.parentID || info.archived) return false
    if (hasAutoHandoffMetadata(info.metadata)) return false
    return true
  }

  private async hasMarker(sessionID: string): Promise<boolean> {
    try {
      return Boolean(await this.host.storage.get(this.markerKey(sessionID)))
    } catch {
      return false
    }
  }

  async readCompactionCount(sessionID: string): Promise<number> {
    const raw = await this.host.storage.get(`${AUTO_HANDOFF_COMPACTIONS_KEY}${sessionID}`).catch(() => undefined)
    return parseCountState(raw).count
  }

  async handleCompactionEnded(sessionID: string, eventID?: string): Promise<AutoHandoffCompactionEnded> {
    const count = await this.readCompactionCount(sessionID)
    const intercepted = await this.host.storage.get(this.interceptKey(sessionID)).catch(() => undefined)
    if (intercepted) return { count, counted: false }
    const state = parseCountState(
      await this.host.storage.get(`${AUTO_HANDOFF_COMPACTIONS_KEY}${sessionID}`).catch(() => undefined),
    )
    if (eventID && state.lastEvent === eventID) return { count: state.count, counted: false }
    const next = { count: state.count + 1, ...(eventID ? { lastEvent: eventID } : {}) }
    await this.host.storage.set(`${AUTO_HANDOFF_COMPACTIONS_KEY}${sessionID}`, JSON.stringify(next))
    return { count: next.count, counted: true }
  }

  /**
   * Called from the OpenCode `compaction` request hook. When the next compaction would reach the
   * threshold, supply a local summary so no summary model call is made, then hand off immediately
   * and interrupt the old session. Any failure removes the supplied result so normal compaction runs.
   */
  async interceptCompaction(event: AutoHandoffCompactionEvent | undefined): Promise<boolean> {
    if (!this.config.enabled || !event || typeof event.sessionID !== "string") return false
    const sessionID = event.sessionID
    if (this.inFlight.has(sessionID)) return false
    try {
      const info = await this.host.getSession(sessionID)
      if (!this.eligible(info)) return false
      if (await this.hasMarker(sessionID)) return false
      const count = await this.readCompactionCount(sessionID)
      if (count + 1 < this.config.afterCompactions) return false
      if (this.inFlight.has(sessionID)) return false

      this.inFlight.add(sessionID)
      try {
        await this.host.storage.set(this.interceptKey(sessionID), "1")
        event.result = {
          summary: autoHandoffSummary(),
          metadata: { autoHandoff: true, intercepted: true },
        }
        try {
          const to = await this.handoff(sessionID, info, count, "compaction")
          if (!to) throw new Error("auto handoff did not create a successor session")
          return true
        } catch (error) {
          delete event.result
          await this.host.storage.remove(this.interceptKey(sessionID)).catch(() => undefined)
          this.host.error?.("[handoff] auto handoff interception rolled back", error)
          return false
        }
      } finally {
        this.inFlight.delete(sessionID)
      }
    } catch (error) {
      delete event.result
      this.inFlight.delete(sessionID)
      this.host.error?.("[handoff] auto handoff interception failed", error)
      return false
    }
  }

  /** Idle fallback for sessions whose completed compaction count already reached the threshold. */
  async handoffIfNeeded(sessionID: string): Promise<string | undefined> {
    if (!this.config.enabled || !sessionID || this.inFlight.has(sessionID)) return undefined
    try {
      if (await this.hasMarker(sessionID)) return undefined
      const info = await this.host.getSession(sessionID)
      if (!this.eligible(info)) return undefined
      if (isRunning(info)) return undefined
      const count = await this.readCompactionCount(sessionID)
      if (count < this.config.afterCompactions) return undefined
      if (this.inFlight.has(sessionID)) return undefined
      this.inFlight.add(sessionID)
      try {
        return await this.handoff(sessionID, info, count, "idle")
      } finally {
        this.inFlight.delete(sessionID)
      }
    } catch (error) {
      this.host.error?.("[handoff] auto handoff idle check failed", error)
      return undefined
    }
  }

  private async handoff(
    sessionID: string,
    info: AutoHandoffSession,
    count: number,
    trigger: "compaction" | "idle",
  ): Promise<string | undefined> {
    if (await this.hasMarker(sessionID)) return undefined
    const { resumeFiles, instructions } = resolveAutoHandoffFiles(this.config, info.location?.directory)
    const now = this.host.now?.() ?? Date.now()
    const title = info.title?.trim() || info.agent || sessionID
    const created = await this.host.createSession({
      title: autoHandoffTitle(title),
      agent: "build",
      ...(info.location?.directory ? { location: { directory: info.location.directory } } : {}),
      metadata: {
        handoff: {
          parent: sessionID,
          kind: "handoff",
          at: now,
          fork: true,
          auto: {
            kind: "compaction",
            compactions: count,
            threshold: this.config.afterCompactions,
            trigger,
            ...(trigger === "compaction" ? { intercepted: true } : {}),
          },
        },
      },
    })
    await this.host.storage.set(
      this.markerKey(sessionID),
      JSON.stringify({
        to: created.id,
        at: now,
        compactions: count,
        threshold: this.config.afterCompactions,
        trigger,
      }),
    )
    try {
      await this.host.promptSession({
        sessionID: created.id,
        text: autoHandoffPrompt({
          parentID: sessionID,
          parentTitle: title,
          ...(info.location?.directory ? { directory: info.location.directory } : {}),
          compactions: count,
          threshold: this.config.afterCompactions,
          resumeFiles,
          ...(instructions ? { instructions } : {}),
          ...(trigger === "compaction" ? { intercepted: true } : {}),
        }),
      })
    } catch (error) {
      this.host.error?.("[handoff] auto handoff prompt failed", error)
      await this.host.storage.remove(this.markerKey(sessionID)).catch(() => undefined)
      await this.host.removeSession?.({ sessionID: created.id }).catch(() => undefined)
      throw error
    }

    const metadata = applyHandoffContinuation(info.metadata, { from: sessionID, to: created.id, at: now })
    const handoff = handoffFields(metadata)
    metadata.handoff = {
      ...handoff,
      autoHandoff: {
        to: created.id,
        at: now,
        compactions: count,
        threshold: this.config.afterCompactions,
        trigger,
        ...(trigger === "compaction" ? { intercepted: true } : {}),
      },
    }
    try {
      await this.host.updateSession({ sessionID, archived: true, metadata })
    } catch (error) {
      this.host.error?.("[handoff] archive old session failed", error)
    }
    if (trigger === "compaction") {
      try {
        await this.host.interruptSession?.({ sessionID })
      } catch (error) {
        this.host.error?.("[handoff] interrupt old session failed", error)
      }
    }
    this.host.log?.(
      `[handoff] auto handoff ${sessionID} -> ${created.id} (${trigger}, compactions ${count}/${this.config.afterCompactions})`,
    )
    return created.id
  }
}

export function createAutoHandoffManager(host: AutoHandoffHost, config: AutoHandoffConfig): AutoHandoffManager {
  return new AutoHandoffManager(host, config)
}
