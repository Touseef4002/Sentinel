export const windowMs = 10_000;
export const graceMs = 5_000;
const persistence = 3;
const cooldown = 60_000;

function baseline(values) {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const deviation = Math.sqrt(
    values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length,
  );
  const ewma = values.reduce((last, v) => 0.8 * last + 0.2 * v);
  return { mean, deviation, ewma };
}

// Use the low end of a latency bucket to prove a spike, and the high end to learn normal latency.
function assess(metric, value, prior, ready) {
  const z = prior ? (value - prior.mean) / (prior.deviation + 1e-6) : null;
  const expected = prior?.ewma;
  const spike = ready && z > 3;
  let kind = null,
    score = 0;
  if (metric === 'errors') {
    if (value >= 0.05 || (spike && value - expected >= 0.02)) {
      kind = 'errors';
      score = value / 0.2;
    }
  } else if (metric === 'latency') {
    if (
      value >= 500 ||
      (spike && value >= Math.max(expected * 2, expected + 50))
    ) {
      kind = 'latency';
      score = value / 1000;
    }
  } else if (ready && expected >= 5 && prior.mean >= 5) {
    if (value === 0 || (value <= expected * 0.5 && z < -3)) {
      kind = 'drop';
      score = 1 - value / expected;
    } else if (value >= expected * 2 && spike) {
      kind = 'surge';
      score = (value / expected - 1) / 2;
    }
  }
  return { kind, score: Math.min(1, score), z };
}

// State belongs to one (project, service). The worker commits it with new events.
export function evaluate(previous, row, end) {
  if (previous && previous.end >= end) return { state: previous, events: [] };
  const state = { end, status: row.status, metrics: {} };
  const events = [];
  const busy = row.requests >= 3;
  const p95 = busy && row.samples >= 3 ? row.latency[1] : null;
  const observations = {
    errors: busy && row.errors !== null ? row.errors / row.requests : null,
    latency: p95?.low ?? null,
    traffic: row.covered ? row.requests : null,
  };
  for (const [metric, value] of Object.entries(observations)) {
    const old = previous?.metrics[metric];
    const recent = old && end - old.observed <= cooldown;
    const next = (state.metrics[metric] = {
      values: recent ? old.values : [],
      observed: old?.observed ?? 0,
      emitted: old?.emitted ?? 0,
      kind: null,
      streak: 0,
      active: false,
    });
    if (value === null) continue;
    next.observed = end;
    const prior = baseline(next.values);
    const { kind, score, z } = assess(
      metric,
      value,
      prior,
      next.values.length >= 5,
    );
    if (!kind) {
      const normal = metric === 'latency' ? p95.high : value;
      if (normal !== null && (metric !== 'latency' || normal <= 500))
        next.values = [...next.values.slice(-29), normal];
      continue;
    }
    if (kind !== 'surge' && state.status !== 'Critical')
      state.status = 'Degraded';
    const continuing = previous?.end === end - windowMs && old?.kind === kind;
    next.kind = kind;
    next.streak = continuing ? old.streak + 1 : 1;
    next.active = continuing && old.active;
    if (
      next.streak >= persistence &&
      !next.active &&
      (!next.emitted || end - next.emitted >= cooldown)
    ) {
      next.active = true;
      next.emitted = end;
      events.push({
        kind,
        score,
        value,
        prior,
        z,
        start: end - next.streak * windowMs,
        end,
      });
    }
  }
  return { state, events };
}
