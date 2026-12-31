CREATE TABLE route_advice (
 trip_id uuid PRIMARY KEY REFERENCES managed_trips ON DELETE CASCADE,
 alternative jsonb NOT NULL, label text NOT NULL, notified boolean NOT NULL DEFAULT false,
 gain integer NOT NULL DEFAULT 0, checked_at timestamptz NOT NULL DEFAULT 'epoch'
);
CREATE TABLE corridor_history (
 day date NOT NULL, hour integer NOT NULL, road_key text NOT NULL, speed float8 NOT NULL,
 PRIMARY KEY(day,hour,road_key)
);
ALTER TABLE route_advice ENABLE ROW LEVEL SECURITY;
ALTER TABLE corridor_history ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='safar_runtime') THEN
 GRANT SELECT,INSERT,UPDATE,DELETE ON route_advice,corridor_history TO safar_runtime;
 CREATE POLICY advice_runtime ON route_advice TO safar_runtime USING(true) WITH CHECK(true);
 CREATE POLICY history_runtime ON corridor_history TO safar_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
