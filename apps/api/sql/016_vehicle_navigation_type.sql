ALTER TABLE managed_driver_vehicles ADD COLUMN vehicle_type text CHECK (vehicle_type IN ('car','motorcycle'));
