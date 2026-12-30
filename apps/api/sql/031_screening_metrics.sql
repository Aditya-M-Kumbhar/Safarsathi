CREATE TABLE screening_metrics (
 attempt uuid PRIMARY KEY,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 model text NOT NULL DEFAULT 'holder-face-v2',
 elapsed_ms integer NOT NULL CHECK(elapsed_ms>=0),
 name_result text NOT NULL CHECK(name_result IN ('match','flag','uncertain','unavailable')),
 face_result text NOT NULL CHECK(face_result IN ('match','flag','uncertain','unavailable')),
 name_verified boolean, face_verified boolean
);
CREATE INDEX screening_metrics_time ON screening_metrics(recorded_at);
ALTER TABLE screening_metrics ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='safar_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON screening_metrics TO safar_runtime;
 CREATE POLICY screening_runtime ON screening_metrics TO safar_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
