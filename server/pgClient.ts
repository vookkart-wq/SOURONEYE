import pg from 'pg';
import { getServerEnv } from './env.ts';

export function hasDatabaseUrl(): boolean {
  return Boolean(getServerEnv().DATABASE_URL);
}

export function createPgClient(): pg.Client {
  const url = getServerEnv().DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not configured in server .env');
  }
  return new pg.Client({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 20_000
  });
}
