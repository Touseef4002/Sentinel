import { db } from './db.mjs';
await db.begin(async (sql) => {
  await sql`SELECT pg_advisory_xact_lock(705321)`;
  await sql`CREATE TABLE IF NOT EXISTS web_users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS project_members (
    user_id bigint REFERENCES web_users ON DELETE CASCADE, project text NOT NULL, PRIMARY KEY(user_id, project))`;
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
});
await db.end();
