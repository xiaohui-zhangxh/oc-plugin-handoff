type JsonRecord = Record<string, unknown>

export type ContinuationSession = {
  id: string
  metadata?: JsonRecord
}

export type ContinuationInput = {
  from: string
  to: string
  at: number
}

export type SubagentNoticeInput = {
  oldParentID: string
  targetID: string
  childID: string
  status: string
  description: string
  body: string
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

export function handoffFields(metadata: JsonRecord | undefined): JsonRecord {
  const value = metadata?.handoff
  return isRecord(value) ? { ...value } : {}
}

/** Old → new continuation pointer written on the session that handed off. */
export function continuationTarget(metadata: JsonRecord | undefined): string | undefined {
  const handoff = handoffFields(metadata)
  const continuation = handoff.continuation
  if (isRecord(continuation) && typeof continuation.to === "string" && continuation.to.trim()) {
    return continuation.to.trim()
  }
  // Sessions handed off by the earlier auto-handoff version only wrote autoHandoff.to.
  const auto = handoff.autoHandoff
  if (isRecord(auto) && typeof auto.to === "string" && auto.to.trim()) return auto.to.trim()
  return undefined
}

/** Explicit return-route override on a child session; survives its original parent handing off. */
export function reportToTarget(metadata: JsonRecord | undefined): string | undefined {
  const reportTo = handoffFields(metadata).reportTo
  return typeof reportTo === "string" && reportTo.trim() ? reportTo.trim() : undefined
}

export function isForkContinuation(metadata: JsonRecord | undefined): boolean {
  return handoffFields(metadata).fork === true
}

export function applyHandoffContinuation(
  metadata: JsonRecord | undefined,
  input: ContinuationInput,
): JsonRecord {
  const base: JsonRecord = isRecord(metadata) ? { ...metadata } : {}
  const handoff = handoffFields(metadata)
  handoff.continuation = { to: input.to, at: input.at }
  const marker =
    isRecord(base.codemodeAgent) && base.codemodeAgent.childID === input.from ? { ...base.codemodeAgent } : {}
  // Core's hasInactiveWorkerAncestor treats this marker as a closed worker ancestor and drops
  // delivery into the old parent instead of waking it; the plugin forwards job.updated receipts.
  base.codemodeAgent = { ...marker, childID: input.from, structured: false, closed: true }
  base.handoff = handoff
  return base
}

export function withReportRoute(metadata: JsonRecord | undefined, target: string): JsonRecord {
  const base: JsonRecord = isRecord(metadata) ? { ...metadata } : {}
  const handoff = handoffFields(metadata)
  handoff.reportTo = target
  base.handoff = handoff
  return base
}

export async function resolveLatestContinuation(
  getSession: (sessionID: string) => Promise<ContinuationSession | undefined>,
  startID: string,
  maxHops = 50,
): Promise<string> {
  let current = startID
  const seen = new Set<string>([current])
  for (let hop = 0; hop < maxHops; hop++) {
    const info = await getSession(current)
    const next = info ? continuationTarget(info.metadata) : undefined
    if (!next || seen.has(next)) break
    const nextInfo = await getSession(next)
    if (!nextInfo) break
    seen.add(next)
    current = next
  }
  return current
}

function textParts(message: unknown): string {
  if (!isRecord(message) || message.type !== "assistant" || !Array.isArray(message.content)) return ""
  return message.content
    .filter((part): part is JsonRecord => isRecord(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => (part.text as string).trim())
    .filter(Boolean)
    .join("\n\n")
}

export function lastAssistantText(messages: unknown): string {
  if (!Array.isArray(messages)) return ""
  for (let index = messages.length - 1; index >= 0; index--) {
    const text = textParts(messages[index])
    if (text) return text
  }
  return ""
}

export function subagentFallbackBody(status: string): string {
  if (status === "cancelled") return "Subagent cancelled"
  if (status === "completed") return "Subagent completed without a text response."
  return "Subagent failed"
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function formatSubagentRerouteNotice(input: SubagentNoticeInput): string {
  const body = input.body || subagentFallbackBody(input.status)
  return [
    `[子代理回执改路] 原会话 ${input.oldParentID} 已交棒，以下回执转交给最新继续会话 ${input.targetID}；该子代理以后的回执也走这条新路由。`,
    "",
    `<background-result kind="subagent" sessionID="${escapeAttribute(input.childID)}" state="${escapeAttribute(input.status)}" description="${escapeAttribute(input.description)}">`,
    body,
    "</background-result>",
  ].join("\n")
}
