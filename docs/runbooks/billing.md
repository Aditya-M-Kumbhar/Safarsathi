# RideNSync membership billing

The ₹30 INR monthly plan is hidden from normal navigation while payments are disabled. Ride discovery, existing ride management, cancellation and safety access remain available. Paid membership is needed for new ride publication and seat requests only when billing is enabled. The two verified owner accounts have administrator access without a manual role assignment and retain the existing authenticator requirement for privileged actions.

## Public website verification pages

- `/about-us`
- `/contact-us`
- `/pricing`
- `/cancellation-and-refund-policy`
- `/sample-invoice` and `/sample-invoice.pdf`
- `/privacy` and `/terms`

The sample invoice is illustrative. Actual paid invoice and payment references appear in the signed-in member's payment history after provider verification.

## Configure Razorpay

1. Complete merchant verification using the actual business type and verified settlement bank account. Request Subscriptions and UPI AutoPay for the ₹30 monthly RideNSync membership. Submit the public website pages for provider review.
2. In the Razorpay live dashboard, generate live API credentials. Set the following environment variables in Render. The webhook secret is a separate secret that you choose for webhook authentication.

   ```dotenv
   PAYMENTS_ENABLED=false
   RAZORPAY_KEY_ID=rzp_live_...
   RAZORPAY_KEY_SECRET=...
   RAZORPAY_WEBHOOK_SECRET=...
   ```

3. In Razorpay's webhook settings add `https://ridensync.in/api/v1/billing/webhook` (or the currently configured `PUBLIC_APP_URL` plus `/api/v1/billing/webhook`). Use exactly the same webhook secret. Enable all available `subscription.*` lifecycle events and `refund.processed`. The receiver authenticates original request bytes, deduplicates event IDs and retrieves subscription invoices and payment status using the server credentials.
4. Apply schema migration 018 using the existing separate migration database account. Redeploy the application with the environment variables. The new billing tables require runtime access in the same way as other application tables.
5. Sign in with either of the two configured owner Google accounts. Sign out and back in if a previous session predates this update. Complete the existing authenticator check in Profile or Administration. Open **Profile → Administration**. Confirm Razorpay is configured and select **Enable payments**. The app creates or validates the ₹30 plan through the API automatically.

The deployment flag is another activation path. Changing `PAYMENTS_ENABLED` from `false` to `true` resets the default on the next deployment. An administrator's subsequent switch is stored in PostgreSQL and survives restarts. Changing the deployment flag back to `false` restores free access. The administrator switch rejects activation without live credentials.

## Operations

- A member authorises monthly renewals through Razorpay's hosted checkout. A verified paid invoice with a captured INR 30 payment establishes access through the invoice's billing period. A checkout redirect or authorisation alone cannot grant membership.
- Webhook delivery and periodic reconciliation update the payment history, renewal state and fully refunded payments. A customer can also refresh payment status from the membership page.
- A member may request cancellation of future payment renewals; the paid period remains available. The cancellation request persists until Razorpay confirms that the subscription is terminal.
- Disabling payments makes the marketplace free and queues cancellation of outstanding renewals. Keep the live provider credentials configured until the administration page shows zero pending cancellations. Review any provider-side exceptions in the merchant dashboard. The service needs to remain running to process these queued requests promptly.
- Refund requests are reviewed through support and executed in the merchant dashboard when approved. Fully refunded invoices lose their entitlement on reconciliation.

## Verification

The automated suite exercises the server-side feature switch, allowlisted identity proof, concurrent checkout admission, rejected forged webhooks, durable invoice-based activation, refund handling, cancellation and access control using synthetic provider responses. Real payment and renewal behaviour must be verified using the merchant account after approval. Razorpay's live checkout and bank mandates cannot be exercised without merchant credentials.

References: [Subscriptions API](https://razorpay.com/docs/api/payments/subscriptions/), [subscription webhook events](https://razorpay.com/docs/payments/subscriptions/subscribe-to-webhooks/), [payment webhooks](https://razorpay.com/docs/webhooks/).
