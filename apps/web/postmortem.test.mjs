import assert from 'node:assert/strict';
import { test } from 'node:test';
import { postmortem } from './lib/postmortem.mjs';

const lead = {
  service: 'orders',
  score: 0.9,
  connection: { caller: 'gateway', traces: 4 },
  span: { service: 'gateway', trace_id: 'trace1', span_id: 'span1' },
};
const data = {
  incident: {
    id: '17',
    project: 'demo',
    category: 'Performance',
    severity: 'Critical',
    services: ['gateway'],
    status: 'Resolved',
    start_ms: '0',
    last_ms: '30000',
  },
  rows: [
    {
      service: 'gateway',
      evidence: { kind: 'errors', value: 0.25, end: 30000 },
    },
  ],
  history: [
    {
      at_ms: '45000',
      action: 'Resolve',
      email: 'private@example.com',
      details: { status: 'Resolved' },
    },
    { at_ms: '30000', action: 'Detected', details: {} },
  ],
  analysis: { candidates: [lead] },
};
const report = {
  source: 'local',
  end: 30000,
  reportId: '8',
  explanation: 'Check the connection.',
  citations: ['T1'],
  evidence: [
    {
      id: 'T1',
      service: 'orders',
      fact: 'Connection failed',
      trace: 'trace1',
      span: 'span1',
    },
    { id: 'L1', service: 'orders', fact: 'Uncited log' },
  ],
};

test('all eight sections use UTC, chronological events and scoped evidence', () => {
  const md = postmortem(data, report, {
    action: 'Confirm report',
    details: { note: 'private note' },
  });
  assert.deepEqual(md.match(/^## .+$/gm), [
    '## Summary',
    '## Impact',
    '## Timeline',
    '## Probable root cause',
    '## Supporting evidence',
    '## Resolution',
    '## Preventive actions',
    '## Uncertainties',
  ]);
  assert.ok(md.indexOf('Detected') < md.indexOf('Resolve →'));
  assert.equal(data.history[0].action, 'Resolve');
  assert.match(md, /Marked resolved at 1970-01-01 00:00:45 UTC/);
  assert.match(md, /25% errors/);
  assert.match(md, /span span1 on gateway/);
  assert.match(md, /DNS, network and service/);
  assert.match(md, /explanation confirmed/);
  assert.match(md, /T1 · orders · Connection failed/);
  assert.doesNotMatch(md, /private|Uncited/);
});

test('omit rejected, obsolete and ambiguous explanations, including old reviews after truncation', () => {
  for (const md of [
    postmortem(data, report, { action: 'Reject report' }),
    postmortem(data, { ...report, end: 10000 }),
    postmortem(data, { ...report, evidence: [{ service: 'another' }] }),
    postmortem({ ...data, history: Array(100).fill(data.history[0]) }, report),
    postmortem(
      {
        ...data,
        analysis: { candidates: [lead, { service: 'cache', score: 0.9 }] },
      },
      report,
    ),
  ])
    assert.doesNotMatch(md, /Check the connection|T1 · orders/);
});

test('allow incomplete investigations without inventing resolution or user impact', () => {
  const md = postmortem(
    {
      ...data,
      incident: { ...data.incident, status: 'Investigating' },
      truncated: true,
      analysis: { candidates: [], unavailable: 'Telemetry expired.' },
    },
    { source: 'pending' },
  );
  assert.match(md, /Insufficient evidence/);
  assert.match(md, /Telemetry expired/);
  assert.match(md, /latest 100/);
  assert.match(md, /report is pending/);
  assert.match(md, /Resolution is pending/);
  assert.doesNotMatch(md, /Marked resolved/);
});

test('embedded service names and generated prose cannot create headings, images or HTML', () => {
  const unsafe =
    'checkout\n## Fake\n![pixel](https://example.test) <img src=x>';
  const md = postmortem(
    { ...data, incident: { ...data.incident, services: [unsafe] } },
    { ...report, source: 'fallback', explanation: unsafe },
  );
  assert.match(md, /Deterministic fallback report #8 · unreviewed/);
  assert.doesNotMatch(md, /^## Fake|!\[pixel\]|<img src/m);
  assert.match(md, /&lt;img src=x&gt;/);
  assert.match(postmortem(data, null), /Investigate orders first/);
});
