import { readFileSync } from 'node:fs';
import { summarize } from './red.mjs';

const duration =
  "greatest(0,(toInt128OrZero(JSONExtractString(payload,'record','endTimeUnixNano'))-toInt128(event_ns))/1e6)";
const failed = "JSONExtractInt(payload,'record','status','code')=2";
const range =
  'project={project:String} AND event_ns BETWEEN {start:UInt64} AND {end:UInt64}';
const byService = " AND ({service:String}='' OR service={service:String})";
const name = "JSONExtractString(payload,'record','name')";
const severity = "JSONExtractInt(payload,'record','severityNumber')";
export const pageSize = 30;

// Keep changes and the final observation of each cumulative series. Idle exports
// can otherwise exhaust the reader's result limit even for three demo services.
const metrics = `WITH
  JSONExtractRaw(payload,'record') AS metric,
  if(JSONHas(metric,'sum'),'sum','histogram') AS instrument,
  JSONExtractRaw(metric,instrument,'dataPoints',1) AS point,
  (JSONExtractRaw(point,'asInt'),JSONExtractRaw(point,'asDouble'),
    JSONExtractRaw(point,'bucketCounts'),JSONExtractString(point,'startTimeUnixNano'),
    JSONExtractInt(point,'flags')) AS sample
SELECT service,payload
FROM telemetry
WHERE project={project:String} AND event_ns BETWEEN {baseline:UInt64} AND {end:UInt64}
  AND signal='metrics' AND ${name} IN ('http.server.requests','http.server.duration','http.server.request.duration')
  AND ({service:String}='' OR service={service:String})
WINDOW series AS (PARTITION BY service, JSONExtractRaw(payload,'resource'), JSONExtractRaw(payload,'scope'),
  JSONExtractString(metric,'name'), JSONExtractString(metric,'unit'), JSONExtractRaw(point,'attributes'),
  JSONExtractRaw(point,'explicitBounds'), JSONExtractInt(metric,instrument,'aggregationTemporality')
  ORDER BY event_ns,id ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
QUALIFY JSONExtractInt(metric,instrument,'aggregationTemporality')=1
  OR lagInFrame(sample) OVER series != sample OR leadInFrame(event_ns) OVER series = 0
ORDER BY event_ns,id`;

const dependencies = `WITH spans AS (
  SELECT service,trace_id,span_id,JSONExtractString(payload,'record','parentSpanId') AS parent
  FROM telemetry WHERE ${range} AND signal='traces' AND service!='unknown'
)
SELECT caller.service AS source, callee.service AS target, count() AS calls
FROM spans AS caller INNER JOIN spans AS callee
  ON caller.trace_id=callee.trace_id AND caller.span_id=callee.parent
WHERE caller.service!=callee.service
GROUP BY source,target ORDER BY calls DESC,source,target LIMIT 2001`;

async function read(sql, params) {
  const url = new URL('http://clickhouse:8123/');
  url.searchParams.set('database', 'sentinel');
  url.searchParams.set('default_format', 'JSONEachRow');
  for (const [k, v] of Object.entries(params))
    url.searchParams.set('param_' + k, String(v));
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'X-ClickHouse-User': 'sentinel_web',
      'X-ClickHouse-Key': readFileSync(
        '/run/secrets/web_reader_password',
        'utf8',
      ),
    },
    body: sql,
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw Error('Telemetry query unavailable (' + response.status + ')');
  const text = (await response.text()).trim();
  return text ? text.split('\n').map((s) => JSON.parse(s)) : [];
}

export async function load(view, trace, filters) {
  const p = {
    ...filters,
    start: String(BigInt(filters.end - filters.minutes * 60000) * 1000000n),
    end: String(BigInt(filters.end) * 1000000n + 999999n),
  };
  const services = await read(
    'SELECT DISTINCT service FROM telemetry WHERE ' +
      range +
      ' ORDER BY service LIMIT 500',
    p,
  );
  const where = range + byService;
  if (['dashboard', 'services', 'topology'].includes(view)) {
    const map = view === 'topology';
    const filter = map ? '' : filters.service;
    const names = services
      .map((r) => r.service)
      .filter((s) => s !== 'unknown' && (!filter || filter === s));
    const [points, links] = await Promise.all([
      read(metrics, {
        ...p,
        service: filter,
        baseline: String(BigInt(p.start) - 60000000000n),
      }),
      map ? read(dependencies, p) : [],
    ]);
    const rows = summarize(
      names,
      points.map(({ service, payload }) => ({
        service,
        ...JSON.parse(payload),
      })),
      p.start,
      p.end,
    );
    const edges = links.filter(
      (e) => names.includes(e.source) && names.includes(e.target),
    );
    return {
      services,
      rows,
      edges: edges.slice(0, 2000),
      limited: links.length > 2000 || services.length >= 500,
    };
  }
  if (trace) {
    const rows = await read(
      `SELECT service,span_id,event_ns,payload,${duration} AS ms,${failed} AS failed FROM telemetry
      WHERE ${range} AND signal='traces' AND trace_id={trace:String} ORDER BY event_ns,span_id LIMIT 1001`,
      { ...p, trace },
    );
    return {
      services,
      rows: rows.slice(0, 1000),
      truncated: rows.length > 1000,
    };
  }
  let sql;
  if (view === 'logs') {
    sql = `SELECT id,service,trace_id,span_id,event_ns,payload,${severity} AS severity FROM telemetry WHERE ${where} AND signal='logs'
      AND ({severity:UInt8}=0 OR intDiv(greatest(1,${severity})-1,4)=intDiv({severity:UInt8}-1,4))
      AND ({trace:String}='' OR trace_id={trace:String})
      AND positionCaseInsensitiveUTF8(payload,{q:String})>0`;
  } else {
    sql = `SELECT trace_id,min(event_ns) AS first_ns,argMin(${name},event_ns) AS operation,count() AS spans,
      countIf(${failed}) AS errors,(max(toInt128OrZero(JSONExtractString(payload,'record','endTimeUnixNano')))-toInt128(min(event_ns)))/1e6 AS ms
      FROM telemetry WHERE ${range} AND signal='traces' GROUP BY trace_id
      HAVING ({service:String}='' OR countIf(service={service:String})>0)
      AND (positionCaseInsensitiveUTF8(trace_id,{q:String})>0 OR countIf(positionCaseInsensitiveUTF8(${name},{q:String})>0)>0)
      `;
  }
  const previous = filters.direction === 'previous';
  const [timestamp, id] = filters.cursor.split(':');
  const keys = view === 'logs' ? 'event_ns,id' : 'first_ns,trace_id';
  const order = previous ? 'ASC' : 'DESC';
  const comparison = previous ? '>' : '<';
  const boundary = timestamp
    ? `WHERE (${keys}) ${comparison} ({timestamp:UInt64},{id:String})`
    : '';
  const rows = await read(
    `SELECT *,toString(${view === 'logs' ? 'event_ns' : 'first_ns'}) AS cursor_ns FROM (${sql}) ${boundary} ORDER BY (${keys}) ${order} LIMIT 31`,
    { ...p, timestamp: timestamp || '0', id: id || '' },
  );
  const visible = rows.slice(0, pageSize);
  if (previous) visible.reverse();
  const cursor = (r) => (r ? [r.cursor_ns, r.id ?? r.trace_id].join(':') : '');
  return {
    services,
    rows: visible,
    first: cursor(visible[0]),
    last: cursor(visible.at(-1)),
    more: previous ? Boolean(filters.cursor) : rows.length > pageSize,
  };
}
