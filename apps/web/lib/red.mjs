// An OTLP series is scoped to one resource, instrument, and attribute set.
function attributes(items = []) {
  return items
    .map(({ key, value }) => [key, value])
    .sort(([a], [b]) => a.localeCompare(b));
}

function measure({ service, resource, scope, record }) {
  const histogram = record.histogram;
  const instrument = histogram ?? record.sum;
  const point = instrument?.dataPoints?.[0];
  if (
    !point?.timeUnixNano ||
    point.flags & 1 ||
    ![1, 2].includes(instrument.aggregationTemporality)
  )
    return;
  const labels = attributes(point.attributes);
  const status = labels.find(
    ([key]) =>
      key === 'http.response.status_code' || key === 'http.status_code',
  )?.[1];
  const code = Number(status?.intValue ?? status?.stringValue);
  const scale = { s: 1000, ms: 1, us: 0.001, ns: 0.000001 }[record.unit];
  let bounds, values;
  if (histogram) {
    if (
      !['http.server.duration', 'http.server.request.duration'].includes(
        record.name,
      ) ||
      !Number.isFinite(scale) ||
      !Array.isArray(point.bucketCounts) ||
      !Array.isArray(point.explicitBounds)
    )
      return;
    bounds = point.explicitBounds.map((x) => x * scale);
    values = point.bucketCounts.map(Number);
    if (
      values.length !== bounds.length + 1 ||
      bounds.some(
        (n, i) => !Number.isFinite(n) || n < 0 || (i > 0 && n <= bounds[i - 1]),
      ) ||
      values.reduce((a, b) => a + b, 0) !== Number(point.count)
    )
      return;
  } else {
    if (record.name !== 'http.server.requests' || !instrument.isMonotonic)
      return;
    values = [Number(point.asInt ?? point.asDouble)];
  }
  if (!values.every((n) => Number.isFinite(n) && n >= 0)) return;
  const key = JSON.stringify([
    service,
    attributes(resource?.attributes),
    scope,
    record.name,
    labels,
    bounds,
    instrument.aggregationTemporality,
  ]);
  return {
    service,
    key,
    bounds,
    values,
    code,
    delta: instrument.aggregationTemporality === 1,
    start: BigInt(point.startTimeUnixNano || 0),
    time: BigInt(point.timeUnixNano),
  };
}

// Coarsen to common boundaries before pooling histograms with different layouts.
function percentiles(histograms) {
  if (!histograms.length) return [null, null, null];
  let bounds = histograms[0].bounds;
  for (const h of histograms)
    bounds = bounds.filter((n) => h.bounds.includes(n));
  const buckets = Array(bounds.length + 1).fill(0);
  for (const h of histograms) {
    let j = 0;
    for (const [i, count] of h.values.entries()) {
      buckets[j] += count;
      if (j < bounds.length && h.bounds[i] === bounds[j]) j++;
    }
  }
  const total = buckets.reduce((a, b) => a + b, 0);
  return [0.5, 0.95, 0.99].map((q) => {
    if (!total || !bounds.length) return null;
    let rank = Math.ceil(q * total);
    const index = buckets.findIndex((count) => (rank -= count) <= 0);
    return { low: bounds[index - 1] ?? 0, high: bounds[index] ?? null };
  });
}

function health(row, end) {
  if (row.requests < 3 || end - row.lastCounter > 60000 || row.errors === null)
    return 'Unknown';
  const fraction = row.errors / row.requests;
  const p95 =
    row.samples >= 3 && end - row.lastHistogram <= 60000
      ? row.latency[1]
      : null;
  if (fraction >= 0.2 || p95?.low >= 1000) return 'Critical';
  if (fraction >= 0.05 || p95?.low >= 500) return 'Degraded';
  if (!p95 || p95.high === null || p95.high > 500) return 'Unknown';
  return 'Healthy';
}

export function summarize(services, points, startNs, endNs, windowed = false) {
  const start = BigInt(startNs),
    end = BigInt(endNs);
  const seconds = Number(end - start) / 1e9;
  const series = new Map();
  const coverage = new Map();
  const states = new Map(
    services.map((service) => [
      service,
      {
        service,
        requests: null,
        errors: 0,
        lastCounter: 0,
        lastHistogram: 0,
        histograms: [],
        samples: 0,
        codes: {},
        activity: Array(24).fill(0),
      },
    ]),
  );
  // The query orders samples by event time and includes a lookback for the first delta.
  for (const input of points) {
    const m = measure(input);
    if (!m || m.time > end || m.start > m.time) continue;
    const state = states.get(m.service);
    if (!state) continue;
    const prev = series.get(m.key);
    if (prev && m.time <= prev.time) continue;
    series.set(m.key, m);
    if (windowed && !m.bounds && !coverage.has(m.key))
      coverage.set(m.key, { state, first: null, last: null, broken: false });
    // Consecutive detector windows own (start, end]. The boundary sample is a baseline.
    if (m.time < start || (windowed && m.time === start)) continue;
    let values = m.values;
    let since = m.start;
    if (!m.delta && prev && m.start === prev.start) {
      const diff = values.map((v, i) => v - prev.values[i]);
      if (diff.every((n) => n >= 0)) {
        values = diff;
        since = prev.time;
      } else since = null;
    } else if (
      (!m.delta || m.start) &&
      m.start < start &&
      !(windowed && m.delta)
    ) {
      // A cumulative series predating the window needs a baseline.
      continue;
    }
    const ms = Number(m.time / 1000000n);
    if (m.bounds) {
      state.lastHistogram = Math.max(state.lastHistogram, ms);
      const count = values.reduce((a, b) => a + b, 0);
      if (count) {
        state.histograms.push({ bounds: m.bounds, values });
        state.samples += count;
      }
      continue;
    }
    const [count] = values;
    if (windowed) {
      const c = coverage.get(m.key);
      if (
        !since ||
        (c.last !== null && since !== c.last) ||
        m.time - since > ((end - start) * 11n) / 10n
      )
        c.broken = true;
      c.first ??= since;
      c.last = m.time;
    }
    state.lastCounter = Math.max(state.lastCounter, ms);
    state.requests = (state.requests ?? 0) + count;
    if (count && !(m.code >= 100 && m.code < 600)) state.errors = null;
    if (count && m.code >= 500 && m.code < 600) {
      if (state.errors !== null) state.errors += count;
      state.codes[m.code] = (state.codes[m.code] ?? 0) + count;
    }
    const bin = Math.min(23, Number(((m.time - start) * 24n) / (end - start)));
    state.activity[bin] += count;
  }
  for (const c of coverage.values()) {
    if (
      c.broken ||
      c.first === null ||
      c.first > start ||
      (c.last - c.first) * 10n < (end - start) * 8n
    )
      c.state.incomplete = true;
  }
  return [...states.values()].map((state) => {
    const latency = percentiles(state.histograms);
    const status = health({ ...state, latency }, Number(end / 1000000n));
    const { service, requests, errors, activity, codes } = state;
    return {
      service,
      ...(windowed && {
        covered: requests !== null && !state.incomplete,
        samples: state.samples,
      }),
      requests,
      errors: requests === null ? null : errors,
      activity,
      codes,
      latency,
      status,
      rate: requests === null ? null : requests / seconds,
    };
  });
}
