import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { mkdir, readFile } from 'node:fs/promises';

export interface DatabaseQuery {
  query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
}
export interface Database extends DatabaseQuery {
  transaction<T>(run: (db: DatabaseQuery) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openDatabase(url?: string, directory = 'memory://'): Promise<Database> {
  if (!url) {
    if (directory !== 'memory://') await mkdir(directory, { recursive: true });
    const db = await PGlite.create({ dataDir: directory });
    return db;
  }
  const pool = new pg.Pool({ connectionString: url, max: 5, statement_timeout: 5000 });
  function wrap(client: Pick<pg.PoolClient, 'query'>): DatabaseQuery {
    return { query: (sql, values) => client.query(sql, values), exec: sql => client.query(sql) };
  }
  return { ...wrap(pool), close: () => pool.end(), transaction: async run => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await run(wrap(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } };
}

export async function migrate(db: Database) {
  await db.transaction(async tx => {
    await tx.exec('SELECT pg_advisory_xact_lock(6723401)');
    await tx.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    if (!(await tx.query('SELECT version FROM schema_migrations WHERE version=1')).rows.length) {
      await tx.exec(await readFile(new URL('./sql/001_market.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES (1)');
    }
  });
}
