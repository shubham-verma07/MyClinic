# Razorpay Integration

## Operating Mode & Credentials

- Defaults to `RAZORPAY_MODE=test` (sandbox). Never initiate real charges without explicit authorization.
- Environment variables (`backend/src/config/env.ts`): `RAZORPAY_MODE`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_API_BASE_URL` (locked to `https://api.razorpay.com` in production).
- `RAZORPAY_KEY_SECRET` is never returned to the frontend or logged.

## Flow & Security Controls

1. `POST /api/v1/clinic/payments/razorpay/order` — Clinic Admin creates a one-time Razorpay Order for their contract.
2. `POST /api/v1/clinic/payments/razorpay/verify` — Verifies `${orderId}|${paymentId}` HMAC-SHA256 signature with `timingSafeEqual`. Does **not** auto-activate the contract.
3. `POST /api/v1/webhooks/razorpay` — Public route with raw-body buffer capture in `app.setup.ts`, rate-limited, HMAC-SHA256 verified against `x-razorpay-signature`, deduplicated via `payment_webhook_events.provider_event_id`, resolves tenant via narrow `SECURITY DEFINER` function `app.lookup_razorpay_order(text)`, validates exact paise amount match (`409 AMOUNT_MISMATCH`), marks payment `VERIFIED` and issues receipt on `payment.captured`. Never auto-activates or auto-renews a contract.
4. No recurring subscriptions, mandates, or auto-debit flows are implemented.
