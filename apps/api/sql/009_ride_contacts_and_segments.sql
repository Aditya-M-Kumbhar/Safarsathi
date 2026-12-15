ALTER TABLE managed_accounts ADD COLUMN ride_phone text CHECK (ride_phone ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE managed_trip_bookings ADD COLUMN meeting_segment jsonb;
