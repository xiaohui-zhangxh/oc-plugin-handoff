import type { HandoffGraph, HandoffNode } from "../rpc"

export type TreeRow = {
  node: HandoffNode
  depth: number
  /** For each ancestor level, whether its vertical trunk continues below this row's midpoint. */
  lines: boolean[]
}

export function childrenOf(graph: HandoffGraph): Map<string, HandoffNode[]> {
  const children = new Map<string, HandoffNode[]>()
  for (const node of graph.nodes) {
    if (!node.parentID) continue
    const siblings = children.get(node.parentID)
    if (siblings) siblings.push(node)
    else children.set(node.parentID, [node])
  }
  for (const siblings of children.values()) {
    siblings.sort((left, right) => left.created - right.created || left.id.localeCompare(right.id))
  }
  return children
}

export function pathTo(graph: HandoffGraph, id: string): string[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const path: string[] = []
  const seen = new Set<string>()
  let current: string | undefined = id
  while (current && !seen.has(current)) {
    seen.add(current)
    path.push(current)
    current = nodes.get(current)?.parentID
  }
  return path
}

/** Root-to-current path, including current so its direct children stay visible. */
export function defaultExpanded(graph: HandoffGraph): Set<string> {
  return new Set(pathTo(graph, graph.currentID))
}

/**
 * Flatten the handoff tree into the rows that are visible with `expanded`.
 * `lines[i]` says whether the trunk at ancestor level i has to be drawn through this row.
 */
export function visibleRows(graph: HandoffGraph, expanded: ReadonlySet<string>): TreeRow[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const children = childrenOf(graph)
  const rows: TreeRow[] = []
  const seen = new Set<string>()

  const visit = (node: HandoffNode, depth: number, lines: boolean[]) => {
    if (seen.has(node.id)) return
    seen.add(node.id)
    rows.push({ node, depth, lines })
    if (!expanded.has(node.id)) return
    const kids = children.get(node.id) ?? []
    kids.forEach((child, index) => {
      const last = index === kids.length - 1
      // The child's level trunk continues below it unless it is the last sibling.
      visit(child, depth + 1, [...lines, !last])
    })
  }

  const root = nodes.get(graph.rootID)
  if (root) visit(root, 0, [])
  return rows
}
