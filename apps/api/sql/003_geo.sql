CREATE TABLE route_credits (
  window_scope text NOT NULL, window_start timestamptz NOT NULL, used int NOT NULL CHECK (used > 0),
  PRIMARY KEY (window_scope,window_start)
);
CREATE INDEX route_credit_expiry ON route_credits(window_start);
CREATE TABLE meeting_points (
  id uuid PRIMARY KEY, label text NOT NULL, lon double precision NOT NULL CHECK(lon BETWEEN 73.63 AND 74.08),
  lat double precision NOT NULL CHECK(lat BETWEEN 18.35 AND 18.77),
  vetted_at timestamptz NOT NULL, evidence_ref text NOT NULL CHECK(length(evidence_ref)>0),
  approved_until timestamptz NOT NULL CHECK(approved_until>vetted_at)
);
