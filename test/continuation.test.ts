import { describe, expect, test } from "bun:test"
import {
  applyHandoffContinuation,
  continuationTarget,
  isForkContinuation,
  reportToTarget,
  resolveLatestContinuation,
  withReportRoute,
} from "../src/continuation"
import { handoffForkText } from "../src/handoff-prompts"

describe("continuation pointers", () => {
  test("writes old → new continuation without touching core's codemodeAgent marker", () => {
    const metadata = applyHandoffContinuation(
      { handoff: { parent: "ses_root", kind: "handoff", at: 10, tag: "work" }, other: true },
      { from: "ses_old", to: "ses_new", at: 123 },
    )
    expect(metadata.other).toBe(true)
    expect(metadata.handoff).toMatchObject({
      parent: "ses_root",
      kind: "handoff",
      at: 10,
      tag: "work",
      continuation: { to: "ses_new", at: 123 },
    })
    expect(metadata.codemodeAgent).toBeUndefined()
    expect(continuationTarget(metadata)).toBe("ses_new")
  })

  test("preserves an existing unrelated codemodeAgent marker", () => {
    const metadata = applyHandoffContinuation(
      { codemodeAgent: { childID: "ses_old", structured: true, kind: "agent" } },
      { from: "ses_old", to: "ses_new", at: 123 },
    )
    expect(metadata.codemodeAgent).toEqual({ childID: "ses_old", structured: true, kind: "agent" })
  })

  test("falls back to legacy autoHandoff.to and reads reportTo", () => {
    expect(
      continuationTarget({ handoff: { continuation: { to: "ses_new" } } }),
    ).toBe("ses_new")
    expect(continuationTarget({ handoff: { autoHandoff: { to: "ses_auto" } } })).toBe("ses_auto")
    expect(continuationTarget({ handoff: {} })).toBeUndefined()
    const routed = withReportRoute({ handoff: { parent: "ses_old", kind: "handoff" } }, "ses_latest")
    expect(reportToTarget(routed)).toBe("ses_latest")
    expect(routed.handoff).toMatchObject({ parent: "ses_old", kind: "handoff", reportTo: "ses_latest" })
  })

  test("only new fork continuations are suppressed as fork reports", () => {
    expect(isForkContinuation({ handoff: { kind: "handoff", fork: true } })).toBe(true)
    expect(isForkContinuation({ handoff: { kind: "handoff" } })).toBe(false)
    expect(isForkContinuation({ handoff: { kind: "pipeline" } })).toBe(false)
  })

  test("follows the chain to the latest existing continuation and tolerates cycles or missing targets", async () => {
    const sessions = new Map([
      ["ses_a", { id: "ses_a", metadata: { handoff: { continuation: { to: "ses_b", at: 1 } } } }],
      ["ses_b", { id: "ses_b", metadata: { handoff: { continuation: { to: "ses_c", at: 2 } } } }],
      ["ses_c", { id: "ses_c", metadata: {} }],
      ["loop_a", { id: "loop_a", metadata: { handoff: { continuation: { to: "loop_b", at: 1 } } } }],
      ["loop_b", { id: "loop_b", metadata: { handoff: { continuation: { to: "loop_a", at: 2 } } } }],
      ["gone", { id: "gone", metadata: { handoff: { continuation: { to: "missing", at: 1 } } } }],
    ])
    const lookup = async (id: string) => sessions.get(id)
    expect(await resolveLatestContinuation(lookup, "ses_a")).toBe("ses_c")
    expect(await resolveLatestContinuation(lookup, "ses_b")).toBe("ses_c")
    expect(await resolveLatestContinuation(lookup, "loop_a")).toBe("loop_b")
    expect(await resolveLatestContinuation(lookup, "gone")).toBe("gone")
    expect(await resolveLatestContinuation(lookup, "unknown")).toBe("unknown")
  })
})

describe("fork handoff prompt", () => {
  test("manual handoff is phrased as a fork continuation, not a dispatched report", () => {
    const text = handoffForkText({ handoff: "/tmp/h.md", next: "继续实现 A", oldSessionID: "ses_old" })
    expect(text).toContain("读取 handoff：/tmp/h.md")
    expect(text).toContain("分身（fork）")
    expect(text).toContain("继续实现 A")
    expect(text).toContain("不需要写结果文件")
    expect(text).toContain("不需要向原会话回传完成结果")
    expect(text).not.toContain("父会话负责归集")
    expect(text).not.toContain("父会话收不到完成回报")
    expect(text).not.toContain("结束前（完成 / 阻塞 / 需要评审都算结束）必须写结果文件")
  })
})
