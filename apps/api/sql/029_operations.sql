CREATE TABLE community_proofs (
 community_id uuid, actor_id uuid, sealed text NOT NULL, created_at timestamptz DEFAULT now(),
 PRIMARY KEY(community_id,actor_id),
 FOREIGN KEY(community_id,actor_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE managed_driver_vehicles ADD COLUMN screening text;
ALTER TABLE communities ADD COLUMN deduction_bps int CHECK(deduction_bps BETWEEN 0 AND 10000);
CREATE TABLE revenue_weights (
 source text, payment text, community_id uuid REFERENCES communities, beneficiary uuid REFERENCES people,
 paid_at timestamptz NOT NULL, lo bigint NOT NULL, hi bigint NOT NULL, total bigint NOT NULL,
 PRIMARY KEY(source,payment,community_id), CHECK(0<=lo AND lo<=hi AND hi<=total AND total>0)
);
CREATE INDEX revenue_by_group ON revenue_weights(community_id,paid_at);
INSERT INTO revenue_weights
 SELECT 'upi',payment_id,community_id,community_admin_id,paid_at,0,1,1 FROM billing_upi_orders WHERE payment_id IS NOT NULL AND community_admin_id IS NOT NULL
 UNION ALL SELECT 'auto',payment_id,community_id,community_admin_id,paid_at,0,1,1 FROM billing_payments WHERE community_admin_id IS NOT NULL;

CREATE FUNCTION assign_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE payer uuid;
BEGIN
 IF NEW.payment_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.payment_id IS NOT NULL THEN RETURN NEW; END IF;
 IF TG_ARGV[0]='upi' THEN payer:=NEW.account_id;
 ELSE SELECT account_id INTO payer FROM billing_subscriptions WHERE provider_id=NEW.provider_id; END IF;
 INSERT INTO revenue_weights
 WITH groups AS (
 SELECT m.community_id,o.actor_id FROM memberships m JOIN memberships o USING(community_id)
 WHERE m.actor_id=payer AND m.status='approved' AND o.role='owner' AND o.status='approved'
 ), rides AS (
 SELECT t.community_id FROM managed_trips t WHERE t.state='completed' AND t.departure>=NEW.paid_at-interval '30 days' AND t.departure<NEW.paid_at
 AND (t.driver_id=payer OR EXISTS(SELECT 1 FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.passenger_id=payer AND b.state='completed'))
 ), counts AS (
 SELECT g.*,count(r.community_id) AS direct FROM groups g LEFT JOIN rides r USING(community_id) GROUP BY g.community_id,g.actor_id
 ), weights AS (
 SELECT *,direct*count(*) OVER () + greatest(1,(SELECT count(*) FROM rides))-sum(direct) OVER () AS w FROM counts
 ), bounds AS (
 SELECT *,sum(w) OVER (ORDER BY community_id) AS upper_bound,sum(w) OVER () AS denominator FROM weights
 )
 SELECT TG_ARGV[0],NEW.payment_id,community_id,actor_id,NEW.paid_at,upper_bound-w,upper_bound,denominator FROM bounds;
 RETURN NEW;
END $$;
CREATE TRIGGER allocate_upi AFTER INSERT OR UPDATE OF payment_id ON billing_upi_orders FOR EACH ROW EXECUTE FUNCTION assign_receipt('upi');
CREATE TRIGGER allocate_auto AFTER INSERT ON billing_payments FOR EACH ROW EXECUTE FUNCTION assign_receipt('auto');
CREATE VIEW community_receipts WITH (security_invoker=true) AS
 SELECT w.community_id,w.beneficiary,w.paid_at,
 (round(net*hi::numeric/total)-round(net*lo::numeric/total))::bigint AS amount
 FROM revenue_weights w JOIN (
 SELECT 'upi' AS source,payment_id,3000-refunded_minor AS net FROM billing_upi_orders WHERE NOT refunded
 UNION ALL SELECT 'auto',payment_id,amount_minor-refunded_minor FROM billing_payments WHERE NOT refunded
 ) r ON w.source=r.source AND w.payment=r.payment_id;
ALTER TABLE revenue_weights ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_proofs ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='safar_runtime') THEN
 GRANT SELECT,INSERT ON revenue_weights,community_proofs TO safar_runtime;
 GRANT SELECT ON community_receipts TO safar_runtime;
 CREATE POLICY weights_runtime ON revenue_weights TO safar_runtime USING(true) WITH CHECK(true);
 CREATE POLICY proofs_runtime ON community_proofs TO safar_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
ALTER TABLE community_chat ADD COLUMN election_request boolean NOT NULL DEFAULT false;
CREATE INDEX community_election_requests ON community_chat(community_id,created_at) WHERE election_request;
ALTER TABLE managed_driver_vehicles ADD COLUMN screening_started timestamptz;
