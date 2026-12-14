ALTER TABLE platform_roles DROP CONSTRAINT platform_roles_role_check;
ALTER TABLE platform_roles ADD CHECK (role IN ('safety_reviewer','operations_admin','vehicle_reviewer'));
CREATE TABLE managed_market_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  open boolean NOT NULL DEFAULT false
);
INSERT INTO managed_market_policy VALUES (true,false);
CREATE TABLE managed_driver_vehicles (
  actor_id uuid PRIMARY KEY REFERENCES managed_accounts(id),
  vehicle text NOT NULL, plate text NOT NULL,
  seat_limit smallint NOT NULL CHECK (seat_limit BETWEEN 1 AND 6),
  state text NOT NULL CHECK (state IN ('pending','approved','rejected','revoked')),
  revision integer NOT NULL DEFAULT 1,
  review_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewer_id uuid REFERENCES managed_accounts(id),
  evidence_ref text,
  licence_until date,
  registration_until date,
  insurance_until date,
  valid_until timestamptz,
  CHECK (state <> 'approved' OR (reviewer_id IS NOT NULL AND valid_until IS NOT NULL AND
    evidence_ref IS NOT NULL AND licence_until IS NOT NULL AND registration_until IS NOT NULL AND insurance_until IS NOT NULL))
);
CREATE UNIQUE INDEX managed_approved_vehicle ON managed_driver_vehicles(plate) WHERE state='approved';
CREATE TABLE managed_trips (
  id uuid PRIMARY KEY, driver_id uuid NOT NULL REFERENCES managed_driver_vehicles(actor_id),
  verification_revision integer NOT NULL,
  pickup_id uuid NOT NULL REFERENCES meeting_points(id), dropoff_id uuid NOT NULL REFERENCES meeting_points(id),
  departure timestamptz NOT NULL, arrival timestamptz NOT NULL,
  seats smallint NOT NULL CHECK(seats BETWEEN 1 AND 6),
  route jsonb NOT NULL, community_id uuid REFERENCES communities(id), sharing_epoch uuid,
  state text NOT NULL DEFAULT 'published' CHECK(state IN ('published','active','completed','cancelled')),
  CHECK(pickup_id<>dropoff_id AND departure<arrival)
);
CREATE INDEX managed_trip_search ON managed_trips(departure, id) WHERE state='published';
CREATE INDEX managed_trip_driver ON managed_trips(driver_id, departure);
CREATE TABLE managed_trip_bookings (
  id uuid PRIMARY KEY, trip_id uuid NOT NULL REFERENCES managed_trips(id), passenger_id uuid NOT NULL REFERENCES managed_accounts(id),
  seats smallint NOT NULL CHECK(seats BETWEEN 1 AND 6),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','confirmed','declined','cancelled','completed','no-show')),
  pickup_attempts smallint NOT NULL DEFAULT 0 CHECK(pickup_attempts BETWEEN 0 AND 5),
  picked_up_at timestamptz,
  UNIQUE(trip_id,passenger_id)
);
CREATE INDEX managed_booking_passenger ON managed_trip_bookings(passenger_id,trip_id);
ALTER TABLE safety_reports ADD COLUMN managed_booking_id uuid REFERENCES managed_trip_bookings(id);
ALTER TABLE safety_reports ADD CHECK (booking_id IS NULL OR managed_booking_id IS NULL);
CREATE TABLE managed_trip_location (
  trip_id uuid PRIMARY KEY REFERENCES managed_trips(id),
  lon double precision NOT NULL CHECK (lon BETWEEN 73.63 AND 74.08),
  lat double precision NOT NULL CHECK (lat BETWEEN 18.35 AND 18.77),
  accuracy double precision NOT NULL CHECK(accuracy BETWEEN 0 AND 150),
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
