ALTER TABLE managed_driver_vehicles
 ADD COLUMN licence_name text CHECK(length(licence_name) BETWEEN 2 AND 120),
 ADD COLUMN screening_id uuid UNIQUE,
 ADD COLUMN stage_one_passed boolean NOT NULL DEFAULT false;
CREATE FUNCTION reset_stage_one() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.revision<>OLD.revision OR NEW.documents_version<>OLD.documents_version OR NEW.licence_name IS DISTINCT FROM OLD.licence_name THEN
   NEW.stage_one_passed=false;
   NEW.screening_id=NULL;
   NEW.screening_started=NULL;
   IF NEW.state='pending' THEN NEW.screening=NULL; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reset_stage_one BEFORE UPDATE ON managed_driver_vehicles FOR EACH ROW EXECUTE FUNCTION reset_stage_one();
