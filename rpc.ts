import { Rpc } from "@opencode/plugin/rpc"

export type HandoffStatus = "idle" | "running" | "failed" | "deleted"
export type HandoffKind = "handoff" | "pipeline"

export type HandoffNode = {
  id: string
  parentID?: string
  title: string
  agent?: string
  directory?: string
  created: number
  updated?: number
  idle?: number
  status: HandoffStatus
  subagentCount: number
  missing?: boolean
  kind?: HandoffKind
  tag?: string
}

export type HandoffEdge = {
  from: string
  to: string
  at: number
}

export type HandoffGraph = {
  rootID: string
  currentID: string
  nodes: HandoffNode[]
  edges: HandoffEdge[]
  truncated?: boolean
}

export type HandoffGraphInput = {
  sessionID: string
}

export type SubagentRow = {
  id: string
  title: string
  agent?: string
  status: "idle" | "running" | "failed"
  created: number
  updated?: number
}

export type SubagentList = {
  rows: SubagentRow[]
  total: number
}

export type SubagentListInput = {
  sessionID: string
  limit?: number
}

export type ForkInput = {
  sessionID: string
  prompt: string
}

export type ForkResult = {
  ok: boolean
  sessionID?: string
  title?: string
  prompted?: boolean
  error?: string
}

export type TagInput = {
  sessionID: string
  tag?: string
}

export type TagResult = {
  ok: boolean
  error?: string
}

export type StageWindowInput = {
  server: string
  sessions: string[]
  focus?: string
}

export type StageWindowResult = {
  ok: boolean
  error?: string
}

export type WindowGroup = {
  server?: string
  sessions: string[]
  focus?: string
}

export type Candidate = {
  id: string
  title: string
  agent?: string
  directory?: string
  updated?: number
}

export type CandidatesResult = {
  rows: Candidate[]
  parent?: string
}

export type LinkResult = {
  ok: boolean
  error?: string
}

export type UnlinkResult = {
  ok: boolean
  error?: string
}

const optionalString = { type: "string" } as const

const node = {
  type: "object",
  properties: {
    id: { type: "string" },
    parentID: optionalString,
    title: { type: "string" },
    agent: optionalString,
    directory: optionalString,
    created: { type: "number" },
    updated: { type: "number" },
    idle: { type: "number" },
    status: { type: "string", enum: ["idle", "running", "failed", "deleted"] },
    subagentCount: { type: "number" },
    missing: { type: "boolean" },
    kind: { type: "string", enum: ["handoff", "pipeline"] },
    tag: optionalString,
  },
  required: ["id", "title", "created", "status", "subagentCount"],
  additionalProperties: false,
} as const

const edge = {
  type: "object",
  properties: {
    from: { type: "string" },
    to: { type: "string" },
    at: { type: "number" },
  },
  required: ["from", "to", "at"],
  additionalProperties: false,
} as const

const row = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    agent: optionalString,
    status: { type: "string", enum: ["idle", "running", "failed"] },
    created: { type: "number" },
    updated: { type: "number" },
  },
  required: ["id", "title", "status", "created"],
  additionalProperties: false,
} as const

export const Handoff = Rpc.define({
  id: "handoff",
  methods: {
    graph: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          rootID: { type: "string" },
          currentID: { type: "string" },
          nodes: { type: "array", items: node },
          edges: { type: "array", items: edge },
          truncated: { type: "boolean" },
        },
        required: ["rootID", "currentID", "nodes", "edges"],
        additionalProperties: false,
      },
    },
    subagents: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          rows: { type: "array", items: row },
          total: { type: "number" },
        },
        required: ["rows", "total"],
        additionalProperties: false,
      },
    },
    fork: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          prompt: { type: "string" },
        },
        required: ["sessionID", "prompt"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          sessionID: { type: "string" },
          title: { type: "string" },
          prompted: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    stageWindow: {
      input: {
        type: "object",
        properties: {
          server: { type: "string" },
          sessions: { type: "array", items: { type: "string" } },
          focus: { type: "string" },
        },
        required: ["server", "sessions"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    claimWindow: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          server: { type: "string" },
          sessions: { type: "array", items: { type: "string" } },
          focus: { type: "string" },
        },
        required: ["sessions"],
        additionalProperties: false,
      },
    },
    candidates: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          rows: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                title: { type: "string" },
                agent: { type: "string" },
                directory: { type: "string" },
                updated: { type: "number" },
              },
              required: ["id", "title"],
              additionalProperties: false,
            },
          },
          parent: { type: "string" },
        },
        required: ["rows"],
        additionalProperties: false,
      },
    },
    link: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          parentID: { type: "string" },
        },
        required: ["sessionID", "parentID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    unlink: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    tag: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          tag: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
