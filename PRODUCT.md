# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary: the receptionist at the desk.** They work in the app all day, are often interrupted by patients and phone calls, and need to see quickly which doctor is available. When the needs of different users conflict, the receptionist's come first.

Secondary:

- **Clinic admin**, sometimes also a doctor: sets up branches, staff, doctors, hours and holidays, and decides on leave requests.
- **Doctor**, sometimes at more than one clinic: checks their own schedule and requests changes to hours and leave.
- **Super Admin**: runs the platform's clinic registry. Has no access inside a clinic unless that clinic invites them.

## Product Purpose

A multi-tenant platform that runs a clinic's schedule: who works where and when, who is away, and which times are free. Success means the desk can trust the answer without checking anywhere else.

## Positioning

Patients book on WhatsApp, and those bookings fill the clinic's calendar.

Staff appointment booking, approval workflows, rescheduling, cancellation, patient merge, patient privacy screens
(consent history & recording, privacy notices, retention policy, export, erasure requests), Google Calendar OAuth sync,
WhatsApp Business Cloud API integration, and subscription plan limits/usage are built in code.
External accounts and credentials (Google Cloud OAuth, Meta WhatsApp Cloud API, AWS KMS, SMTP provider, S3 backup storage)
must be configured by the operator before those channels go live.

## Operating Context

- Clinics in India. The interface is in English, with dates and times in `en-IN` format and each clinic's own time zone.
- A clinic can have several branches. A person can belong to several clinics and hold several roles.
- By default doctors request changes and admins decide. Each clinic can change this.
- Patient data is handled with India's DPDP Act 2023 in mind. Legal review is still outstanding, so never claim compliance.

## Capabilities and Constraints

Available in the interface: sign-in with two-step verification, clinics, branches, staff (including individual
`approvesAppointments` access for receptionists), doctors, weekly hours and breaks, leave, holidays, zero-PII calendar
with external busy overlays and conflict markers, appointment booking with holds and idempotency, approvals queue with
expiry countdowns, rescheduling, alternative slot suggestions, cancellation with reason, appointment history, patients
(add, quick-search, duplicate phone warning, correct, appointment buckets, merge, consent recording & history, data export,
erasure requests, who has seen a record), privacy administration (notices, retention policy, erasure queue), Google Calendar
doctor settings and clinic admin monitoring dashboard, WhatsApp Cloud API setup and consent-checked message logs,
subscription plans and clinic usage limits, and activity log.

Requires operator configuration before live external use: Google Cloud OAuth credentials, Meta WhatsApp Business Cloud API
credentials, SMTP mail provider, AWS KMS, off-server backup storage, domain/TLS, and legal review.

Rules that screens must respect:

- The calendar never shows patient details. Occupied time is shown without names.
- Patient lists show only the last four digits of a phone number.
- What a person sees depends on their role. Receptionists see the doctors at their own branches, or all doctors if they have no branch. They change hours only with an individual permission.
- The server enforces permissions; hiding a control is not protection.

## Brand Commitments

- The name is **DocDin** (formerly Clinic Automation).
- The visual direction is "Modern Healthcare": Deep Teal `#0F4C5C`, Soft Mint `#E0F2F1` and Warm Coral `#E36414` on white and warm neutral surfaces, Manrope for headings and DM Sans for text. Light is the default. All tokens are in `frontend/src/index.css`. Coral is never used for small text: its contrast on white is too low.
- Illustrations are the 512 × 512 SVG files in `frontend/src/assets`, in those three colours with their own animation and reduced-motion rule. New ones keep that geometry. Small module icons are in `frontend/src/components/icons.tsx`. Tables and forms stay calm, without scenes.
- Drawn equipment must never look like a patient's medical readings.

## Evidence on Hand

- Two sample clinics, Sunrise Family Clinic and Lakeside Dental, from the demo seed. They are fictional and not customers.
- Test and security results in `docs/PHASE-2-TEST-REPORT.md` and `docs/PHASE-1-FINAL-SECURITY-REPORT.md`.
- No customer testimonials, case studies, usage figures or pricing are on record. Do not invent any.

## Product Principles

1. **The desk comes first.** Someone who is interrupted must be able to find their place and the answer again quickly.
2. **The schedule must be trustworthy.** Show conflicts and pending decisions; never hide uncertainty about availability.
3. **Show only what the role needs**, above all with patient data.
4. **Promise only what is built.** Planned features are never shown as working.

## Accessibility & Inclusion

WCAG 2.2 AA is required. The automated browser checks currently cover WCAG 2.1 A and AA rules only.
