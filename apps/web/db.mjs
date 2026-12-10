import postgres from 'postgres';
import { readFileSync } from 'node:fs';

export const db = postgres({
  host: 'postgres',
  database: 'sentinel',
  username: 'sentinel',
  password: () => readFileSync('/run/secrets/postgres_password', 'utf8').trim(),
  max: 6,
});
