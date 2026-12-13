ALTER TABLE outbox ADD COLUMN available_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE outbox ADD COLUMN processed_at timestamptz;
ALTER TABLE outbox ADD COLUMN failed_at timestamptz;
ALTER TABLE outbox ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0);
CREATE INDEX outbox_ready ON outbox(available_at,created_at,id) WHERE processed_at IS NULL AND failed_at IS NULL;

CREATE TABLE notifications (
  event_id uuid NOT NULL REFERENCES outbox(id), actor_id uuid NOT NULL REFERENCES people(id),
  kind text NOT NULL, target_id uuid NOT NULL, created_at timestamptz NOT NULL, read_at timestamptz,
  PRIMARY KEY(event_id,actor_id)
);
CREATE INDEX notification_inbox ON notifications(actor_id,created_at DESC,event_id);

CREATE TABLE platform_roles (
  account_id uuid NOT NULL REFERENCES managed_accounts(id),
  role text NOT NULL CHECK(role IN ('safety_reviewer','operations_admin')),
  PRIMARY KEY(account_id,role)
);
CREATE TABLE support_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  open boolean NOT NULL DEFAULT false
);
INSERT INTO support_policy VALUES(true,false);
CREATE TABLE safety_reports (
  id uuid PRIMARY KEY, reporter_id uuid NOT NULL REFERENCES people(id),
  request_key uuid NOT NULL,
  booking_id uuid REFERENCES bookings(id), category text NOT NULL CHECK(category IN ('unsafe-driving','harassment','wrong-vehicle','other')),
  summary text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz, reviewer_id uuid REFERENCES people(id), CHECK((closed_at IS NULL) = (reviewer_id IS NULL)),
  UNIQUE(reporter_id,request_key)
);
CREATE INDEX pending_safety_reports ON safety_reports(created_at,id) WHERE closed_at IS NULL;
CREATE TABLE operational_audit (
  id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES people(id), action text NOT NULL,
  subject_id uuid, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
