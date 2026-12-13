ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships DROP CONSTRAINT memberships_status_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK(role IN ('member','moderator','administrator','owner'));
ALTER TABLE memberships ADD CONSTRAINT memberships_status_check CHECK(status IN ('pending','approved','suspended'));
CREATE UNIQUE INDEX community_one_owner ON memberships(community_id) WHERE role='owner';

CREATE TABLE ride_series (
  id uuid PRIMARY KEY, driver_id uuid NOT NULL REFERENCES people(id),
  timezone text NOT NULL CHECK(timezone='Asia/Kolkata'),
  weekdays jsonb NOT NULL, first_day date NOT NULL, end_day date NOT NULL,
  CHECK(first_day<=end_day)
);
ALTER TABLE rides ADD COLUMN series_id uuid REFERENCES ride_series(id);
ALTER TABLE rides ADD COLUMN occurrence_day date;
ALTER TABLE rides ADD CONSTRAINT ride_occurrence_day CHECK ((series_id IS NULL) = (occurrence_day IS NULL));
CREATE UNIQUE INDEX unique_series_occurrence ON rides(series_id,occurrence_day) WHERE series_id IS NOT NULL;
CREATE TABLE ride_series_exceptions (
  series_id uuid NOT NULL REFERENCES ride_series(id), occurrence_day date NOT NULL,
  cancelled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(series_id,occurrence_day)
);
