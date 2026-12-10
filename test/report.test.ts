import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { parseResultStatus, resultHash, resultPathFor } from "../src/report"

describe("handoff report", () => {
  test("result path sits next to the handoff file and includes the child session", () => {
    expect(resultPathFor("/repo/tmp/handoff/20261210-task.md", "ses_abc123")).toBe(
      "/repo/tmp/handoff/20261210-task.result-ses_abc123.md",
    )
    expect(resultPathFor("/repo/tmp/handoff/20261210-task", "ses_abc123")).toBe(
      "/repo/tmp/handoff/20261210-task.result-ses_abc123.md",
    )
  })

  test("status parsing accepts markdown list, bold and backticks", () => {
    expect(parseResultStatus("# handoff result\n- status: done\n")).toBe("done")
    expect(parseResultStatus("**status**: blocked")).toBe("blocked")
    expect(parseResultStatus("- status: `needs_review`")).toBe("needs_review")
    expect(parseResultStatus("status: FAILED")).toBe("failed")
  })

  test("status parsing rejects free text and unknown values", () => {
    expect(parseResultStatus("- status: 已完成")).toBe("unknown")
    expect(parseResultStatus("status: doneish")).toBe("unknown")
    expect(parseResultStatus("")).toBe("unknown")
  })

  test("same result text has a stable hash and changed text does not", () => {
    expect(resultHash("a")).toBe(resultHash("a"))
    expect(resultHash("a")).not.toBe(resultHash("b"))
    expect(resultHash("a")).toMatch(/^[0-9a-f]{64}$/)
  })

  test("result path does not depend on cwd for relative handoff paths", () => {
    expect(resultPathFor(join("tmp", "handoff", "x.md"), "ses_1").endsWith(join("tmp", "handoff", "x.result-ses_1.md"))).toBe(true)
  })
})
