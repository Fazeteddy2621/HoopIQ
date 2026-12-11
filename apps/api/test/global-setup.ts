import postgres from 'postgres';
import { runMigrations } from '../src/db/migrate.ts';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://hoopiq:hoopiq@localhost:5432/hoopiq_test';

export default async function setup() {
  // Fresh schema for every test run. Only ever touches the dedicated test database.
  if (!TEST_DB.includes('test')) throw new Error('Refusing to reset a database whose name does not contain "test"');
  const sql = postgres(TEST_DB, { onnotice: () => {} });
  await sql.unsafe('drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;');
  await sql.end();
  await runMigrations(TEST_DB);
}
