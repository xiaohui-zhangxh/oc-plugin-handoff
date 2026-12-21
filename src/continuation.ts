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
  // Never touch core's codemodeAgent marker here: a closed worker makes requireOpen reject prompts
  // (HTTP 409) on the old session, so handing off must only write plugin-owned handoff metadata.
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
