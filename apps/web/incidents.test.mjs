import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relatedGroups, matchIncident, impact } from './lib/incidents.mjs';

const fault = (service, kind = 'errors', score = 0.3) => ({
  service,
  kind,
  evidence: { start: 70000, score },
});
const links = [
  { source: 'gateway', target: 'orders', affected: 1 },
  { source: 'orders', target: 'payments', affected: 1 },
  { source: 'gateway', target: 'search', affected: 0 },
];
test('a connected fault groups transitive callers and separates unrelated simultaneous anomalies', () => {
  const groups = relatedGroups(
    [
      fault('payments'),
      fault('gateway'),
      fault('orders', 'latency'),
      fault('search'),
      fault('other', 'surge'),
    ],
    links,
  );
  assert.deepEqual(
    groups.map((g) => g.services),
    [['gateway', 'orders', 'payments'], ['search']],
  );
  assert.equal(impact(null, groups[0], 100000).severity, 'Critical');
  assert.equal(impact(null, groups[1], 100000).severity, 'Warning');
  assert.equal(impact(null, groups[1], 130000).severity, 'Critical');
  assert.deepEqual(relatedGroups([fault('other', 'surge')], links), []);
});
test('drops use recent topology and stay separate from service errors', () => {
  const groups = relatedGroups(
    [fault('gateway'), fault('gateway', 'drop'), fault('search', 'drop')],
    links,
  );
  assert.deepEqual(
    groups.map((g) => g.services),
    [['gateway'], ['gateway', 'search']],
  );
  assert.equal(
    matchIncident(
      groups[1],
      [{ category: 'Performance', services: ['gateway'], last_ms: 95000 }],
      100000,
    ),
    undefined,
  );
});
test('staggered failures need a recent affected edge or a shared service', () => {
  const [group] = relatedGroups([fault('orders')], links);
  const incident = {
    category: 'Performance',
    services: ['gateway'],
    last_ms: 100000,
  };
  assert.equal(matchIncident(group, [incident], 120000), incident);
  assert.equal(matchIncident(group, [incident], 161000), undefined);
  incident.services = ['orders'];
  assert.equal(matchIncident(group, [incident], 161000), incident);
  assert.equal(matchIncident(group, [incident], 401000), undefined);
});
test('a critical recurrence reopens after resolution and honors alert cooldown', () => {
  const [group] = relatedGroups([fault('payments', 'errors', 1)], links);
  const initial = impact(null, group, 100000);
  assert.equal(initial.alert, true);
  const previous = {
    ...initial,
    start_ms: initial.start,
    alert_ms: 100000,
    updated_ms: 115000,
  };
  assert.equal(impact(previous, group, 180000).alert, false);
  previous.status = 'Closed';
  assert.equal(impact(previous, group, 110000).status, 'Closed');
  assert.equal(impact(previous, group, 120000).alert, false);
  const later = impact(previous, group, 180000);
  assert.equal(later.status, 'Detected');
  assert.equal(later.alert, true);
});
