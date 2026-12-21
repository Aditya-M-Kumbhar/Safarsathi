CREATE TABLE email_contacts (
  account_id uuid PRIMARY KEY REFERENCES managed_accounts(id),
  email text CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
  welcome_state text NOT NULL DEFAULT 'pending' CHECK (welcome_state IN ('pending','sending','accepted','uncertain')),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO email_contacts(account_id) SELECT id FROM managed_accounts WHERE state='active';
CREATE INDEX email_welcome_pending ON email_contacts(next_attempt_at) WHERE welcome_state='pending';

CREATE TABLE email_attempts (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('welcome','manual')),
  account_id uuid REFERENCES managed_accounts(id),
  administrator_id uuid REFERENCES managed_accounts(id),
  request_hash text,
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','accepted','failed','uncertain')),
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  provider_id text,
  CHECK ((kind='welcome' AND account_id IS NOT NULL AND administrator_id IS NULL) OR
         (kind='manual' AND administrator_id IS NOT NULL AND request_hash IS NOT NULL))
);
CREATE INDEX email_attempts_time ON email_attempts(attempted_at);
ALTER TABLE email_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_attempts ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT,UPDATE ON email_contacts,email_attempts TO safar_runtime;
    CREATE POLICY email_contacts_runtime ON email_contacts TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY email_attempts_runtime ON email_attempts TO safar_runtime USING(true) WITH CHECK(true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN
    GRANT SELECT,INSERT,UPDATE ON email_contacts TO postgres;
    CREATE POLICY email_contacts_admin ON email_contacts TO postgres USING(true) WITH CHECK(true);
  END IF;
END $$;
