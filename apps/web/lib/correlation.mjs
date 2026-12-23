import { db } from '../db.mjs';
import { read } from './clickhouse.mjs';
import { relatedGroups, matchIncident, impact } from './incidents.mjs';

async function traceLinks(project, end) {
  // The last two minutes also capture dependencies just before traffic stopped.
  return read(
    `WITH spans AS (
    SELECT service,trace_id,span_id,event_ns,JSONExtractString(payload,'record','parentSpanId') AS parent,
      JSONExtractInt(payload,'record','status','code')=2 OR
      toInt128OrZero(JSONExtractString(payload,'record','endTimeUnixNano'))-toInt128(event_ns)>50000000 AS slow_or_failed
    FROM telemetry WHERE project={project:String} AND signal='traces' AND service!='unknown'
      AND event_ns BETWEEN {start:UInt64} AND {end:UInt64}
  )
  SELECT a.service AS source,b.service AS target,
    max(b.slow_or_failed AND b.event_ns>={recent:UInt64}) AS affected,
    argMax(b.trace_id,(b.slow_or_failed AND b.event_ns>={recent:UInt64},b.event_ns,b.trace_id)) AS trace
  FROM spans a INNER JOIN spans b ON a.trace_id=b.trace_id AND a.span_id=b.parent
  WHERE a.service!=b.service GROUP BY source,target ORDER BY affected DESC,source,target LIMIT 2000`,
    {
      project,
      start: String(BigInt(end - 120000) * 1000000n),
      recent: String(BigInt(end - 40000) * 1000000n),
      end: String(BigInt(end) * 1000000n),
    },
  );
}

export async function correlate(project, end, links) {
  await db.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(705322,hashtext(${project}))`;
    const pending =
      await sql`SELECT service,kind,evidence FROM anomalies WHERE project=${project}
      AND end_ms=${end} AND incident_id IS NULL AND kind<>'surge' ORDER BY service,kind FOR UPDATE`;
    if (!pending.length) return;
    const candidates =
      await sql`SELECT * FROM incidents WHERE project=${project}
      AND last_ms BETWEEN ${end - 300000} AND ${end} ORDER BY last_ms DESC,id DESC FOR UPDATE`;
    for (const group of relatedGroups(pending, links)) {
      const previous = matchIncident(group, candidates, end);
      const { services, start, severity, status, action, alert } = impact(
        previous,
        group,
        end,
      );
      const [incident] = previous
        ? await sql`UPDATE incidents SET services=${services},start_ms=${start},last_ms=${end},
          updated_ms=greatest(updated_ms,${end}),status=${status},severity=${severity},
          version=version+1,alert_ms=CASE WHEN ${alert} THEN ${end} ELSE alert_ms END
          WHERE project=${project} AND id=${previous.id} RETURNING *`
        : await sql`INSERT INTO incidents(project,services,category,severity,start_ms,last_ms,updated_ms,alert_ms)
          VALUES(${project},${services},${group.category},${severity},${start},${end},${end},${alert ? end : null}) RETURNING *`;
      if (previous) Object.assign(previous, incident);
      const edges = group.edges.filter(
        (e) => services.includes(e.source) && services.includes(e.target),
      );
      const details = {
        severity,
        edges,
        signals: group.events.map((e) => ({
          service: e.service,
          kind: e.kind,
        })),
      };
      await sql`INSERT INTO incident_events(project,incident_id,version,at_ms,action,details,alert)
        VALUES(${project},${incident.id},${incident.version},${end},${action},${sql.json(details)},${alert})`;
      for (const event of group.events) {
        await sql`UPDATE anomalies SET incident_id=${incident.id}
          WHERE project=${project} AND end_ms=${end} AND service=${event.service} AND kind=${event.kind}`;
      }
    }
  });
}

// A sustained episode emits only one anomaly. Promote it once when the same
// detector streak reaches one minute, even if no second service was affected.
export async function escalate(end) {
  await db`WITH promoted AS (
    UPDATE incidents i SET severity='Critical',version=version+1,
      alert_ms=${end},updated_ms=greatest(i.updated_ms,${end}),last_ms=${end}
    FROM anomalies a JOIN detector_state d ON a.project=d.project AND a.service=d.service
    CROSS JOIN LATERAL jsonb_each(d.state->'metrics') m
    WHERE i.project=a.project AND i.id=a.incident_id AND i.severity='Warning'
      AND i.status NOT IN ('Resolved','Closed') AND d.end_ms=${end}
      AND (m.value->>'emitted')::bigint=a.end_ms AND m.value->>'kind'=a.kind
      AND (m.value->>'active')::boolean AND (m.value->>'streak')::int>=6
    RETURNING i.project,i.id,i.version,i.alert_ms
  ) INSERT INTO incident_events(project,incident_id,version,at_ms,action,details,alert)
    SELECT project,id,version,alert_ms,'Sustained for one minute','{"severity":"Critical"}',true FROM promoted`;
}

export async function correlatePending(end) {
  const windows =
    await db`SELECT project,end_ms FROM anomalies WHERE incident_id IS NULL AND kind<>'surge'
    AND end_ms>=${Date.now() - 7 * 86400000} GROUP BY project,end_ms ORDER BY end_ms,project LIMIT 30`;
  const failed = new Set();
  for (const { project, end_ms } of windows) {
    if (failed.has(project)) continue;
    try {
      const windowEnd = Number(end_ms);
      await correlate(project, windowEnd, await traceLinks(project, windowEnd));
    } catch (error) {
      failed.add(project);
      console.error('Incident correlation failed', error.code ?? error.name);
    }
  }
  await escalate(end);
}
