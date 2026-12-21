ALTER TABLE managed_accounts ADD COLUMN driver_suspended boolean NOT NULL DEFAULT false;
ALTER TABLE safety_reports ADD COLUMN managed_trip_id uuid REFERENCES managed_trips(id);
ALTER TABLE safety_reports ADD CHECK (booking_id IS NULL OR managed_trip_id IS NULL);
CREATE INDEX safety_reports_managed_trip ON safety_reports(managed_trip_id);
CREATE INDEX safety_reports_managed_booking ON safety_reports(managed_booking_id);

CREATE TABLE safety_report_evidence (
  id uuid PRIMARY KEY,
  report_id uuid NOT NULL UNIQUE REFERENCES safety_reports(id),
  actor_id uuid NOT NULL REFERENCES managed_accounts(id),
  content_type text NOT NULL CHECK(content_type IN ('application/pdf','image/jpeg','image/png')),
  byte_size integer NOT NULL CHECK(byte_size BETWEEN 1 AND 5242880),
  state text NOT NULL CHECK(state IN ('uploading','ready','removing')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE managed_chat_messages (
  id uuid PRIMARY KEY,
  trip_id uuid NOT NULL REFERENCES managed_trips(id),
  sender_id uuid NOT NULL REFERENCES managed_accounts(id),
  request_key uuid NOT NULL,
  body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(trip_id,sender_id,request_key)
);
CREATE INDEX managed_chat_thread ON managed_chat_messages(trip_id,created_at DESC,id DESC);
CREATE INDEX managed_chat_sender ON managed_chat_messages(sender_id,created_at DESC);
CREATE TABLE managed_ride_ratings (
  booking_id uuid NOT NULL REFERENCES managed_trip_bookings(id),
  rater_id uuid NOT NULL REFERENCES managed_accounts(id),
  rated_id uuid NOT NULL REFERENCES managed_accounts(id),
  role text NOT NULL CHECK(role IN ('driver','passenger')),
  rating smallint NOT NULL CHECK(rating BETWEEN 1 AND 5),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(booking_id,rater_id), CHECK(rater_id<>rated_id)
);
CREATE TABLE managed_rating_stats (
  actor_id uuid NOT NULL REFERENCES managed_accounts(id),
  role text NOT NULL CHECK(role IN ('driver','passenger')),
  rating_sum bigint NOT NULL CHECK(rating_sum>0),
  rating_count integer NOT NULL CHECK(rating_count>0),
  PRIMARY KEY(actor_id,role)
);
ALTER TABLE safety_report_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE managed_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE managed_ride_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE managed_rating_stats ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON safety_report_evidence TO safar_runtime;
    GRANT SELECT,INSERT,DELETE ON managed_chat_messages TO safar_runtime;
    GRANT SELECT,INSERT ON managed_ride_ratings TO safar_runtime;
    GRANT SELECT,INSERT,UPDATE ON managed_rating_stats TO safar_runtime;
    CREATE POLICY safety_evidence_runtime ON safety_report_evidence TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY managed_chat_runtime ON managed_chat_messages TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY managed_ratings_runtime ON managed_ride_ratings TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY managed_rating_stats_runtime ON managed_rating_stats TO safar_runtime USING(true) WITH CHECK(true);
    GRANT UPDATE(driver_suspended) ON managed_accounts TO safar_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN
    GRANT SELECT ON safety_report_evidence,safety_reports,managed_accounts,platform_roles TO postgres;
    CREATE POLICY safety_evidence_storage_admin ON safety_report_evidence FOR SELECT TO postgres USING(true);
  END IF;
END $$;
