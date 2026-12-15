ALTER TABLE meeting_points
  DROP CONSTRAINT meeting_points_lon_check,
  DROP CONSTRAINT meeting_points_lat_check,
  ADD CHECK (lon BETWEEN -180 AND 180),
  ADD CHECK (lat BETWEEN -90 AND 90);

ALTER TABLE managed_trip_location
  DROP CONSTRAINT managed_trip_location_lon_check,
  DROP CONSTRAINT managed_trip_location_lat_check,
  ADD CHECK (lon BETWEEN -180 AND 180),
  ADD CHECK (lat BETWEEN -90 AND 90);

-- Keep the existing millimetre units and every saved segment.
ALTER TABLE managed_trip_bookings
  ALTER COLUMN segment_start_mm TYPE double precision,
  ALTER COLUMN segment_end_mm TYPE double precision;

ALTER TABLE managed_driver_vehicles ADD COLUMN registration_region text NOT NULL DEFAULT 'IN'
  CHECK (registration_region ~ '^[A-Z]{2}(-[A-Z0-9]{1,3})?$');
DROP INDEX managed_approved_vehicle;
CREATE UNIQUE INDEX managed_approved_vehicle ON managed_driver_vehicles
  (registration_region, translate(plate,' .-','')) WHERE state='approved';

CREATE FUNCTION safar_route_bounds(route jsonb) RETURNS box
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN min(lon) IS NOT NULL THEN
    box(point(CASE WHEN max(lon)-min(lon)>180 THEN -180 ELSE min(lon) END,min(lat)),
        point(CASE WHEN max(lon)-min(lon)>180 THEN 180 ELSE max(lon) END,max(lat)))
    END
  FROM (
    SELECT (coordinate->>0)::float8 AS lon,(coordinate->>1)::float8 AS lat
    FROM jsonb_array_elements(route->'lines') AS line,
         jsonb_array_elements(line) AS coordinate
  ) AS coordinates;
$$;

ALTER TABLE managed_trips ADD COLUMN route_bounds box
  GENERATED ALWAYS AS (safar_route_bounds(route)) STORED;
CREATE INDEX managed_trip_route_bounds ON managed_trips USING gist (route_bounds) WHERE state='published';
