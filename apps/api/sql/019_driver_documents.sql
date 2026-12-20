CREATE TABLE driver_documents (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES managed_accounts(id),
  kind text NOT NULL CHECK(kind IN ('licence','registration','aadhaar','photo')),
  content_type text NOT NULL CHECK(content_type IN ('application/pdf','image/jpeg','image/png')),
  byte_size integer NOT NULL CHECK(byte_size BETWEEN 1 AND 5242880),
  state text NOT NULL CHECK(state IN ('uploading','ready','removing','removed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consent_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX driver_document_ready ON driver_documents(actor_id,kind) WHERE state='ready';
CREATE UNIQUE INDEX driver_document_uploading ON driver_documents(actor_id,kind) WHERE state='uploading';
ALTER TABLE managed_driver_vehicles ADD COLUMN documents_version integer NOT NULL DEFAULT 0;
ALTER TABLE driver_documents ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT,UPDATE ON driver_documents TO safar_runtime;
    CREATE POLICY driver_documents_runtime ON driver_documents TO safar_runtime USING (true) WITH CHECK (true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO postgres',current_schema());
    GRANT SELECT ON driver_documents,managed_accounts,platform_roles,managed_trips,managed_trip_bookings TO postgres;
    CREATE POLICY driver_documents_storage_admin ON driver_documents FOR SELECT TO postgres USING (true);
  END IF;
END $$;
