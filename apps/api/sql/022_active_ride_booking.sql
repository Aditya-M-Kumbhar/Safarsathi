ALTER TABLE managed_trips ADD COLUMN progress_mm bigint NOT NULL DEFAULT 0 CHECK (progress_mm >= 0);
ALTER TABLE managed_trip_bookings ADD COLUMN request_group text;
CREATE INDEX managed_active_trip_search ON managed_trips(arrival, departure, id) WHERE state='active';
CREATE INDEX managed_pending_request_group ON managed_trip_bookings(passenger_id,request_group) WHERE state='pending';

-- Ended conversations are removed while the trip, bookings and safety reports remain.
DELETE FROM managed_chat_messages m USING managed_trips t
WHERE m.trip_id=t.id AND t.state IN ('completed','cancelled');

CREATE FUNCTION purge_ended_ride_chat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM managed_chat_messages WHERE trip_id=NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purge_ended_ride_chat AFTER UPDATE OF state ON managed_trips
FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('completed','cancelled'))
EXECUTE FUNCTION purge_ended_ride_chat();
