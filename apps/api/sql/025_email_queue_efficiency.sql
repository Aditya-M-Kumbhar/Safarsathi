DROP INDEX email_welcome_pending;
CREATE INDEX email_welcome_pending ON email_contacts(next_attempt_at,account_id)
  WHERE welcome_state='pending' AND email IS NOT NULL;
CREATE INDEX email_address_pending ON email_contacts(next_attempt_at,account_id)
  WHERE welcome_state='pending' AND email IS NULL;

CREATE TABLE email_worker_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  configured boolean NOT NULL DEFAULT false,
  last_wake_at timestamptz
);
INSERT INTO email_worker_state(singleton) VALUES(true);
ALTER TABLE email_worker_state ENABLE ROW LEVEL SECURITY;

-- Return the earliest time at which an eligible welcome email could be sent.
-- The rolling allowance protects against differences in provider reset time zones.
CREATE FUNCTION email_welcome_ready_at(send_limit integer) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
  WITH next_contact AS (
    SELECT c.next_attempt_at FROM email_contacts c
    JOIN managed_accounts a ON a.id=c.account_id AND a.state='active'
    WHERE c.welcome_state='pending' AND c.email IS NOT NULL
    ORDER BY c.next_attempt_at,c.account_id LIMIT 1
  ), allowance AS (
    SELECT count(*) AS used,min(attempted_at) AS oldest
    FROM email_attempts WHERE attempted_at>statement_timestamp()-interval '24 hours'
  ), failure AS (
    SELECT max(attempted_at) AS last_failed FROM email_attempts
    WHERE kind='welcome' AND status IN ('failed','uncertain') AND attempted_at>statement_timestamp()-interval '5 minutes'
  )
  SELECT greatest(next_contact.next_attempt_at,
    CASE WHEN allowance.used>=send_limit THEN allowance.oldest+interval '24 hours' ELSE statement_timestamp() END,
    coalesce(failure.last_failed+interval '5 minutes',statement_timestamp()))
  FROM next_contact CROSS JOIN allowance CROSS JOIN failure;
$$;

-- Only a due queue may request a wake-up. The cooldown prevents a broken
-- provider or sleeping host from being pinged repeatedly.
CREATE FUNCTION claim_email_worker_wake(send_limit integer) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path FROM CURRENT AS $$
  WITH claimed AS (
    UPDATE email_worker_state SET last_wake_at=clock_timestamp()
    WHERE singleton AND configured
      AND (last_wake_at IS NULL OR last_wake_at<clock_timestamp()-interval '3 minutes')
      AND email_welcome_ready_at(send_limit)<=clock_timestamp()
      AND NOT EXISTS(SELECT 1 FROM email_attempts WHERE attempted_at>clock_timestamp()-interval '1 minute')
    RETURNING 1
  )
  SELECT EXISTS(SELECT 1 FROM claimed);
$$;

REVOKE EXECUTE ON FUNCTION email_welcome_ready_at(integer),claim_email_worker_wake(integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT DELETE ON email_attempts TO safar_runtime;
    GRANT SELECT,UPDATE ON email_worker_state TO safar_runtime;
    GRANT EXECUTE ON FUNCTION email_welcome_ready_at(integer) TO safar_runtime;
    CREATE POLICY email_worker_runtime ON email_worker_state TO safar_runtime USING(true) WITH CHECK(true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN
    GRANT SELECT ON email_attempts TO postgres;
    GRANT SELECT,UPDATE ON email_worker_state TO postgres;
    GRANT EXECUTE ON FUNCTION email_welcome_ready_at(integer),claim_email_worker_wake(integer) TO postgres;
    CREATE POLICY email_attempts_scheduler ON email_attempts FOR SELECT TO postgres USING(true);
    CREATE POLICY email_worker_scheduler ON email_worker_state TO postgres USING(true) WITH CHECK(true);
  END IF;
END $$;
