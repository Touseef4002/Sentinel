import { readFileSync } from 'node:fs';

export const redFilter =
  "signal='metrics' AND JSONExtractString(payload,'record','name') IN ('http.server.requests','http.server.duration','http.server.request.duration')";

export function decodePoints(rows) {
  return rows.map(({ service, payload }) => ({
    ...JSON.parse(payload),
    service,
  }));
}

export async function read(sql, params) {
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
