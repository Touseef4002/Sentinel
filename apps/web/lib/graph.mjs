// Start at observed entry points. A disconnected cycle has no entry point,
// so seed its first unplaced service when the current component is exhausted.
export function layout(services, edges) {
  const targets = new Set(edges.map((e) => e.target));
  const levels = new Map();
  const queue = [];
  function enqueue(service, level) {
    if (levels.has(service)) return;
    levels.set(service, level);
    queue.push(service);
  }
  for (const service of services)
    if (!targets.has(service)) enqueue(service, 0);
  while (levels.size < services.length || queue.length) {
    if (!queue.length)
      enqueue(
        services.find((s) => !levels.has(s)),
        0,
      );
    const parent = queue.shift();
    for (const edge of edges)
      if (edge.source === parent) enqueue(edge.target, levels.get(parent) + 1);
  }
  const columns = [];
  for (const [service, level] of levels) (columns[level] ??= []).push(service);
  const height = Math.max(1, ...columns.map((c) => c.length)) * 104 + 60;
  const positions = new Map();
  columns.forEach((column, x) =>
    column.forEach((s, i) =>
      positions.set(s, {
        x: 24 + x * 256,
        y: height / 2 + (i - (column.length - 1) / 2) * 104,
      }),
    ),
  );
  return { positions, width: columns.length * 256 - 76 + 48, height };
}
