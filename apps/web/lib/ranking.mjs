export const weights = { severity: 35, timing: 25, impact: 25, support: 15 };

// Use only observed ancestry in the same trace. A sibling failure is not a dependency.
export function rankServices(signals, spans, logs) {
  const affected = new Set(signals.map((s) => s.service));
  if (!affected.size) return [];
  const first = Math.min(...signals.map((s) => s.evidence.start));
  const services = new Map();
  function candidate(service) {
    if (!services.has(service))
      services.set(service, {
        service,
        metric: null,
        onset: null,
        callers: new Set(),
        span: null,
        log: null,
      });
    return services.get(service);
  }
  for (const { service, evidence } of signals) {
    const c = candidate(service);
    if (
      !c.metric ||
      evidence.score > c.metric.score ||
      (evidence.score === c.metric.score && evidence.start < c.metric.start)
    )
      c.metric = evidence;
    c.onset = Math.min(c.onset ?? Infinity, evidence.start);
  }
  const index = new Map(spans.map((s) => [s.trace_id + ':' + s.span_id, s]));
  const errors = new Map(
    logs
      .filter((l) => l.trace_id && l.span_id && l.severity >= 17)
      .map((l) => [l.trace_id + ':' + l.span_id, l]),
  );
  const latency = signals.some((s) => s.evidence.kind === 'latency');
  for (const span of spans) {
    if (!span.service || span.service === 'unknown') continue;
    const log = errors.get(span.trace_id + ':' + span.span_id);
    const linked = log?.service === span.service ? log : null;
    const slow =
      latency &&
      span.end_ns &&
      span.event_ns &&
      BigInt(span.end_ns) - BigInt(span.event_ns) > 50000000n;
    if (span.status_code !== 2 && !slow && !linked) continue;
    const callers = new Set(),
      seen = new Set([span.span_id]);
    let parent = span.parent;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const node = index.get(span.trace_id + ':' + parent);
      if (!node) break;
      if (node.service !== span.service && affected.has(node.service))
        callers.add(node.service);
      parent = node.parent;
    }
    if (!affected.has(span.service) && !callers.size) continue;
    const c = candidate(span.service);
    for (const name of callers) c.callers.add(name);
    if (linked && !c.log) c.log = linked;
    if (
      (span.status_code === 2 || slow) &&
      (!c.span ||
        (span.status_code === 2 && c.span.status_code !== 2) ||
        (span.status_code === c.span.status_code &&
          span.kind === 2 &&
          c.span.kind !== 2))
    )
      c.span = span;
  }
  return [...services.values()]
    .map((c) => {
      const severity = c.metric?.score ?? 0;
      // Onsets in the same detector interval are indistinguishable.
      const timing =
        c.onset === null
          ? 0
          : Math.max(0, 1 - Math.floor((c.onset - first) / 10000) / 6);
      const impact =
        c.callers.size /
        Math.max(1, affected.size - Number(affected.has(c.service)));
      const support = (Number(!!c.span) + Number(!!c.log)) / 2;
      const score =
        (weights.severity * severity +
          weights.timing * timing +
          weights.impact * impact +
          weights.support * support) /
        100;
      return {
        ...c,
        callers: [...c.callers].sort(),
        severity,
        timing,
        impact,
        support,
        score,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.service < b.service ? -1 : a.service > b.service ? 1 : 0),
    );
}
