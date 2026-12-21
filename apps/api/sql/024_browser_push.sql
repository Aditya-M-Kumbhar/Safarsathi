CREATE TABLE browser_push_keys (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  public_key text NOT NULL,
  private_key text NOT NULL
);
CREATE TABLE browser_push_subscriptions (
  endpoint text PRIMARY KEY CHECK(length(endpoint)<=2048),
  account_id uuid NOT NULL REFERENCES managed_accounts(id),
  session_id text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX browser_push_account ON browser_push_subscriptions(account_id);
CREATE INDEX browser_push_session ON browser_push_subscriptions(session_id);
CREATE TABLE browser_push_jobs (
  event_id uuid NOT NULL,
  account_id uuid NOT NULL,
  endpoint text NOT NULL REFERENCES browser_push_subscriptions(endpoint) ON DELETE CASCADE,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY(event_id,endpoint),
  FOREIGN KEY(event_id,account_id) REFERENCES notifications(event_id,actor_id) ON DELETE CASCADE
);
CREATE INDEX browser_push_ready ON browser_push_jobs(next_attempt_at);
ALTER TABLE browser_push_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE browser_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE browser_push_jobs ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT ON browser_push_keys TO safar_runtime;
    GRANT SELECT,INSERT,UPDATE,DELETE ON browser_push_subscriptions,browser_push_jobs TO safar_runtime;
    CREATE POLICY browser_push_keys_runtime ON browser_push_keys TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY browser_push_subscriptions_runtime ON browser_push_subscriptions TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY browser_push_jobs_runtime ON browser_push_jobs TO safar_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
