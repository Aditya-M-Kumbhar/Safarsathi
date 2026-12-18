-- Preserve historical expense data while allowing drivers to set a seat price directly.
ALTER TABLE managed_trips DROP CONSTRAINT managed_trips_check1;
