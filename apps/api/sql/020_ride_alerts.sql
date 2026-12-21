CREATE TABLE ride_alerts (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES managed_accounts(id),
  search_key text NOT NULL,
  country text,
  travel_date date NOT NULL,
  time_zone text NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  pins jsonb NOT NULL,
  samples jsonb NOT NULL,
  route_bounds box NOT NULL,
  pickup_label text NOT NULL,
  dropoff_label text NOT NULL,
  seats smallint NOT NULL CHECK(seats BETWEEN 1 AND 6),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(actor_id,search_key)
);
CREATE INDEX ride_alert_expiry ON ride_alerts(expires_at,id);
CREATE INDEX ride_alert_country_window ON ride_alerts(country,window_start,window_end);
CREATE INDEX ride_alert_route_bounds ON ride_alerts USING gist(route_bounds);
CREATE TABLE ride_alert_matches (
  alert_id uuid REFERENCES ride_alerts(id) ON DELETE CASCADE,
  trip_id uuid REFERENCES managed_trips(id) ON DELETE CASCADE,
  PRIMARY KEY(alert_id,trip_id)
);
ALTER TABLE ride_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ride_alert_matches ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON ride_alerts,ride_alert_matches TO safar_runtime;
    CREATE POLICY ride_alert_runtime ON ride_alerts TO safar_runtime USING (true) WITH CHECK(true);
    CREATE POLICY ride_alert_match_runtime ON ride_alert_matches TO safar_runtime USING (true) WITH CHECK(true);
  END IF;
END $$;
