import pg from 'pg';

const { Pool } = pg;

let dbPool: pg.Pool | null = null;
let dbPoolUrl: string | null = null;

export function getDbPool(): pg.Pool | null {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return null;
  }
  if (!dbPool || dbPoolUrl !== databaseUrl) {
    if (dbPool) {
      void dbPool.end();
    }
    dbPool = new Pool({ connectionString: databaseUrl });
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
