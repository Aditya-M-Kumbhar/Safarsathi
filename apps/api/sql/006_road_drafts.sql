CREATE TABLE road_drafts (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES people(id),
  origin jsonb NOT NULL,
  destination jsonb NOT NULL,
  departure timestamptz NOT NULL,
  seats smallint NOT NULL CHECK(seats BETWEEN 1 AND 6),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX road_drafts_owner ON road_drafts(actor_id, created_at DESC, id);
