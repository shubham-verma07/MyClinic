# Patient privacy

Technical controls and open questions for India's Digital Personal Data Protection Act 2023 (DPDP Act) and Rules
2025. **This is not legal advice, and it does not make the product or a clinic compliant. A lawyer has to review
it before real patient data is processed.**

## Legal context

- The Rules were notified in mid-November 2025. Most duties, including notice, security and patients' rights,
  apply 18 months later, in May 2027. Published summaries differ on the day (12 to 14 May). No later amendment was
  found, but only through a web search of secondary sources. Check the Gazette.
- Usually the clinic decides why data is used (data fiduciary) and the platform works on its behalf (data
  processor). That needs a contract with each clinic.

Sources: [PIB release](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf),
[Storyboard18](https://www.storyboard18.com/amp/digital/breaking-govt-notifies-final-dpdp-rules-sets-staggered-rollout-with-key-obligations-for-data-fiduciaries-84201.htm),
[AZB & Partners](https://www.azbpartners.com/?p=87811),
[LawBhoomi on medical records](https://lawbhoomi.com/maintenance-of-medical-records-by-hospitals-in-india/)

## Controls

| Control | How it works |
|---|---|
| Consent per purpose | `TREATMENT`, `APPOINTMENT_MESSAGES`, `RECORD_SHARING`, `MARKETING`. No record means no consent |
| Proof | Each record names the notice version shown, the method, who gave it and who recorded it. The database allows no changes |
| Withdrawal | As easy as granting, no notice needed, effective at once for everything that calls `isConsented()` |
| Minors | Consent has to come from a named parent or guardian. The system records this; it does not verify identity |
| Notices | Versions per language, never changed after publishing |
| Access request | `GET /clinic/patients/:id/export` returns everything held about a patient |
| Correction | `PATCH /clinic/patients/:id` |
| Erasure | Request, then a decision by a clinic admin. Refusals need a reason |
| Retention | Per clinic. Default 1,095 days after the last appointment. Automatic erasure is **off** until a clinic turns it on |
| Access log | Who listed, opened, changed, exported or erased a patient. Holds IDs, no patient details, and cannot be changed |
| Encryption | Phone numbers, see `ENCRYPTION-ARCHITECTURE.md`. Lists show the last four digits only |

## Who may do what

| | Clinic Admin | Receptionist | Doctor | Super Admin |
|---|---|---|---|---|
| See patients and consents | Yes | Yes | Yes | No |
| Register and correct patients, record consent, request erasure | Yes | Yes | No | No |
| Export, access log, decide on erasure, notices, retention | Yes | No | No | No |

Doctors see all patients of their clinic. Limiting them to their own patients needs appointments, so it belongs to Phase 2.

## What erasure does

It removes name, phone number, its search index and guardian names, and keeps the row without identity, so
appointments and proof of consent stay valid. It is refused while an appointment lies ahead. Before the retention
period ends it needs a written reason.

- **Backups** still contain the person until they expire (`BACKUP_KEEP_DAYS`, 30 by default). After restoring a
  backup, repeat the erasures made since then.
- **Data already sent** to Meta or Google is outside this system. Phase 2 has to delete calendar entries too.

The `retention` service runs daily. It also deletes ended sessions and expired links after 90 days. The audit
log and the access log are never deleted.

## Where the notice appears

- `GET /api/v1/public/clinics/:slug/privacy-notice?language=en`, without sign-in: for the booking page and as a link
  in the first WhatsApp message.
- `GET /api/v1/clinic/privacy/notices`: for the reception desk, before it records consent.
- Phase 2 must call `isConsented(tx, tenantId, patientId, 'APPOINTMENT_MESSAGES')` right before each message.

## Questions for the lawyer

1. Which processing needs consent, and which rests on another ground such as medical treatment? The software does
   not block treatment without consent.
2. How long must records be kept? The source found names three years for **indoor** patients under the 2002
   Medical Council regulations. It does not settle outpatients, state rules, or whether the 2002 text still applies.
3. How must a parent's consent be verified, and does an exemption for clinics apply?
4. What are the deadlines for reporting a breach and answering patients? Commonly reported: 72 hours to the
   Board, and one year of logs. Neither was confirmed in the text of the Rules.
5. Wording and languages of the notice; contracts with clinics, AWS, Meta, Google and the e-mail provider;
   transfers outside India.

## Not built

- Screens for recording consent, privacy notices, retention, export and erasure: the API exists, the web app does not use it yet.
  The web app can add, find and correct patients, and shows current consent and, to admins, the access log
- Self-service for patients
- A breach procedure with names and contacts
