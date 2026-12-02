import { describe, expect, test } from "bun:test"
import type { HandoffGraph } from "../rpc"
import { defaultExpanded, pathTo, visibleRows } from "../src/view"

function node(id: string, parentID?: string, created = 0): HandoffGraph["nodes"][number] {
  return {
    id,
    title: id,
    ...(parentID ? { parentID } : {}),
    created,
    status: "idle",
    subagentCount: 0,
  }
}

function graph(): HandoffGraph {
  return {
    rootID: "R",
    currentID: "A1",
    edges: [],
    nodes: [
      node("R", undefined, 1),
      node("A", "R", 2),
      node("B", "R", 3),
      node("A1", "A", 4),
      node("B1", "B", 5),
    ],
  }
}

describe("handoff tree view", () => {
  test("default expansion is the root-to-current path", () => {
    expect(pathTo(graph(), "A1")).toEqual(["A1", "A", "R"])
    expect([...defaultExpanded(graph())].sort()).toEqual(["A", "A1", "R"])
  })

  test("shows the path, the current children and the current siblings", () => {
    const rows = visibleRows(graph(), defaultExpanded(graph()))
    expect(rows.map((row) => row.node.id)).toEqual(["R", "A", "A1", "B"])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 1])
  })

  test("collapsed non-current branches keep their children hidden", () => {
    const rows = visibleRows(graph(), new Set(["R"]))
    expect(rows.map((row) => row.node.id)).toEqual(["R", "A", "B"])
    expect(rows.map((row) => row.lines)).toEqual([[], [true], [false]])
  })

  test("expanding a branch reveals its children", () => {
    const rows = visibleRows(graph(), new Set(["R", "A", "B"]))
    expect(rows.map((row) => row.node.id)).toEqual(["R", "A", "A1", "B", "B1"])
    expect(rows.find((row) => row.node.id === "B1")?.lines).toEqual([false, false])
  })

  test("a metadata cycle cannot recurse forever", () => {
    const cyclic: HandoffGraph = {
      rootID: "A",
      currentID: "B",
      edges: [],
      nodes: [node("A", "B"), node("B", "A")],
    }
    const rows = visibleRows(cyclic, new Set(["A", "B"]))
    expect(rows.map((row) => row.node.id)).toEqual(["A", "B"])
    expect(pathTo(cyclic, "B")).toEqual(["B", "A"])
  })
})
