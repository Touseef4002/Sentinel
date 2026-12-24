import { read } from './clickhouse.mjs';
import { rankServices } from './ranking.mjs';

const windowFilter = `project={project:String} AND event_ns BETWEEN {start:UInt64} AND {end:UInt64}`;
const onTrace = "has(JSONExtract({traces:String},'Array(String)'),trace_id)";

async function evidence(params) {
  const traces = await read(
    `SELECT trace_id FROM telemetry WHERE ${windowFilter}
    AND signal='traces' AND has(JSONExtract({services:String},'Array(String)'),service)
    GROUP BY trace_id ORDER BY has(JSONExtract({seeds:String},'Array(String)'),trace_id) DESC,
      max(JSONExtractInt(payload,'record','status','code')) DESC,min(event_ns),trace_id LIMIT 25`,
    params,
  );
  if (!traces.length) return { spans: [], logs: [], limited: false };
  const scope = {
    ...params,
    traces: JSON.stringify(traces.slice(0, 24).map((t) => t.trace_id)),
  };
  const [spans, logs] = await Promise.all([
    read(
      `SELECT service,trace_id,span_id,event_ns,
      JSONExtractString(payload,'record','parentSpanId') AS parent,
      JSONExtractString(payload,'record','endTimeUnixNano') AS end_ns,
      toUInt16OrZero(JSONExtractString(arrayFirst(a -> JSONExtractString(a,'key') IN
        ('http.response.status_code','http.status_code'),JSONExtractArrayRaw(payload,'record','attributes')),
        'value','intValue')) AS http_status,
      JSONExtractInt(payload,'record','kind') AS kind,
      JSONExtractInt(payload,'record','status','code') AS status_code
      FROM telemetry WHERE ${windowFilter} AND signal='traces' AND ${onTrace}
      ORDER BY event_ns,trace_id,span_id LIMIT 801`,
      scope,
    ),
    read(
      `SELECT service,id,trace_id,span_id,event_ns,
      JSONExtractInt(payload,'record','severityNumber') AS severity
      FROM telemetry WHERE ${windowFilter} AND signal='logs' AND ${onTrace} AND severity>=17
      ORDER BY event_ns,id LIMIT 201`,
      scope,
    ),
  ]);
  return {
    spans: spans.slice(0, 800),
    logs: logs.slice(0, 200),
    limited: traces.length > 24 || spans.length > 800 || logs.length > 200,
  };
}

export async function investigate(incident, rows, history) {
  const end = Number(incident.last_ms);
  const start = Math.max(Number(incident.start_ms), end - 900000);
  const signals = rows.filter(
    (r) => r.evidence.end >= start && r.evidence.end <= end,
  );
  const seeds = history.flatMap(
    (e) => e.details.edges?.map((edge) => edge.trace) ?? [],
  );
  let sample = { spans: [], logs: [], limited: false };
  let unavailable = null;
  const expiresBefore = Date.now() - 7 * 86400000;
  if (end < expiresBefore)
    unavailable = 'Raw telemetry is outside the seven-day retention window.';
  else if (signals.length && incident.category !== 'Traffic drop') {
    try {
      sample = await evidence({
        project: incident.project,
        start: String(BigInt(start) * 1000000n),
        end: String(BigInt(end) * 1000000n + 999999n),
        services: JSON.stringify([...new Set(signals.map((s) => s.service))]),
        seeds: JSON.stringify([...new Set(seeds)].slice(0, 24)),
      });
    } catch {
      unavailable = 'Raw telemetry is temporarily unavailable.';
    }
  }
  const ranked = rankServices(signals, sample.spans, sample.logs);
  return {
    start,
    end,
    expiresBefore,
    unavailable,
    limited:
      sample.limited ||
      start > incident.start_ms ||
      ranked.length > 20 ||
      (start < expiresBefore && end >= expiresBefore),
    count: ranked.length,
    candidates: ranked.slice(0, 20),
  };
}
