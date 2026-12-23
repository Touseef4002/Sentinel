import { setTimeout as sleep } from 'node:timers/promises';
import { db } from './db.mjs';
import { read, redFilter, decodePoints } from './lib/clickhouse.mjs';
import { summarize } from './lib/red.mjs';
import { evaluate, windowMs, graceMs } from './lib/detection.mjs';
import { correlatePending } from './lib/correlation.mjs';

const ns = (ms) => String(BigInt(ms) * 1000000n);
const source = `FROM telemetry WHERE ${redFilter} AND service!='unknown'
  AND event_ns BETWEEN {start:UInt64} AND {end:UInt64}`;

async function processWindow(project, end) {
  // Keep unchanged exports. They distinguish zero traffic from a missing counter.
  const points = decodePoints(
    await read(
      `SELECT service,payload ${source}
    AND project={project:String} ORDER BY event_ns,id`,
      { project, start: ns(end - 2 * windowMs), end: ns(end) },
    ),
  );
  if (!points.length) return;
  const names = [...new Set(points.map((p) => p.service))];
  const rows = summarize(names, points, ns(end - windowMs), ns(end), true);
  await db.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(705322,hashtext(${project}))`;
    const saved = await sql`SELECT service,state FROM detector_state
      WHERE project=${project} AND service IN ${sql(names)}`;
    const states = new Map(saved.map((r) => [r.service, r.state]));
    for (const row of rows) {
      const { service } = row;
      const previous = states.get(service);
      const { state, events } = evaluate(previous, row, end);
      if (state === previous) continue;
      await sql`INSERT INTO detector_state(project,service,end_ms,state)
        VALUES (${project},${service},${end},${sql.json(state)})
        ON CONFLICT (project,service) DO UPDATE SET end_ms=EXCLUDED.end_ms,state=EXCLUDED.state`;
      for (const event of events) {
        await sql`INSERT INTO anomalies(project,service,kind,end_ms,evidence)
          VALUES (${project},${service},${event.kind},${end},${sql.json(event)})
          ON CONFLICT DO NOTHING`;
      }
    }
  });
}

async function tick(end) {
  const projects = await read(`SELECT DISTINCT project ${source}`, {
    start: ns(end - 7 * windowMs),
    end: ns(end),
  });
  for (const { project } of projects) {
    try {
      const [last] =
        await db`SELECT max(end_ms) AS ms FROM detector_state WHERE project=${project}`;
      // shortcut: replay at most one minute after outages, extend for long backfills.
      const start = last.ms
        ? Math.max(Number(last.ms) + windowMs, end - 5 * windowMs)
        : end;
      for (let t = start; t <= end; t += windowMs)
        await processWindow(project, t);
    } catch (error) {
      console.error('Project evaluation failed', error.code ?? error.name);
    }
  }
}

while (true) {
  const end = Math.floor((Date.now() - graceMs) / windowMs) * windowMs;
  try {
    await tick(end);
    await correlatePending(end);
  } catch (error) {
    console.error('Detection poll failed', error.code ?? error.name);
  }
  await sleep(Math.max(250, end + windowMs + graceMs - Date.now()));
}
