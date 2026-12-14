import { configuration, requireVerifiedDatabaseUrl } from './config.ts';
import { migrate, openDatabase } from './db.ts';
const config = configuration();
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (config.identity) {
  if (!migrationUrl) throw new Error('DATABASE_MIGRATION_URL is required for managed migrations.');
  requireVerifiedDatabaseUrl(migrationUrl);
  if (migrationUrl === config.databaseUrl) throw new Error('Use a separate migration database account.');
}
const db = await openDatabase(migrationUrl || config.databaseUrl, config.dataDir);
try { await migrate(db); } finally { await db.close(); }
console.log('Schema migrations applied.');
