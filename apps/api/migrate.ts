import { configuration } from './config.ts';
import { migrate, openDatabase } from './db.ts';
const config = configuration();
const db = await openDatabase(process.env.DATABASE_MIGRATION_URL || config.databaseUrl, config.dataDir);
try { await migrate(db); } finally { await db.close(); }
console.log('Schema migration 001 applied.');
