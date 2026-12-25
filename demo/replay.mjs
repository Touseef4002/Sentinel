// Run inside the web container. Replay stored metrics without advancing the live detector.
import { read, redFilter, decodePoints } from './lib/clickhouse.mjs';
import { evaluate, windowMs } from './lib/detection.mjs';
import { summarize } from './lib/red.mjs';
import { investigate } from './lib/evidence.mjs';

const ns = (ms) => String(BigInt(ms) * 1000000n);
const results = [];
for (const run of JSON.parse(process.argv[2])) {
  const start = run.control.start,
    end = run.test.end;
  const params = { suffix: run.suffix, start: ns(start), end: ns(end) };
  const metrics = await read(
    `SELECT service,event_ns,payload FROM telemetry WHERE project='demo'
    AND endsWith(service,{suffix:String}) AND ${redFilter}
    AND event_ns BETWEEN {start:UInt64} AND {end:UInt64} ORDER BY event_ns,id`,
    params,
  );
  const states = new Map();
  const signals = [];
  for (
    let t = Math.ceil(start / windowMs) * windowMs;
    t <= end;
    t += windowMs
  ) {
    const points = decodePoints(
      metrics.filter(
        (m) =>
          BigInt(m.event_ns) >= BigInt(ns(t - 2 * windowMs)) &&
          BigInt(m.event_ns) <= BigInt(ns(t)),
      ),
    );
    const services = [...new Set(points.map((p) => p.service))];
    for (const row of summarize(
      services,
      points,
      ns(t - windowMs),
      ns(t),
      true,
    )) {
      const { state, events } = evaluate(states.get(row.service), row, t);
      states.set(row.service, state);
      for (const evidence of events) {
        if (t > run.injected && evidence.kind === run.kind)
          signals.push({ service: row.service, evidence });
      }
    }
  }
  const graph = [];
  if (signals.length) {
    // Diagnostic grouping uses the known chain, so it cannot count as an online detection.
    const ranked = await investigate(
      {
        project: 'demo',
        category: 'Performance',
        start_ms: Math.min(...signals.map((s) => s.evidence.start)),
        last_ms: Math.max(...signals.map((s) => s.evidence.end)),
      },
      signals,
      [],
    );
    if (ranked.unavailable) throw Error(ranked.unavailable);
    for (const c of ranked.candidates) graph.push(c.service.split('-')[0]);
  }
  const severity = new Map(
    signals.map((s) => [s.service.split('-')[0], s.evidence.score]),
  );
  results.push({
    suffix: run.suffix,
    points: metrics.length,
    threshold: [...severity.keys()].sort(
      (a, b) => severity.get(b) - severity.get(a) || a.localeCompare(b),
    ),
    graph,
  });
}
console.log(JSON.stringify(results));
