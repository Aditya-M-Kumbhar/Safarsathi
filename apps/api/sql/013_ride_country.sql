ALTER TABLE managed_trips ADD COLUMN country_code text CHECK (country_code ~ '^[a-z]{2}$');
UPDATE managed_trips t SET country_code=lower(split_part(v.registration_region,'-',1))
FROM managed_driver_vehicles v WHERE v.actor_id=t.driver_id;
CREATE INDEX managed_trip_country_search ON managed_trips(country_code,departure,id) WHERE state='published';
