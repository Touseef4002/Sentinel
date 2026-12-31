import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankServices } from './lib/ranking.mjs';
import { investigate } from './lib/evidence.mjs';
import { summarize } from './lib/red.mjs';

const signal = (service, start = 0, score = 1, kind = 'errors') => ({
  service,
  evidence: { start, end: start + 30000, score, kind },
});
const span = (service, span_id, parent = '', trace_id = 'one') => ({
  service,
  span_id,
  parent,
  trace_id,
  status_code: 2,
});

test('week 3 development replay compares a threshold-only tie to trace ancestry without using fault labels', () => {
  const { runs } = JSON.parse(
    readFileSync(new URL('../../evaluations/week3.json', import.meta.url)),
  );
  for (const run of runs) {
    const names = [...new Set(run.spans.map((s) => s.service))];
    const rows = summarize(names, run.metric_points, run.start_ns, run.end_ns);
    // The original capture is too short for persistence. Replay one labeled window for localization only.
    const signals = rows
      .filter((r) => r.requests >= 3 && r.errors / r.requests >= 0.05)
      .map((r) => ({
        service: r.service,
        evidence: {
          kind: 'errors',
          start: Number(BigInt(run.start_ns) / 1000000n),
          score: Math.min(1, r.errors / r.requests / 0.2),
        },
      }));
    const ranked = rankServices(signals, run.spans, []);
    if (run.label === 'control') {
      assert.deepEqual(ranked, []);
      continue;
    }
    assert.equal(signals.length, 3);
    assert.equal(new Set(signals.map((s) => s.evidence.score)).size, 1);
    assert.deepEqual(
      ranked.map((c) => c.service),
      [run.origin, 'orders', 'gateway'],
    );
    assert.deepEqual(ranked[0].callers, ['gateway', 'orders']);
    assert.ok(Math.abs(ranked[0].score - 0.925) < 1e-12);
    assert.equal(ranked[0].support, 0.5);
  }
});

test('scope parent links to one trace and exclude unrelated siblings, orphans and healthy descendants', () => {
  const spans = [
    span('caller', 'a', 'root'),
    span('root', 'root'),
    span('sibling', 'b', 'root'),
    span('unrelated', 'c', 'a', 'two'),
    span('downstream', 'd', 'a'),
    span('orphan', 'o', 'missing'),
    { ...span('normal', 'ok', 'a'), status_code: 0 },
  ];
  const result = rankServices([signal('caller')], spans, []);
  assert.deepEqual(
    result.map((c) => c.service),
    ['caller', 'downstream'],
  );
  assert.equal(result[1].impact, 1);
  assert.equal(result[1].timing, 0);
  assert.equal(result[1].metric, null);
  assert.equal(result[1].score, 0.325);
});

test('cyclic and duplicate paths credit each other affected caller once and require exact log correlation', () => {
  const spans = [span('a', '1', '2'), span('b', '2', '1'), span('b', '3', '1')];
  const logs = [
    { ...spans[1], severity: 17 },
    { ...spans[0], severity: 13 },
    { ...spans[0], service: 'wrong', severity: 17 },
  ];
  const ranked = rankServices([signal('a'), signal('b')], spans, logs);
  assert.deepEqual(
    ranked.map((c) => c.callers),
    [['a'], ['b']],
  );
  assert.equal(ranked[0].service, 'b');
  assert.equal(ranked[0].score, 1);
  assert.equal(ranked[1].log, null);
});

test('onsets tolerate sub-window skew, sort ties consistently and keep the peak score separate', () => {
  const rows = [
    signal('b', 9900),
    signal('a', 0),
    signal('c', 60000),
    signal('d', 10000, 0.2),
    signal('d', 30000, 0.5),
  ];
  const result = rankServices(rows, [], []);
  assert.deepEqual(result, rankServices([...rows].reverse(), [], []));
  assert.equal(result[0].service, 'a');
  assert.equal(result[0].score, result[1].score);
  assert.equal(result.find((c) => c.service === 'c').timing, 0);
  const d = result.find((c) => c.service === 'd');
  assert.equal(d.severity, 0.5);
  assert.equal(d.timing, 1 - 1 / 6);
  assert.equal(d.support, 0);
});

test('slow spans support latency hypotheses only, without creating a fault on a healthy control', () => {
  const spans = [
    span('a', '1'),
    {
      ...span('b', '2', '1'),
      event_ns: '100',
      end_ns: '50000101',
      status_code: 0,
    },
  ];
  assert.equal(
    rankServices([signal('a', 0, 1, 'latency')], spans, []).length,
    2,
  );
  assert.equal(rankServices([signal('a')], spans, []).length, 1);
  assert.deepEqual(rankServices([], spans, []), []);
});

test('repeated connection failures to a verified peer retain the caller as evidence', () => {
  const spans = ['one', 'two'].flatMap((trace) => [
    { ...span('api', 'server', '', trace), kind: 2 },
    { ...span('api', 'client', 'server', trace), kind: 3, peer: 'inventory' },
  ]);
  const rows = [signal('api', 100, 0.8)];
  const [peer, caller] = rankServices(rows, spans, []);
  assert.equal(peer.service, 'inventory');
  assert.equal(peer.metric, null);
  assert.equal(peer.span.service, 'api');
  assert.equal(peer.connection.traces, 2);
  assert.equal(peer.severity, caller.severity);
  assert.equal(peer.onset, caller.onset);
  assert.deepEqual(peer.callers, ['api']);
  for (const incomplete of [
    spans.slice(0, 2),
    spans.slice(0, 3),
    [...spans.slice(0, 3), { ...spans[3], peer: 'other' }],
    [...spans.slice(0, 3), { ...spans[3], parent: 'unrelated' }],
    [...spans, { ...span('inventory', 'remote', 'client'), status_code: 0 }],
  ])
    assert.deepEqual(
      rankServices(rows, incomplete, []).map((c) => c.service),
      ['api'],
    );
  assert.equal(
    rankServices([signal('api', 0, 1, 'latency')], spans, []).length,
    1,
  );
});

test('expired evidence and traffic drops retain metric-only results, with a bounded analysis window', async () => {
  const old = await investigate(
    { start_ms: 0, last_ms: 30000 },
    [signal('a')],
    [],
  );
  assert.match(old.unavailable, /retention/);
  assert.equal(old.candidates[0].score, 0.6);
  const end = Date.now();
  const drop = await investigate(
    { category: 'Traffic drop', start_ms: 0, last_ms: end },
    [signal('a', end - 30000, 1, 'drop'), signal('stale', 0, 1, 'drop')],
    [],
  );
  assert.equal(drop.limited, true);
  assert.equal(drop.count, 1);
  assert.equal(drop.candidates[0].span, null);
});
