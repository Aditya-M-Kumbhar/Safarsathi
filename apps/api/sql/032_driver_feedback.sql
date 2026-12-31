CREATE TABLE driver_feedback (
 id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES managed_driver_vehicles(actor_id),
 revision integer NOT NULL, reviewer_id uuid NOT NULL REFERENCES people(id),
 comment text NOT NULL CHECK(length(comment) BETWEEN 8 AND 200),
 sent_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(actor_id,revision)
);
ALTER TABLE driver_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE screening_metrics ADD COLUMN rc_result text CHECK(rc_result IN ('match','flag','uncertain','unavailable'));
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='safar_runtime') THEN
 GRANT SELECT,INSERT ON driver_feedback TO safar_runtime;
 CREATE POLICY feedback_runtime ON driver_feedback TO safar_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
