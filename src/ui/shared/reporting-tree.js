// Project the reporting graph into one visible group. Cross-group managers are displayed by the caller.
export function reportingTree(items, nameOf, parentOf) {
  const rows = new Map(items.map((item) => [nameOf(item), { item, depth: 0, children: [] }]));
  const roots = [];
  for (const [name, row] of rows) {
    const parent = rows.get(parentOf(row.item));
    if (parent && parent !== row) parent.children.push(row);
    else roots.push(row);
  }
  const ordered = [];
  const stack = [...roots].reverse();
  while (stack.length) {
    const row = stack.pop();
    ordered.push(row);
    for (let i = row.children.length - 1; i >= 0; i--) {
      const child = row.children[i];
      child.depth = row.depth + 1;
      stack.push(child);
    }
  }
  // A stale or malformed payload must still show every row, even a component without a root.
  if (ordered.length !== rows.size) {
    const placed = new Set(ordered);
    for (const row of rows.values()) {
      if (placed.has(row)) continue;
      row.children = [];
      roots.push(row);
      ordered.push(row);
    }
  }
  return { roots, ordered };
}
