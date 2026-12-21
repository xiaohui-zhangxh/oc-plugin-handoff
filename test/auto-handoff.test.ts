import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import {
  AUTO_HANDOFF_COMPACTIONS_KEY,
  AUTO_HANDOFF_INTERCEPT_KEY,
  AUTO_HANDOFF_MARKER_KEY,
  AUTO_HANDOFF_SUMMARY_PREFIX,
  autoHandoffPrompt,
  autoHandoffSummary,
  autoHandoffTitle,
  createAutoHandoffManager,
  expandHome,
  parseAutoHandoffOptions,
  resolveAutoHandoffFiles,
  type AutoHandoffCompactionEvent,
  type AutoHandoffHost,
  type AutoHandoffSession,
} from "../src/auto-handoff"

function createHost(options?: { failPrompt?: boolean }) {
  const calls: string[] = []
  const storage = new Map<string, string>()
  const sessions = new Map<string, AutoHandoffSession>()
  const createInputs: Array<Record<string, unknown>> = []
  const prompts: string[] = []
  const updates: Array<Record<string, unknown>> = []
  const interrupts: string[] = []
  const errors: string[] = []
  let created = 0
  let failPrompt = options?.failPrompt ?? false
  const host: AutoHandoffHost = {
    getSession: async (sessionID) => sessions.get(sessionID),
    createSession: async (input) => {
      calls.push("create")
      created++
      const id = `ses_new_${created}`
      createInputs.push({ ...input, id })
      sessions.set(id, { id, title: input.title, metadata: input.metadata })
      return { id }
    },
    promptSession: async (input) => {
      calls.push(`prompt:${input.sessionID}`)
      prompts.push(input.text)
      if (failPrompt) throw new Error("prompt failed")
    },
    updateSession: async (input) => {
      calls.push(`update:${input.sessionID}`)
      updates.push({ ...input })
      const current = sessions.get(input.sessionID)
      if (current) {
        sessions.set(input.sessionID, {
          ...current,
          archived: input.archived ?? current.archived,
          metadata: input.metadata ?? current.metadata,
        })
      }
    },
    removeSession: async (input) => {
      calls.push(`remove:${input.sessionID}`)
      sessions.delete(input.sessionID)
    },
    interruptSession: async (input) => {
      calls.push(`interrupt:${input.sessionID}`)
      interrupts.push(input.sessionID)
    },
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, value)
      },
      remove: async (key) => {
        storage.delete(key)
      },
    },
    now: () => 123,
    log: () => {},
    error: (message, cause) => errors.push(`${message}: ${String(cause)}`),
  }
  return {
    host,
    calls,
    storage,
    sessions,
    createInputs,
    prompts,
    updates,
    interrupts,
    errors,
    setFailPrompt: (value: boolean) => {
      failPrompt = value
    },
    seedSession: (info: AutoHandoffSession) => sessions.set(info.id, info),
    seedCount: (sessionID: string, count: number) =>
      storage.set(`${AUTO_HANDOFF_COMPACTIONS_KEY}${sessionID}`, JSON.stringify({ count })),
  }
}

describe("auto handoff options", () => {
  test("disabled by default and accepts a positive threshold", () => {
    expect(parseAutoHandoffOptions({}).enabled).toBe(false)
    expect(parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 0 } }).enabled).toBe(false)
    const config = parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 3 } })
    expect(config.enabled).toBe(true)
    expect(config.afterCompactions).toBe(3)
  })

  test("accepts a numeric shorthand and rejects invalid values", () => {
    expect(parseAutoHandoffOptions({ autoHandoff: 2 }).afterCompactions).toBe(2)
    expect(parseAutoHandoffOptions({ autoHandoff: "bad" }).enabled).toBe(false)
    expect(parseAutoHandoffOptions({ autoHandoff: { threshold: -1 } }).enabled).toBe(false)
  })

  test("resolves the matching directory rule without touching other projects", () => {
    const config = parseAutoHandoffOptions({
      autoHandoff: {
        afterCompactions: 3,
        resumeFiles: ["base.md"],
        directoryRules: [
          { directory: "/repo", resumeFiles: ["~/ledger.md"], instructions: "repo rule" },
          { directory: "/repo/sub", resumeFiles: ["sub.md"] },
        ],
      },
    })
    const hit = resolveAutoHandoffFiles(config, "/repo/sub/worktree")
    expect(hit.resumeFiles).toEqual([resolve("/repo/sub", "sub.md")])
    expect(hit.instructions).toBe("")
    const sibling = resolveAutoHandoffFiles(config, "/repo-other")
    expect(sibling.resumeFiles).toEqual([resolve("/repo-other", "base.md")])
    expect(sibling.instructions).toBe("")
  })

  test("expands home paths", () => {
    expect(expandHome("~/x.md", "/home/u")).toBe("/home/u/x.md")
    expect(expandHome("/abs/x.md", "/home/u")).toBe("/abs/x.md")
  })
})

describe("auto handoff prompt", () => {
  test("titles do not stack the auto suffix", () => {
    expect(autoHandoffTitle("工作秘书")).toBe("工作秘书 · 自动续接")
    expect(autoHandoffTitle("工作秘书 · 自动续接")).toBe("工作秘书 · 自动续接")
  })

  test("describes the intercepted compaction and requires re-reading AGENTS.md and resume files", () => {
    const prompt = autoHandoffPrompt({
      parentID: "ses_a",
      parentTitle: "工作秘书",
      directory: "/repo",
      compactions: 2,
      threshold: 3,
      resumeFiles: ["/ledger.md"],
      instructions: "先看台账。",
      intercepted: true,
    })
    expect(prompt).toContain("第 3 次压缩触发时已拦截")
    expect(prompt).toContain("未调用摘要模型")
    expect(prompt).toContain("AGENTS.md")
    expect(prompt).toContain("git status")
    expect(prompt).toContain("/ledger.md")
    expect(prompt).toContain("先看台账。")
    expect(prompt).toContain("原会话：ses_a")
  })

  test("falls back to task/handoff files when no resume files are configured", () => {
    const prompt = autoHandoffPrompt({
      parentID: "ses_a",
      parentTitle: "任务",
      compactions: 2,
      threshold: 2,
      resumeFiles: [],
    })
    expect(prompt).toContain("2/2")
    expect(prompt).toContain("task.md")
    expect(prompt).toContain("handoff.md")
  })

  test("supplied summary marks the compaction as intercepted", () => {
    expect(autoHandoffSummary()).toStartWith(AUTO_HANDOFF_SUMMARY_PREFIX)
    expect(autoHandoffSummary()).toContain("未调用摘要模型")
  })
})

describe("auto handoff manager", () => {
  test("intercepts the threshold compaction, creates a new session, archives and interrupts the old one", async () => {
    const fake = createHost()
    fake.seedSession({
      id: "ses_old",
      title: "工作秘书",
      location: { directory: "/repo" },
      time: { busy: 1, idle: 0 },
    })
    fake.seedCount("ses_old", 2)
    const manager = createAutoHandoffManager(
      fake.host,
      parseAutoHandoffOptions({
        autoHandoff: { afterCompactions: 3, resumeFiles: ["resume.md"], instructions: "继续原任务。" },
      }),
    )
    const event: AutoHandoffCompactionEvent = { sessionID: "ses_old" }

    expect(await manager.interceptCompaction(event)).toBe(true)
    expect(event.result?.summary).toStartWith(AUTO_HANDOFF_SUMMARY_PREFIX)
    expect(event.result?.metadata).toEqual({ autoHandoff: true, intercepted: true })
    expect(fake.calls).toEqual(["create", "prompt:ses_new_1", "update:ses_old", "interrupt:ses_old"])
    expect(fake.createInputs[0]?.title).toBe("工作秘书 · 自动续接")
    expect((fake.createInputs[0]?.metadata as { handoff?: Record<string, unknown> })?.handoff).toMatchObject({
      parent: "ses_old",
      kind: "handoff",
      fork: true,
    })
    expect(fake.prompts).toHaveLength(1)
    expect(fake.prompts[0]).toContain("第 3 次压缩触发时已拦截")
    expect(fake.prompts[0]).toContain("/repo/resume.md")
    expect(fake.prompts[0]).toContain("继续原任务。")
    expect(fake.prompts[0]).toContain("不需要写结果文件")
    expect(fake.prompts[0]).not.toContain("结束前必须写结果文件")
    expect(fake.updates[0]).toMatchObject({ sessionID: "ses_old", archived: true })
    const oldMetadata = fake.updates[0]?.metadata as {
      handoff?: { continuation?: Record<string, unknown>; autoHandoff?: Record<string, unknown> }
      codemodeAgent?: Record<string, unknown>
    }
    expect(oldMetadata.handoff?.continuation).toMatchObject({ to: "ses_new_1", at: 123 })
    expect(oldMetadata.codemodeAgent).toMatchObject({ childID: "ses_old", structured: false, closed: true })
    expect(oldMetadata.handoff?.autoHandoff).toMatchObject({
      to: "ses_new_1",
      compactions: 2,
      threshold: 3,
      trigger: "compaction",
      intercepted: true,
    })
    expect(fake.interrupts).toEqual(["ses_old"])
    const marker = JSON.parse(fake.storage.get(`${AUTO_HANDOFF_MARKER_KEY}ses_old`) ?? "null")
    expect(marker).toMatchObject({ to: "ses_new_1", compactions: 2, threshold: 3, trigger: "compaction" })
    expect(fake.storage.get(`${AUTO_HANDOFF_INTERCEPT_KEY}ses_old`)).toBe("1")
  })

  test("allows normal compaction below the threshold and counts ended events with dedupe", async () => {
    const fake = createHost()
    fake.seedSession({ id: "ses_old", title: "任务" })
    const manager = createAutoHandoffManager(
      fake.host,
      parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 3 } }),
    )
    const event: AutoHandoffCompactionEvent = { sessionID: "ses_old" }

    expect(await manager.interceptCompaction(event)).toBe(false)
    expect(event.result).toBeUndefined()
    expect(fake.calls).toEqual([])
    expect(await manager.handleCompactionEnded("ses_old", "evt1")).toEqual({ count: 1, counted: true })
    expect(await manager.handleCompactionEnded("ses_old", "evt1")).toEqual({ count: 1, counted: false })
    expect(await manager.handleCompactionEnded("ses_old", "evt2")).toEqual({ count: 2, counted: true })
    expect(await manager.readCompactionCount("ses_old")).toBe(2)
  })

  test("ignores ended events from an intercepted compaction and does not hand off twice", async () => {
    const fake = createHost()
    fake.seedSession({ id: "ses_old", title: "工作秘书" })
    fake.seedCount("ses_old", 2)
    const manager = createAutoHandoffManager(
      fake.host,
      parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 3 } }),
    )
    const first: AutoHandoffCompactionEvent = { sessionID: "ses_old" }
    const second: AutoHandoffCompactionEvent = { sessionID: "ses_old" }
    expect(await manager.interceptCompaction(first)).toBe(true)
    expect(await manager.interceptCompaction(second)).toBe(false)
    expect(second.result).toBeUndefined()
    expect(fake.createInputs).toHaveLength(1)
    expect(await manager.handleCompactionEnded("ses_old", "evt3")).toEqual({ count: 2, counted: false })
  })

  test("skips subagents, archived sessions, existing markers and already handed off sessions", async () => {
    const config = parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 1 } })
    const cases: Array<{ name: string; setup: (fake: ReturnType<typeof createHost>) => void; sessionID: string }> = [
      {
        name: "subagent",
        sessionID: "ses_sub",
        setup: (fake) => fake.seedSession({ id: "ses_sub", parentID: "ses_parent", title: "子代理" }),
      },
      {
        name: "archived",
        sessionID: "ses_archived",
        setup: (fake) => fake.seedSession({ id: "ses_archived", archived: true, title: "旧会话" }),
      },
      {
        name: "already handed off metadata",
        sessionID: "ses_done",
        setup: (fake) =>
          fake.seedSession({
            id: "ses_done",
            title: "已接棒",
            metadata: { handoff: { autoHandoff: { to: "ses_next" } } },
          }),
      },
      {
        name: "marker",
        sessionID: "ses_marked",
        setup: (fake) => {
          fake.seedSession({ id: "ses_marked", title: "已标记" })
          fake.storage.set(`${AUTO_HANDOFF_MARKER_KEY}ses_marked`, JSON.stringify({ to: "ses_next" }))
        },
      },
    ]
    for (const entry of cases) {
      const fake = createHost()
      entry.setup(fake)
      const manager = createAutoHandoffManager(fake.host, config)
      const event: AutoHandoffCompactionEvent = { sessionID: entry.sessionID }
      expect(await manager.interceptCompaction(event)).toBe(false)
      expect(event.result).toBeUndefined()
      expect(fake.calls).toEqual([])
    }
    const disabled = createHost()
    disabled.seedSession({ id: "ses_old", title: "任务" })
    const manager = createAutoHandoffManager(disabled.host, parseAutoHandoffOptions({}))
    const event: AutoHandoffCompactionEvent = { sessionID: "ses_old" }
    expect(await manager.interceptCompaction(event)).toBe(false)
    expect(event.result).toBeUndefined()
  })

  test("rolls back the supplied result and created session when prompting the new session fails", async () => {
    const fake = createHost({ failPrompt: true })
    fake.seedSession({ id: "ses_old", title: "工作秘书" })
    fake.seedCount("ses_old", 2)
    const manager = createAutoHandoffManager(
      fake.host,
      parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 3 } }),
    )
    const event: AutoHandoffCompactionEvent = { sessionID: "ses_old" }

    expect(await manager.interceptCompaction(event)).toBe(false)
    expect(event.result).toBeUndefined()
    expect(fake.calls).toEqual(["create", "prompt:ses_new_1", "remove:ses_new_1"])
    expect(fake.storage.get(`${AUTO_HANDOFF_MARKER_KEY}ses_old`)).toBeUndefined()
    expect(fake.storage.get(`${AUTO_HANDOFF_INTERCEPT_KEY}ses_old`)).toBeUndefined()
    expect(fake.updates).toEqual([])
    expect(fake.interrupts).toEqual([])
    expect(fake.sessions.has("ses_new_1")).toBe(false)
    expect(fake.errors.some((entry) => entry.includes("prompt failed"))).toBe(true)
  })

  test("idle fallback hands off once when the completed count already reached the threshold", async () => {
    const fake = createHost()
    fake.seedSession({ id: "ses_old", title: "旧任务", time: { busy: 0, idle: 10 } })
    fake.seedCount("ses_old", 2)
    const manager = createAutoHandoffManager(
      fake.host,
      parseAutoHandoffOptions({ autoHandoff: { afterCompactions: 2 } }),
    )

    expect(await manager.handoffIfNeeded("ses_old")).toBe("ses_new_1")
    expect(fake.calls).toEqual(["create", "prompt:ses_new_1", "update:ses_old"])
    expect(fake.prompts[0]).toContain("2/2")
    expect(fake.prompts[0]).not.toContain("未调用摘要模型")
    const oldMetadata = fake.updates[0]?.metadata as { handoff?: { continuation?: Record<string, unknown> } }
    expect(oldMetadata.handoff?.continuation).toMatchObject({ to: "ses_new_1", at: 123 })
    expect(await manager.handoffIfNeeded("ses_old")).toBeUndefined()
    expect(fake.createInputs).toHaveLength(1)
  })
})
