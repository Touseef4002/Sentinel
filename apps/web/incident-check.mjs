// Executed by smoke.mjs in the web container. The caller removes its isolated project.
import assert from 'node:assert/strict';
import { db } from './db.mjs';
import { correlate, escalate } from './lib/correlation.mjs';

const project = process.argv[2];
assert.match(project, /^check-[0-9a-f-]{36}$/);
const start = Date.now() - 100000;
async function signal(service, kind, end, score) {
  const evidence = { start: end - 30000, end, value: score / 5, score, kind };
  await db`INSERT INTO anomalies(project,service,kind,end_ms,evidence)
    VALUES(${project},${service},${kind},${end},${db.json(evidence)}) ON CONFLICT DO NOTHING`;
}
try {
  for (let pass = 0; pass < 2; pass++) {
    await signal('search', 'errors', start, 0.3);
    await signal('catalog', 'errors', start, 0.3);
    await signal('checkout', 'surge', start, 1);
    await correlate(project, start, []);
    await signal('search', 'errors', start + 70000, 1);
    await correlate(project, start + 70000, []);
  }
  const incidents =
    await db`SELECT severity,version FROM incidents WHERE project=${project} ORDER BY severity`;
  assert.deepEqual(
    [...incidents],
    [
      { severity: 'Critical', version: 1 },
      { severity: 'Warning', version: 0 },
    ],
  );
  const [counts] =
    await db`SELECT count(*)::int AS entries,count(*) FILTER(WHERE alert)::int AS alerts
    FROM incident_events WHERE project=${project}`;
  assert.equal(counts.entries, 3);
  assert.equal(counts.alerts, 1);
  const state = {
    metrics: {
      errors: { emitted: start, kind: 'errors', active: true, streak: 6 },
    },
  };
  await db`INSERT INTO detector_state(project,service,end_ms,state)
    VALUES (${project},'catalog',${start + 30000},${db.json(state)})`;
  await escalate(start + 30000);
  await escalate(start + 30000);
  const alerts =
    await db`SELECT action FROM incident_events WHERE project=${project} AND alert`;
  assert.equal(alerts.length, 2);
  assert.equal(
    alerts.filter((e) => e.action === 'Sustained for one minute').length,
    1,
  );
} finally {
  await db.end();
}
