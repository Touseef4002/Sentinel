import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarize } from './lib/red.mjs';
import { layout } from './lib/graph.mjs';
import { evaluate } from './lib/detection.mjs';

const ns = (seconds) => String(seconds * 1e9);
function sample(
  value,
  {
    time = 110,
    start = 100,
    code = 200,
    delta = false,
    bounds = [5, 500, 1000],
  } = {},
) {
  const base = {
    timeUnixNano: ns(time),
    startTimeUnixNano: ns(start),
    attributes: [
      { key: 'http.response.status_code', value: { intValue: String(code) } },
    ],
  };
  const aggregationTemporality = delta ? 1 : 2;
  return {
    service: 'orders',
    record: Array.isArray(value)
      ? {
          name: 'http.server.request.duration',
          unit: 'ms',
          histogram: {
            aggregationTemporality,
            dataPoints: [
              {
                ...base,
                explicitBounds: bounds,
                bucketCounts: value,
                count: value.reduce((a, b) => a + b, 0),
              },
            ],
          },
        }
      : {
          name: 'http.server.requests',
          sum: {
            isMonotonic: true,
            aggregationTemporality,
            dataPoints: [{ ...base, asInt: String(value) }],
          },
        },
  };
}
const summary = (points, end = 120) =>
  summarize(['orders'], points, ns(100), ns(end))[0];

test('detector counts each boundary once and needs spanning, reset-free counter observations for traffic', () => {
  const window = (points) =>
    summarize(['orders'], points, ns(100), ns(110), true)[0];
  const counter = (time, n) => sample(n, { start: 1, time });
  const base = counter(100, 10);
  const zero = window([
    counter(95, 8),
    base,
    counter(105, 10),
    counter(110, 10),
  ]);
  assert.equal(zero.requests, 0);
  assert.ok(zero.covered);
  assert.equal(window([base]).requests, null);
  assert.equal(window([base, counter(105, 10)]).covered, false);
  assert.equal(window([base, counter(110, 1)]).covered, false);
  assert.equal(
    window([base, sample(0, { time: 110, start: 102 })]).covered,
    false,
  );
  assert.equal(window([sample(0, { delta: true, time: 110 })]).covered, true);
  assert.equal(window([base, counter(110, 17)]).requests, 7);
});

test('cumulative series use a baseline, handle resets and ignore duplicates and future points', () => {
  const row = summary([
    sample(100, { time: 98, start: 1 }),
    sample(104, { time: 101, start: 1 }),
    sample(104, { time: 101, start: 1 }),
    sample(2, { time: 102, start: 1 }),
    sample(10, { time: 115, start: 114 }),
    sample(99, { time: 121, start: 114 }),
  ]);
  assert.equal(row.requests, 16);
  assert.equal(row.rate, 0.8);
  assert.equal(
    row.activity.reduce((a, b) => a + b),
    16,
  );
  assert.equal(summary([sample(100, { start: 1 })]).requests, null);
});

test('pool delta distributions on common boundaries before finding ranks', () => {
  const row = summary([
    sample(96, { delta: true }),
    sample([96, 0, 0, 0], { delta: true }),
    sample(4, { delta: true, time: 118, start: 110 }),
    sample([0, 0, 0, 0, 4], {
      delta: true,
      time: 118,
      start: 110,
      bounds: [5, 10, 500, 1000],
    }),
  ]);
  assert.equal(row.requests, 100);
  assert.deepEqual(row.latency, [
    { low: 0, high: 5 },
    { low: 0, high: 5 },
    { low: 1000, high: null },
  ]);
  assert.equal(row.status, 'Healthy');
});

test('cumulative histograms subtract prior counts and restart with the instrument', () => {
  const row = summary([
    sample([100, 0, 0, 0], { time: 99, start: 1 }),
    sample(4),
    sample([100, 0, 3, 0], { start: 1 }),
    sample([1, 0, 0, 0], { time: 117, start: 115 }),
  ]);
  assert.deepEqual(row.latency[1], { low: 500, high: 1000 });
  assert.equal(row.status, 'Degraded');
});

test('insufficient evidence never produces a healthy service', () => {
  const good = [sample(3), sample([3, 0, 0, 0])];
  assert.equal(summary(good).status, 'Healthy');
  assert.equal(summary(good, 171).status, 'Unknown');
  for (const points of [
    [],
    [sample(0)],
    [sample(2, { code: 503 })],
    [sample(3)],
    [sample(3, { code: null }), good[1]],
    [sample(3), sample([0, 0, 0, 1])],
  ]) {
    assert.equal(summary(points).status, 'Unknown');
  }
  assert.equal(
    summary([sample(19), sample(1, { code: 500 })]).status,
    'Degraded',
  );
  assert.equal(
    summary([sample(4), sample(1, { code: 500 })]).status,
    'Critical',
  );
  assert.equal(summary([sample(3), sample([0, 0, 0, 3])]).status, 'Critical');
});

test('observed cycles and isolated services have distinct positions', () => {
  const { positions } = layout(
    ['a', 'b', 'c'],
    [
      { source: 'b', target: 'c' },
      { source: 'c', target: 'b' },
    ],
  );
  assert.equal(
    new Set([...positions.values()].map((p) => JSON.stringify(p))).size,
    3,
  );
});

test('week 3 distinguishes the injected leaf failure from the two callers', () => {
  const { runs } = JSON.parse(
    readFileSync(new URL('../../evaluations/week3.json', import.meta.url)),
  );
  assert.deepEqual(
    runs.map((r) => r.label),
    ['control', 'cascade'],
  );
  for (const run of runs) {
    const fault = run.label === 'cascade';
    const names = ['gateway', 'orders', 'payments'];
    const rows = summarize(names, run.metric_points, run.start_ns, run.end_ns);
    for (const row of rows) {
      assert.equal(row.requests, 3);
      // Each original run is shorter than the three required abnormal windows.
      const result = evaluate(null, row, Number(BigInt(run.end_ns) / 1000000n));
      assert.deepEqual(result.events, []);
      assert.equal(result.state.metrics.errors.streak, fault ? 1 : 0);
      assert.equal(row.errors, fault ? 3 : 0);
      assert.deepEqual(
        row.codes,
        fault ? { [row.service === run.origin ? 503 : 502]: 3 } : {},
      );
      assert.deepEqual(row.latency[1], { low: 0, high: 5000 });
      assert.equal(row.status, fault ? 'Critical' : 'Unknown');
    }
    for (const { trace_id } of run.requests) {
      const spans = run.spans.filter((s) => s.trace_id === trace_id);
      const edges = [];
      for (const span of spans) {
        assert.equal(span.status_code === 2, fault);
        const parent = spans.find((s) => s.span_id === span.parent);
        if (parent && parent.service !== span.service)
          edges.push([parent.service, span.service]);
      }
      assert.deepEqual(edges, [
        ['gateway', 'orders'],
        ['orders', 'payments'],
      ]);
      if (fault) assert.equal(edges.at(-1)[1], run.origin);
    }
  }
});
