CREATE TABLE traffic_observations (
  road_key text NOT NULL CHECK (length(road_key) BETWEEN 1 AND 160),
  probe_key text NOT NULL CHECK (length(probe_key)=64),
  speed_kph double precision NOT NULL CHECK (speed_kph BETWEEN 2 AND 160),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (road_key,probe_key)
);
CREATE INDEX traffic_observations_expiry ON traffic_observations(observed_at);
