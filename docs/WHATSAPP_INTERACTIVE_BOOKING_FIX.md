# WhatsApp Interactive Booking Fix & OpenWA Capability Report

## Root Cause of WhatsApp Poll UI

In commit `836f1c2`, every step of `WhatsappBookingService` (language selection, main menu, branch selection, doctor selection, date selection, time slot selection, confirmation, appointment list, appointment actions, reschedule confirmation, and cancellation confirmation) returned a `poll: PollPromptSpec` payload. `OpenWaWebhookService.sendAndLogReply()` then called `OpenWaClient.sendPoll()` (`POST /api/sessions/{sessionId}/messages/send-poll`), sending native WhatsApp Poll messages (`pollCreationMessage`) that rendered with:

- **"View votes"** buttons
- Vote counts and voting progress bars
- Poll selection checkboxes/radios

## Verified OpenWA v0.42.1 API Inspection

We directly inspected the running `ghcr.io/rmyndharis/openwa:0.42.1` container (`ENGINE_TYPE=baileys`, `@whiskeysockets/baileys@7.2.4`):

- `/app/dist/modules/message/message.controller.d.ts`
- `/app/dist/modules/message/message-send.service.d.ts`
- `/app/dist/engine/interfaces/whatsapp-engine.interface.d.ts`
- `/app/dist/engine/adapters/baileys-messaging.js`
- `/app/dist/modules/template/dto/template.dto.d.ts`

### Verified Findings

| Capability | OpenWA v0.42.1 (`baileys`) | Meta Cloud API (`WHATSAPP_PROVIDER=meta`) |
|---|---|---|
| Plain text (`send-text`) | Supported | Supported |
| Stored text templates (`send-template`) | Plain text only (`name`, `body`, `header?`, `footer?`) | Approved template messages |
| Outbound interactive reply buttons | **Not exposed** (no endpoint or engine method) | Supported (max 3 buttons, 20-char titles) |
| Outbound interactive list messages | **Not exposed** (no endpoint or engine method) | Supported (max 10 rows, 24-char titles, 72-char descriptions) |
| Programmatic click on *inbound* prompts (`click-button`) | Supported (Baileys only, inbound prompts only) | N/A |
| Polls (`send-poll`) | Supported (strictly disallowed for booking) | Not used |

Because OpenWA v0.42.1 has no outbound `send-buttons`, `send-list`, or `send-interactive` REST endpoint, modifying the upstream container image or bypassing its API with raw Baileys internals would be fragile and carry elevated WhatsApp account-ban risk.

## Implemented Solution

1. **Provider Abstraction (`backend/src/modules/whatsapp/providers/whatsapp-provider.interface.ts`):**
   - Added `capabilities: { interactiveButtons, interactiveList, polls }`.
   - Added `sendInteractiveButtons()`, `sendInteractiveList()`, and `sendPollMessage()` (explicitly documented as reserved for non-booking polls only).
   - Added provider-neutral `InteractivePromptSpec` / `InteractiveOptionSpec` with stable machine-readable IDs (`lang:en`, `lang:hi`, `menu:book`, `branch:<uuid>`, `doctor:<uuid>`, `date:<YYYY-MM-DD>`, `slot:<iso>`, `page:next`, `page:prev`, `confirm:yes`, `confirm:change`, `confirm:cancel`, `appt:<uuid>`, `resched:*`, `cancel:*`).
   - Added `formatInteractiveFallbackText()` for clean numbered plain-text WhatsApp prompts with zero poll UI.

2. **OpenWA Provider (`openwa.provider.ts`):**
   - Declares `capabilities = { interactiveButtons: false, interactiveList: false, polls: true }`.
   - Routes `sendInteractiveButtons()` and `sendInteractiveList()` to `formatInteractiveFallbackText()` + `POST /messages/send-text`, returning `{ deliveredAs: 'text', usedFallback: 'text' }`.
   - Never calls `sendPoll()` from the booking, menu, reschedule, cancellation, or language workflows.

3. **Meta Cloud API Provider (`whatsapp.client.ts`, `meta-cloud-api.provider.ts`, `whatsapp-webhook.service.ts`):**
   - Implements native `type: 'interactive'` payloads for reply buttons (`interactive.type: 'button'`) and list messages (`interactive.type: 'list'`).
   - Parses `interactive.button_reply.id` and `interactive.list_reply.id` into `selectedOptionId` so routing never depends on translated text.
   - Remains strictly inactive while `WHATSAPP_PROVIDER=openwa` (`META_PROVIDER_INACTIVE` guard).

4. **Inbound Reply & Legacy Poll Migration (`openwa.mapper.ts`, `openwa.webhook.service.ts`, `whatsapp-booking.service.ts`):**
   - Extracts `selectedOptionId` from OpenWA/Baileys interactive reply payloads (`selectedButtonId`, `selectedRowId`, `buttonId`, `rowId`, `interactive.*_reply.id`, `nativeFlowResponseMessage.paramsJson`) when present.
   - Handles legacy `poll.vote` events from old polls still sitting in a patient's chat history by deduplicating, clearing `activePoll`, and replying with the new numbered plain-text menu (never another poll).

5. **Complete Bilingual Booking & Self-Service State Machine (`whatsapp-copy.ts`, `whatsapp-booking.service.ts`):**
   - Step 1: Exact English language prompt (`English` / `हिंदी`), saved to `whatsapp_conversations.language`, `patients.preferred_language`, and `notification_preferences.locale`.
   - Step 2: Bilingual main menu (`Book Appointment`, `My Appointments`, `Reschedule`, `Cancel Appointment`, `Talk to Reception`, `Change Language` and natural Hindi equivalents).
   - Step 3: Active branches only, paginated (`PAGE_SIZE = 8`).
   - Step 4: Active doctors assigned to the selected branch who have at least one open slot in the next 14 days, showing specialty and next available date; doctors with no schedule or no open slots are excluded.
   - Step 5: Open dates computed from live `AvailabilityService` (working hours, breaks, leave, holidays, conflicts, Google Calendar busy blocks), paginated.
   - Step 6: Free time slots, paginated (`page:next` / `page:prev` and `next`/`prev` keywords).
   - Step 7: New patient name capture (existing patients skip straight to confirmation). Confirmation shows `Clinic`, `Branch`, `Doctor`, `Date`, `Time` with `Confirm`, `Change time` (returns directly to `SELECT_SLOT` while preserving `patientName`), and `Cancel`.
   - Step 8: Accurate result for `PENDING_APPROVAL` vs `CONFIRMED`. Transaction failures never send success messages.
   - My Appointments: upcoming appointments only, scoped strictly to `tenantId` + `patientId`.
   - Reschedule: checks ownership, policy, max reschedules; supports branch change when multiple active branches exist; shows previous and new details before confirming; updates transactionally; cancels old reminders and schedules new ones.
   - Cancel: checks ownership, terminal status (`COMPLETED`, `NO_SHOW`, `CANCELLED`, `REJECTED`, `EXPIRED` rejected), and cutoff minutes; prompts for a cancellation reason when `scheduling_settings.require_cancel_reason` is enabled.
   - Talk to Reception: returns real clinic/branch contact phone numbers from Postgres (never invented numbers) and hands over the conversation to staff inbox.
   - Compact SHA-256 idempotency keys (`wa-book:<32-hex>`, `wa-resched:<32-hex>`, `wa-cancel:<32-hex>`) fit safely within `idempotency_records.idempotency_key VARCHAR(128)`.

## Note on Provided Screenshots

No image files were attached to this conversation or present under the workspace/artifact directories during inspection. Root-cause diagnosis was performed directly against the repository source code (`836f1c2`), database schema, and the running OpenWA v0.42.1 gateway container.
