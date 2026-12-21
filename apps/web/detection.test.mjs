import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, windowMs } from './lib/detection.mjs';

const normal = {
  requests: 10,
  errors: 0,
  samples: 10,
  latency: [null, { low: 5, high: 10 }],
  covered: true,
  status: 'Healthy',
};
const failed = { ...normal, errors: 10, status: 'Critical' };
const idle = { ...normal, requests: 0, samples: 0, status: 'Unknown' };
const missing = { ...idle, requests: null, covered: false };
function run(rows) {
  const states = [],
    events = [];
  for (const row of rows) {
    const result = evaluate(states.at(-1), row, (states.length + 1) * windowMs);
    states.push(result.state);
    events.push(...result.events);
  }
  return { states, events };
}
const repeat = (row, count) => Array(count).fill(row);
const warm = repeat(normal, 6);

test('prior statistics exclude the fault and a sustained episode emits once even across restart', () => {
  const { states, events } = run([...warm, ...repeat(failed, 15)]);
  assert.equal(events.length, 1);
  const [e] = events;
  assert.equal(e.kind, 'errors');
  assert.equal(e.start, 60000);
  assert.equal(e.end, 90000);
  assert.deepEqual(e.prior, { mean: 0, deviation: 0, ewma: 0 });
  assert.ok(Number.isFinite(e.z) && e.z > 3);
  assert.equal(e.score, 1);
  const restored = JSON.parse(JSON.stringify(states.at(-1)));
  assert.deepEqual(evaluate(restored, failed, restored.end), {
    state: restored,
    events: [],
  });
  assert.deepEqual(
    evaluate(restored, failed, restored.end + windowMs).events,
    [],
  );
});

test('cold start permits absolute spikes, gaps reset persistence and cooldown limits recurrences', () => {
  assert.equal(run([failed, failed, missing, failed, failed]).events.length, 0);
  const { events } = run([
    ...repeat(failed, 3),
    normal,
    ...repeat(failed, 3),
    normal,
    ...repeat(failed, 3),
  ]);
  assert.deepEqual(
    events.map((e) => e.end),
    [30000, 110000],
  );
  assert.equal(events[0].prior, null);
  const slow = { ...normal, latency: [null, { low: 500, high: 1000 }] };
  assert.equal(run(repeat(slow, 3)).events[0].kind, 'latency');
  assert.equal(
    run(repeat({ ...slow, requests: 2, errors: 2 }, 5)).events.length,
    0,
  );
});

test('relative latency and error shifts use prior EWMA and rolling deviation below static thresholds', () => {
  const shift = { ...normal, latency: [null, { low: 100, high: 250 }] };
  assert.equal(run(repeat(shift, 3)).events.length, 0);
  const { events } = run([...warm, ...repeat(shift, 3)]);
  assert.equal(events[0].kind, 'latency');
  assert.equal(events[0].prior.ewma, 10);
  const highVolume = { ...normal, requests: 100 };
  const errors = run([
    ...repeat(highVolume, 5),
    ...repeat({ ...highVolume, errors: 3 }, 3),
  ]);
  assert.deepEqual(
    errors.events.map((e) => e.kind),
    ['errors'],
  );
  const history = run([
    ...repeat(normal, 31),
    { ...normal, requests: 12 },
  ]).states.at(-1);
  assert.equal(history.metrics.traffic.values.length, 30);
  const drop = run([...warm, { ...normal, requests: 12 }, ...repeat(idle, 3)])
    .events[0];
  assert.equal(drop.prior.ewma, 10.4);
  assert.ok(drop.prior.deviation > 0);
});

test('zero after a busy baseline degrades health, missing or sparse counters cannot imply a drop', () => {
  const { states, events } = run([...warm, ...repeat(idle, 7)]);
  assert.equal(states[6].status, 'Degraded');
  assert.deepEqual(
    events.map((e) => e.kind),
    ['drop'],
  );
  for (const row of [missing, { ...idle, covered: false }]) {
    const result = run([...warm, ...repeat(row, 7), ...repeat(idle, 4)]);
    assert.equal(result.states[6].status, 'Unknown');
    assert.deepEqual(result.events, []);
  }
  assert.deepEqual(
    run([...repeat({ ...normal, requests: 2 }, 6), ...repeat(idle, 4)]).events,
    [],
  );
  const variable = [5, 11, 6, 10, 5].map((requests) => ({
    ...normal,
    requests,
  }));
  assert.equal(run([...variable, ...repeat(idle, 3)]).events[0].kind, 'drop');
});

test('healthy surges produce a traffic event and leave health healthy', () => {
  const { events, states } = run([
    ...warm,
    ...repeat({ ...normal, requests: 30 }, 6),
  ]);
  assert.deepEqual(
    events.map((e) => e.kind),
    ['surge'],
  );
  assert.ok(states.every((s) => s.status === 'Healthy'));
});
