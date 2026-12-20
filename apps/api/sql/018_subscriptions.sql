ALTER TABLE managed_accounts ADD COLUMN owner_email text;

CREATE TABLE billing_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean,
  plan_id text,
  deployment_enabled boolean NOT NULL DEFAULT false
);
INSERT INTO billing_policy(singleton) VALUES (true);

CREATE TABLE billing_subscriptions (
  provider_id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES managed_accounts(id),
  plan_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('created','authenticated','active','pending','halted','paused','cancelled','completed','expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancellation_requested boolean NOT NULL DEFAULT false,
  last_checked_at timestamptz,
  next_check_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX billing_account ON billing_subscriptions(account_id,created_at DESC);
CREATE INDEX billing_reconcile ON billing_subscriptions(next_check_at);
CREATE UNIQUE INDEX billing_one_open_subscription ON billing_subscriptions(account_id)
  WHERE state NOT IN ('cancelled','completed','expired');

CREATE TABLE billing_payments (
  payment_id text PRIMARY KEY,
  invoice_id text NOT NULL UNIQUE,
  provider_id text NOT NULL REFERENCES billing_subscriptions(provider_id),
  amount_minor integer NOT NULL CHECK (amount_minor=3000),
  currency text NOT NULL CHECK (currency='INR'),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL CHECK (period_end>period_start),
  paid_at timestamptz NOT NULL,
  refunded boolean NOT NULL DEFAULT false
);
CREATE INDEX billing_payment_subscription ON billing_payments(provider_id,period_end DESC);

CREATE TABLE billing_webhooks (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  provider_id text,
  payment_id text,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX billing_webhooks_pending ON billing_webhooks(next_attempt_at) WHERE processed_at IS NULL;

-- The existing managed deployment separates schema ownership from runtime access.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,UPDATE ON billing_policy TO safar_runtime;
    GRANT SELECT,INSERT,UPDATE ON billing_subscriptions,billing_payments,billing_webhooks TO safar_runtime;
  END IF;
END $$;
