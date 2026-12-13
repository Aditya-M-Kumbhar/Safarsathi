CREATE TABLE IF NOT EXISTS market_lock (id int PRIMARY KEY CHECK(id=1));
INSERT INTO market_lock VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS people (id uuid PRIMARY KEY, name text NOT NULL, verified boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS communities (id uuid PRIMARY KEY, name text NOT NULL UNIQUE, category text NOT NULL, description text NOT NULL);
CREATE TABLE IF NOT EXISTS memberships (
  community_id uuid NOT NULL REFERENCES communities, actor_id uuid NOT NULL REFERENCES people,
  role text NOT NULL CHECK(role IN ('owner','member')), status text NOT NULL CHECK(status IN ('pending','approved')),
  PRIMARY KEY(community_id,actor_id)
);
CREATE TABLE IF NOT EXISTS invites (
  id uuid PRIMARY KEY, community_id uuid NOT NULL REFERENCES communities, digest text NOT NULL UNIQUE,
  expires timestamptz NOT NULL, remaining int NOT NULL CHECK(remaining>=0), revoked boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS rides (
  id uuid PRIMARY KEY, driver_id uuid NOT NULL REFERENCES people, origin text NOT NULL, destination text NOT NULL,
  departure timestamptz NOT NULL, arrival timestamptz NOT NULL, seats int NOT NULL CHECK(seats BETWEEN 1 AND 6),
  path jsonb NOT NULL, times jsonb NOT NULL, public boolean NOT NULL,
  status text NOT NULL DEFAULT 'published' CHECK(status IN ('published','cancelled')),
  CHECK(departure < arrival), CHECK(origin <> destination)
);
CREATE INDEX IF NOT EXISTS rides_departure ON rides(status,departure);
CREATE TABLE IF NOT EXISTS ride_scopes (
  ride_id uuid NOT NULL REFERENCES rides, community_id uuid NOT NULL REFERENCES communities,
  PRIMARY KEY(ride_id, community_id)
);
CREATE TABLE IF NOT EXISTS offers (
  id uuid PRIMARY KEY, ride_id uuid NOT NULL REFERENCES rides, actor_id uuid NOT NULL REFERENCES people,
  origin text NOT NULL, destination text NOT NULL, pickup int NOT NULL, dropoff int NOT NULL,
  seats int NOT NULL CHECK(seats BETWEEN 1 AND 6), pickup_at timestamptz NOT NULL, dropoff_at timestamptz NOT NULL,
  expires timestamptz NOT NULL, driver_ok boolean NOT NULL DEFAULT false, passenger_ok boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','confirmed','declined','cancelled')),
  booking_id uuid, CHECK(pickup<dropoff), CHECK(pickup_at<dropoff_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_offer ON offers(ride_id,actor_id) WHERE status IN ('proposed','confirmed');
CREATE TABLE IF NOT EXISTS bookings (
  id uuid PRIMARY KEY, offer_id uuid NOT NULL UNIQUE REFERENCES offers, ride_id uuid NOT NULL REFERENCES rides,
  actor_id uuid NOT NULL REFERENCES people, pickup int NOT NULL, dropoff int NOT NULL, seats int NOT NULL CHECK(seats BETWEEN 1 AND 6),
  pickup_at timestamptz NOT NULL, dropoff_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','cancelled')), CHECK(pickup<dropoff)
);
CREATE INDEX IF NOT EXISTS bookings_ride ON bookings(ride_id,status);
CREATE INDEX IF NOT EXISTS bookings_actor ON bookings(actor_id,status,pickup_at);
CREATE TABLE IF NOT EXISTS commands (
  actor_id uuid NOT NULL REFERENCES people, key uuid NOT NULL, hash text NOT NULL, result jsonb NOT NULL,
  PRIMARY KEY(actor_id,key)
);
CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY, type text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  schema_version int NOT NULL DEFAULT 1
);
