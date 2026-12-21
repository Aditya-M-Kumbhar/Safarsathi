-- Run once as the Supabase project administrator after migration 025.
-- This schedule wakes the free Render service only for eligible waiting emails.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;

SELECT cron.schedule(
  'ridensync-email-queue',
  '* * * * *',
  $job$
    SELECT net.http_get(
      url := 'https://ridensync.in/api/v1/ready',
      timeout_milliseconds := 60000
    ) WHERE safarsathi.claim_email_worker_wake(299);

    -- Retain only one day of this particular job's diagnostic history.
    DELETE FROM cron.job_run_details
    WHERE jobid=(SELECT jobid FROM cron.job WHERE jobname='ridensync-email-queue')
      AND end_time<clock_timestamp()-interval '1 day';
  $job$
);
