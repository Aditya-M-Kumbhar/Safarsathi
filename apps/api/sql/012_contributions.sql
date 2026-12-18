ALTER TABLE managed_market_policy ADD COLUMN contributions_open boolean NOT NULL DEFAULT false;

ALTER TABLE managed_trips
  ADD COLUMN currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  ADD COLUMN cost_minor integer NOT NULL DEFAULT 0 CHECK (cost_minor BETWEEN 0 AND 100000000),
  ADD COLUMN fare_minor integer NOT NULL DEFAULT 0 CHECK (fare_minor BETWEEN 0 AND 100000000),
  ADD CHECK (fare_minor <= cost_minor / 4 AND fare_minor * seats <= cost_minor / 2);

ALTER TABLE managed_trip_bookings
  ADD COLUMN fare_minor integer NOT NULL DEFAULT 0 CHECK (fare_minor BETWEEN 0 AND 100000000),
  ADD COLUMN fare_ceiling_minor integer NOT NULL DEFAULT 0 CHECK (fare_ceiling_minor BETWEEN 0 AND 100000000),
  ADD COLUMN fare_revision integer NOT NULL DEFAULT 0 CHECK (fare_revision >= 0),
  ADD COLUMN fare_proposer text NOT NULL DEFAULT 'passenger' CHECK (fare_proposer IN ('driver','passenger')),
  ADD CHECK (fare_minor <= fare_ceiling_minor);

CREATE TABLE managed_fare_offers (
  booking_id uuid NOT NULL REFERENCES managed_trip_bookings(id),
  revision integer NOT NULL CHECK (revision > 0),
  actor_id uuid NOT NULL REFERENCES managed_accounts(id),
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 0 AND 100000000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (booking_id,revision)
);
