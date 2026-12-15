ALTER TABLE managed_trip_bookings
  ADD COLUMN segment_start_mm integer,
  ADD COLUMN segment_end_mm integer,
  ADD COLUMN dropped_off_at timestamptz,
  ADD CHECK ((segment_start_mm IS NULL AND segment_end_mm IS NULL)
    OR (segment_start_mm IS NOT NULL AND segment_end_mm IS NOT NULL
      AND segment_start_mm >= 0 AND segment_end_mm > segment_start_mm)),
  ADD CHECK (dropped_off_at IS NULL OR (picked_up_at IS NOT NULL AND dropped_off_at >= picked_up_at));
