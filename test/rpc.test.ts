import { describe, expect, test } from "bun:test"
import { Handoff } from "../rpc"

describe("rpc contracts", () => {
  test("handoff node kind only exposes handoff and pipeline", () => {
    const graph = Handoff.methods.graph as unknown as {
      output: { properties: { nodes: { items: { properties: { kind: { enum: string[] } } } } } }
    }
    expect(graph.output.properties.nodes.items.properties.kind.enum).toEqual(["handoff", "pipeline"])
  })

  test("old handoff methods remain registered", () => {
    expect(Object.keys(Handoff.methods).sort()).toEqual([
      "candidates",
      "claimWindow",
      "fork",
      "graph",
      "link",
      "stageWindow",
      "subagents",
      "tag",
      "unlink",
    ])
  })
})
