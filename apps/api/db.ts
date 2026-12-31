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
  const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  pool.on('error', () => console.error(JSON.stringify({ problem: 'postgres_idle_connection_lost' })));
  function wrap(client: Pick<pg.PoolClient, 'query'>): DatabaseQuery {
    return { query: (sql, values) => client.query(sql, values), exec: sql => client.query(sql) };
  }
  return { ...wrap(pool), close: () => pool.end(), transaction: async run => {
    const client = await pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN');
      const result = await run(wrap(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); }
      catch { discardClient = true; }
      throw error;
    } finally {
      client.release(discardClient);
    }
  } };
}

const migrations = ['001_market.sql', '002_identity.sql', '003_geo.sql', '004_operations.sql', '005_schedules_and_roles.sql', '006_road_drafts.sql',
  '007_managed_trips.sql', '008_ride_selected_points.sql', '009_ride_contacts_and_segments.sql', '010_segment_capacity.sql',
  '011_worldwide_routes.sql', '012_contributions.sql','013_ride_country.sql','014_driver_pricing.sql','015_negotiated_fares.sql','016_vehicle_navigation_type.sql','017_traffic_observations.sql','018_subscriptions.sql','019_driver_documents.sql','020_ride_alerts.sql','021_ride_communication_and_safety.sql','022_active_ride_booking.sql','023_email_delivery.sql','024_browser_push.sql','025_email_queue_efficiency.sql','026_membership_payment_methods.sql','027_community_operations.sql','028_route_cache.sql','029_operations.sql','030_driver_screening.sql','031_screening_metrics.sql','032_driver_feedback.sql','033_route_advice.sql','034_local_prices.sql','035_community_admin_indexes.sql'];
const requiredMigrations = process.env.BILLING_CURRENCIES ? 34 : 33;

export async function migrate(db: Database) {
  await db.transaction(async tx => {
    await tx.exec('SELECT pg_advisory_xact_lock(6723401)');
    await tx.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await tx.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map(row => row.version));
    for (const [index, file] of migrations.entries()) {
      const version = index + 1;
      if (applied.has(version)) continue;
      await tx.exec(await readFile(new URL('./sql/' + file, import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES ($1)', [version]);
    }
  });
}

export async function assertSchema(db: DatabaseQuery) {
  const applied = (await db.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).rows;
  if (applied.length < requiredMigrations || applied.slice(0, requiredMigrations).some((row, index) => row.version !== index + 1))
    throw new Error('Apply the expected schema migrations before startup.');
}

export async function initializeDatabase(db: Database, mode: string) {
  if (mode === 'development') await migrate(db);
  await db.transaction(async tx => {
    await assertSchema(tx);
    if (mode !== 'development' && (await tx.query(
      "SELECT id FROM people WHERE id IN ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002')"
    )).rows.length) throw new Error('This database contains fixture identities.');
    await tx.query('INSERT INTO instance_mode(singleton,profile) VALUES (true,$1) ON CONFLICT DO NOTHING', [mode]);
    const current = (await tx.query('SELECT profile FROM instance_mode WHERE singleton')).rows[0];
    if (current.profile !== mode) throw new Error('The database is assigned to a different deployment profile.');
  });
}
