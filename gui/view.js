// Tree flattening helpers shared by the Psychoscript GUI. Kept in step with src/view.ts.

function childrenOf(graph) {
  const children = new Map();
  for (const node of graph.nodes) {
    if (!node.parentID) continue;
    const siblings = children.get(node.parentID);
    if (siblings) siblings.push(node);
    else children.set(node.parentID, [node]);
  }
  for (const siblings of children.values()) {
    siblings.sort((left, right) => left.created - right.created || left.id.localeCompare(right.id));
  }
  return children;
}

function pathTo(graph, id) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const path = [];
  const seen = new Set();
  let current = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    path.push(current);
    current = nodes.get(current) && nodes.get(current).parentID;
  }
  return path;
}

// Root-to-current path, including current so its direct children stay visible.
function defaultExpanded(graph) {
  return new Set(pathTo(graph, graph.currentID));
}

// Flatten the handoff tree into the rows visible with `expanded`.
function visibleRows(graph, expanded) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const children = childrenOf(graph);
  const rows = [];
  const seen = new Set();

  const visit = (node, depth, lines) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    rows.push({ node, depth, lines });
    if (!expanded.has(node.id)) return;
    const kids = children.get(node.id) || [];
    kids.forEach((child, index) => {
      const last = index === kids.length - 1;
      visit(child, depth + 1, lines.concat([!last]));
    });
  };

  const root = nodes.get(graph.rootID);
  if (root) visit(root, 0, []);
  return rows;
}

module.exports = { childrenOf, pathTo, defaultExpanded, visibleRows };
