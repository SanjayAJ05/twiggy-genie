import pg from 'pg';

const { Pool } = pg;

let dbPool: pg.Pool | null = null;
let dbPoolUrl: string | null = null;

export const PG_CONNECTION_TIMEOUT_MS = 10_000;
export const PG_STATEMENT_TIMEOUT_MS = 15_000;
export const PG_QUERY_TIMEOUT_MS = 15_000;
export const PG_IDLE_TIMEOUT_MS = 30_000;

export function getDbPool(): pg.Pool | null {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return null;
  }
  if (!dbPool || dbPoolUrl !== databaseUrl) {
    if (dbPool) {
      void dbPool.end();
    }
    dbPool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: PG_CONNECTION_TIMEOUT_MS,
      statement_timeout: PG_STATEMENT_TIMEOUT_MS,
      query_timeout: PG_QUERY_TIMEOUT_MS,
      idleTimeoutMillis: PG_IDLE_TIMEOUT_MS,
    });
    dbPoolUrl = databaseUrl;
  }
  return dbPool;
}

export async function closeDbPool(): Promise<void> {
  if (!dbPool) {
    return;
  }
  const poolToClose = dbPool;
  dbPool = null;
  dbPoolUrl = null;
  await poolToClose.end();
}
