# Database migrations

`pnpm db:migrate` applies the current migrations through 012 in a transaction protected by a PostgreSQL advisory lock. It records versions only after successful application. The local app also runs this idempotent bootstrap before serving requests. Managed startup requires the migration version expected by the application build. Check schema compatibility before rolling back a deployed image.

For a disposable networked test database, supply `DATABASE_URL` for runtime and `DATABASE_MIGRATION_URL` for a separately configured migration account. Production deployment requires an approved migration owner, network and certificate validation, isolated restoration, and a rollback or roll-forward review for each change.
