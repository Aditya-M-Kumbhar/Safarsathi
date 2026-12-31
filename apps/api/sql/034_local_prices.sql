ALTER TABLE billing_upi_orders
 ADD COLUMN currency text NOT NULL DEFAULT 'INR' CHECK(currency ~ '^[A-Z]{3}$'),
 ADD COLUMN amount_minor integer NOT NULL DEFAULT 3000 CHECK(amount_minor>0),
 ADD COLUMN base_inr_minor integer CHECK(base_inr_minor>0),
 DROP CONSTRAINT billing_upi_orders_refunded_minor_check,
 ADD CHECK(refunded_minor BETWEEN 0 AND amount_minor);
CREATE OR REPLACE VIEW community_receipts WITH (security_invoker=true) AS
 SELECT w.community_id,w.beneficiary,w.paid_at,
 (round(net*hi::numeric/total)-round(net*lo::numeric/total))::bigint AS amount
 FROM revenue_weights w JOIN (
 SELECT 'upi' AS source,payment_id,CASE WHEN currency='INR' THEN amount_minor-refunded_minor ELSE round(base_inr_minor::numeric*(amount_minor-refunded_minor)/amount_minor)::int END AS net FROM billing_upi_orders WHERE NOT refunded
 UNION ALL SELECT 'auto',payment_id,amount_minor-refunded_minor FROM billing_payments WHERE NOT refunded
 ) r ON w.source=r.source AND w.payment=r.payment_id;
