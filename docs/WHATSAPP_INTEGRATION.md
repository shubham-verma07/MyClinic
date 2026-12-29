# WhatsApp Business Cloud API Integration

DocDin integrates directly with the Meta WhatsApp Business Cloud API (`backend/src/modules/whatsapp/`) for both:

1. **Outbound notifications & templates** (queued via `notification_jobs` and dispatched by `whatsapp-worker` and `notification-worker`).
2. **Inbound webhooks & self-service booking** (signature-verified `POST /api/v1/webhooks/whatsapp` driving a database-backed conversation state machine in `WhatsappBookingService`).

## Configuration Precedence

1. **Per-clinic encrypted credentials** in `whatsapp_accounts` (managed via `PUT /api/v1/integrations/whatsapp/config`, encrypted with the clinic's data key via `TenantCipher`).
2. **Optional platform-wide `.env` fallback** when `WHATSAPP_PROVIDER=meta` is set (`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_API_VERSION`, optional `WHATSAPP_DEFAULT_CLINIC_ID`).

Derived webhook callback URL (`backend/src/config/urls.ts`):

```text
joinBaseAndPath(WHATSAPP_WEBHOOK_BASE_URL || APP_PUBLIC_URL, WHATSAPP_WEBHOOK_PATH || '/api/v1/webhooks/whatsapp')
```

Outbound requests route exclusively through the `egress` proxy, which allows `graph.facebook.com` (`egress/allowed-domains.txt`).

## API & Webhook Routes

All routes are mounted under the NestJS global prefix `/api/v1`.

| Method | Path | Auth / Permission | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/integrations/whatsapp/status` | `doctor:manage` | Returns connection status and webhook URL (never returns secrets). |
| `PUT` | `/api/v1/integrations/whatsapp/config` | `doctor:manage` | Stores encrypted `accessToken`, `appSecret`, and SHA-256 `verifyTokenHash`. |
| `DELETE` | `/api/v1/integrations/whatsapp` | `doctor:manage` | Disconnects account and wipes stored credentials. |
| `GET` | `/api/v1/integrations/whatsapp/messages` | `doctor:manage` | Lists masked message logs (`phoneLast4` only). |
| `POST` | `/api/v1/integrations/whatsapp/test` | `doctor:manage` | Sends a consent-checked template message (rate limited: 10/min/clinic). |
| `GET` | `/api/v1/webhooks/whatsapp` | Public (rate limited 60/min/IP) | Meta webhook challenge verification (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`). |
| `POST` | `/api/v1/webhooks/whatsapp` | Public (rate limited 300/min/IP) + `X-Hub-Signature-256` | Receives Meta inbound messages and outbound delivery status events. |

## Security & Verification Guarantees

- **GET Challenge (`verifyChallenge`):** Missing parameters, non-`subscribe` mode, or unrecognized tokens return HTTP `403` JSON. Valid tokens return HTTP `200 text/plain` containing the exact `hub.challenge`. Platform `.env` fallback tokens are compared via `timingSafeEqual` over SHA-256 digests.
- **POST Signature (`verifyMetaSignature`):** `backend/src/app.setup.ts` preserves raw bytes (`req.rawBody`) for webhook routes (100 KB limit). Every referenced `phone_number_id` is resolved via `SECURITY DEFINER` function `app.lookup_whatsapp_account(...)`, and its HMAC-SHA-256 signature is verified against the decrypted clinic `appSecret` (or env `WHATSAPP_APP_SECRET`) **before** any tenant data is read or written. Invalid signatures return HTTP `401`.
- **Event Deduplication:** Inbound messages (`msg:<wamid>`) and status updates (`status:<wamid>:<status>`) are inserted into `notification_webhook_events`; `P2002` duplicate key conflicts are silently skipped.
- **Monotonic Status Transitions:** Delivery updates never regress status (for example, `READ` cannot regress to `SENT`, and `DELIVERED` cannot regress to `FAILED`).
- **Privacy & PII Handling:**
  - `patients` stores **only** `phone_encrypted` (AES-256-GCM bound to `tenantId|patients.phone_encrypted|patientId`) and `phone_index` (HMAC-SHA-256 blind index). **No `phone_last4` column exists on `patients`.**
  - `whatsapp_messages` and `whatsapp_conversations` store `phone_index` and masked `phone_last4` only — never raw patient phone numbers or clinical notes.
  - `sanitizeWhatsappError()` redacts bearer tokens and phone numbers before persisting or logging errors.
- **DPDP Opt-Out (`STOP`) & Opt-In (`START`):**
  - Inbound `STOP` runs synchronously inside the webhook transaction: writes `WITHDRAWN` `consent_records` for all matching active non-erased patients, creates a `notification_suppressions` row for `WHATSAPP`, and resets any active `whatsapp_conversations` row to `IDLE`.
  - Inbound `START` removes suppression and records `GRANTED` `APPOINTMENT_MESSAGES` consent when a matching patient exists.

## Self-Service Booking State Machine (`WhatsappBookingService`)

Conversations persist in `whatsapp_conversations` (migration `20270102000000_whatsapp_conversations`) with a 15-minute TTL and RLS `tenant_isolation`:

```text
IDLE -> SELECT_BRANCH (if >1 active branch) -> SELECT_DOCTOR -> SELECT_DATE -> SELECT_SLOT -> ENTER_NAME (new patients only) -> CONFIRM -> IDLE
```

- Reuses `AvailabilityService.find` for dates (next 14 days, up to 7 open days shown) and slots (up to 10 shown).
- On `CONFIRM`:
  1. Looks up an existing active, non-erased, unmerged patient by `phoneIndex`; if absent, creates one with `phoneEncrypted` + `phoneIndex` (no `phoneLast4` column) and records a `CREATE` entry in `patient_access_logs` (`membershipId: null`).
  2. Clears WhatsApp suppression and records `APPOINTMENT_MESSAGES` `GRANTED` consent if not currently consented.
  3. Calls `AppointmentsService.createExternalBooking` with idempotency key `wa-book:<conversationId>:<startsAt>` and `source: 'WHATSAPP'`. This reuses doctor row locking, Google Calendar `BLOCK` checks, exclusion-constraint double-booking prevention, appointment numbering, approval policy (`requireApprovalForExternal`), audit logging, and outbox creation (`INTERNAL` + `NOTIFY_EVENT` rows in `notification_jobs`).
  4. Handles `SLOT_TAKEN` and `CALENDAR_UNAVAILABLE` by re-prompting updated slots without crashing the flow.
- Outbound Meta reply sends execute asynchronously after persisting and deduplicating the inbound webhook so webhook ACKs stay fast.

## Worker (`whatsapp-worker`)

`backend/src/scripts/whatsapp-worker.ts` invokes `runWhatsappWorkerTick` every `WHATSAPP_WORKER_INTERVAL_SECONDS` (default `30`), claiming due `WHATSAPP` rows from `notification_jobs` per active clinic using `FOR UPDATE SKIP LOCKED` under tenant RLS scope, re-checking consent before sending, and applying exponential backoff up to `max_attempts` before marking `DEAD`.

## Meta App Dashboard Setup

1. Ensure the HTTPS origin (ngrok or production domain) forwards `/api/v1/webhooks/whatsapp` to Nginx/backend.
2. In **Meta App Dashboard → WhatsApp → Configuration**, set:
   - **Callback URL:** `https://<domain>/api/v1/webhooks/whatsapp`
   - **Verify token:** exact match to `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (or the per-clinic generated token).
3. Click **Verify and Save**, then subscribe to webhook field **`messages`**.
4. For production, use a **permanent System User access token** (avoid short-lived 24-hour test tokens) and link Meta-approved template names in **Settings → Notifications → Templates**.

## Related Documentation

- [WHATSAPP-NOTIFICATIONS.md](./WHATSAPP-NOTIFICATIONS.md)
- [NGROK_SETUP.md](./NGROK_SETUP.md)
- [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md)
- [TROUBLESHOOTING.md](./TROUBLESHOOTING.md)
