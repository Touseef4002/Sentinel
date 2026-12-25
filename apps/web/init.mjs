import { db } from './db.mjs';
await db.begin(async (sql) => {
  await sql`SELECT pg_advisory_xact_lock(705321)`;
  await sql`CREATE TABLE IF NOT EXISTS web_users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS project_members (
    user_id bigint REFERENCES web_users ON DELETE CASCADE, project text NOT NULL, PRIMARY KEY(user_id, project))`;
  await sql`ALTER TABLE project_members ADD COLUMN IF NOT EXISTS manage_incidents boolean NOT NULL DEFAULT false`;
  await sql`CREATE TABLE IF NOT EXISTS web_sessions (
    digest text PRIMARY KEY, user_id bigint NOT NULL REFERENCES web_users ON DELETE CASCADE, expires timestamptz NOT NULL)`;
  await sql`DELETE FROM web_sessions WHERE expires <= now()`;
  await sql`CREATE TABLE IF NOT EXISTS detector_state (
    project text NOT NULL, service text NOT NULL, end_ms bigint NOT NULL,
    state jsonb NOT NULL, PRIMARY KEY (project,service))`;
  await sql`CREATE TABLE IF NOT EXISTS anomalies (
    project text NOT NULL, service text NOT NULL, kind text NOT NULL,
    end_ms bigint NOT NULL, evidence jsonb NOT NULL,
    PRIMARY KEY (project,end_ms,service,kind))`;
  await sql`CREATE TABLE IF NOT EXISTS incidents (
    project text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY,
    category text NOT NULL, services text[] NOT NULL, severity text NOT NULL,
    status text NOT NULL DEFAULT 'Detected', version integer NOT NULL DEFAULT 0,
    start_ms bigint NOT NULL, last_ms bigint NOT NULL, updated_ms bigint NOT NULL,
    alert_ms bigint, PRIMARY KEY(project,id))`;
  await sql`DO $$ BEGIN
    ALTER TABLE anomalies ADD COLUMN incident_id bigint,
      ADD FOREIGN KEY(project,incident_id) REFERENCES incidents(project,id);
    EXCEPTION WHEN duplicate_column THEN NULL;
  END $$`;
  await sql`CREATE TABLE IF NOT EXISTS incident_events (
    project text NOT NULL, incident_id bigint NOT NULL, version integer NOT NULL,
    at_ms bigint NOT NULL, action text NOT NULL, actor_id bigint REFERENCES web_users ON DELETE SET NULL,
    details jsonb NOT NULL, alert boolean NOT NULL DEFAULT false,
    PRIMARY KEY(project,incident_id,version),
    FOREIGN KEY(project,incident_id) REFERENCES incidents(project,id))`;
  await sql`CREATE TABLE IF NOT EXISTS ai_reports (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project text NOT NULL, incident_id bigint NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(), report jsonb,
    FOREIGN KEY(project,incident_id) REFERENCES incidents(project,id) ON DELETE CASCADE)`;
  await sql`CREATE INDEX IF NOT EXISTS latest_report ON ai_reports(project,incident_id,id DESC)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS pending_report ON ai_reports(project,incident_id) WHERE report IS NULL`;
  await sql`CREATE INDEX IF NOT EXISTS pending_anomalies ON anomalies(project,end_ms)
    WHERE incident_id IS NULL AND kind <> 'surge'`;
});
await db.end();
