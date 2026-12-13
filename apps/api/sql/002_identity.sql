CREATE TABLE instance_mode (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  profile text NOT NULL CHECK(profile IN ('development','pilot','production'))
);
CREATE TABLE managed_accounts (
  id uuid PRIMARY KEY REFERENCES people(id),
  state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','restricted','suspended','deleted')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE login_attempts (
  id text PRIMARY KEY, verifier text NOT NULL, destination text NOT NULL,
  expires timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes'
);
CREATE INDEX login_attempt_expiry ON login_attempts(expires);
CREATE TABLE web_sessions (
  id text PRIMARY KEY, account_id uuid NOT NULL REFERENCES managed_accounts(id),
  tokens text NOT NULL, access_expires timestamptz NOT NULL,
  expires timestamptz NOT NULL DEFAULT clock_timestamp() + interval '8 hours'
);
CREATE INDEX web_session_expiry ON web_sessions(expires);
CREATE INDEX web_session_account ON web_sessions(account_id);
