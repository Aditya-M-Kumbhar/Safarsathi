ALTER TABLE billing_policy ADD COLUMN payment_mode text NOT NULL DEFAULT 'upi'
  CHECK(payment_mode IN ('upi','autopay','both'));
ALTER TABLE billing_subscriptions ADD COLUMN community_id uuid REFERENCES communities(id);
ALTER TABLE billing_payments ADD COLUMN community_id uuid REFERENCES communities(id);
ALTER TABLE billing_payments ADD COLUMN community_admin_id uuid REFERENCES people(id);
ALTER TABLE billing_payments ADD COLUMN refunded_minor integer NOT NULL DEFAULT 0 CHECK(refunded_minor BETWEEN 0 AND 3000);
UPDATE billing_payments SET refunded_minor=3000 WHERE refunded;
UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp()
  WHERE state NOT IN ('cancelled','completed','expired');

CREATE TABLE billing_upi_orders (
  order_id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES managed_accounts(id),
  community_id uuid REFERENCES communities(id),
  community_admin_id uuid REFERENCES people(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_check_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  payment_id text UNIQUE,
  paid_at timestamptz,
  period_start timestamptz,
  period_end timestamptz,
  refunded boolean NOT NULL DEFAULT false,
  refunded_minor integer NOT NULL DEFAULT 0 CHECK(refunded_minor BETWEEN 0 AND 3000),
  CHECK ((payment_id IS NULL AND paid_at IS NULL AND period_start IS NULL AND period_end IS NULL)
    OR (payment_id IS NOT NULL AND paid_at IS NOT NULL AND period_start IS NOT NULL AND period_end>period_start))
);
CREATE INDEX billing_upi_account ON billing_upi_orders(account_id,created_at DESC);
CREATE INDEX billing_upi_due ON billing_upi_orders(next_check_at) WHERE payment_id IS NULL;
CREATE INDEX billing_upi_community ON billing_upi_orders(community_id,community_admin_id) WHERE payment_id IS NOT NULL;
CREATE INDEX billing_community_payments ON billing_payments(community_id,community_admin_id);
ALTER TABLE billing_upi_orders ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT,UPDATE ON billing_upi_orders TO safar_runtime;
    CREATE POLICY billing_upi_runtime ON billing_upi_orders TO safar_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
