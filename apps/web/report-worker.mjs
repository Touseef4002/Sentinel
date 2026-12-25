import { setTimeout as sleep } from 'node:timers/promises';
import { db } from './db.mjs';
import { incidentDetail } from './lib/incidentQueries.mjs';
import { generateReport } from './lib/report.mjs';

while (true) {
  const worked = await db.begin(async (sql) => {
    // Rollback releases unfinished work if this process stops mid-inference.
    const [job] = await sql`SELECT id,project,incident_id FROM ai_reports
      WHERE report IS NULL ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!job) return false;
    const detail = await incidentDetail(job.project, job.incident_id);
    const report = await generateReport(detail.analysis);
    await sql`UPDATE ai_reports SET report=${sql.json(report)} WHERE id=${job.id}`;
    return true;
  });
  if (!worked) await sleep(1000);
}
