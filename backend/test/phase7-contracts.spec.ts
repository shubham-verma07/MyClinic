import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { runContractWorkerTick } from '../src/modules/contracts/contract-worker.js';
import { Harness, type Client, type ClinicFixture } from './harness.js';

let h: Harness;
let clinicA: ClinicFixture;
let clinicB: ClinicFixture;
let doctorA: Client;
let receptionA: Client;

const WEBHOOK_SECRET = 'whsec_test_phase7_secret_123456';
const KEY_SECRET = 'rzp_test_secret_phase7_123456';

beforeAll(async () => {
  process.env.RAZORPAY_MODE = 'test';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_key_phase7';
  process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  h = await Harness.start();
  clinicA = await h.clinic();
  clinicB = await h.clinic();
  doctorA = (await h.staff(clinicA, ['DOCTOR'])).client;
  receptionA = (await h.staff(clinicA, ['RECEPTIONIST'])).client;
});

afterAll(() => h.stop());

describe('Phase 7 — Contracts, Quotations, Payments, GST Invoices, Licenses & Reporting', () => {
  let pkgId = '';
  let quotationId = '';
  let contractId = '';
  let contractNumber = '';
  let licenseId = '';
  let invoiceId = '';
  let payment1Id = '';
  let paymentProofId = '';
  let receipt1Id = '';
  let renewedContractId = '';

  it('configures seller profile, GST rules, and annual service package', async () => {
    const seller = await h.superAdmin.put('/platform/billing-profile', {
      legalBusinessName: 'DocDin HealthTech Pvt Ltd',
      gstin: '27AAACD1234E1Z5',
      billingAddress: 'Pune, Maharashtra',
      state: 'Maharashtra',
      stateCode: '27',
      email: 'billing@docdin.example',
      invoicePrefix: 'MC-INV',
    });
    expect(seller.status).toBe(200);

    const tax = await h.superAdmin.put('/platform/tax-config', {
      code: 'GST18',
      name: 'Standard GST 18%',
      gstEnabled: true,
      rateBps: 1800,
      sellerState: 'Maharashtra',
      sellerStateCode: '27',
      hsnSacCode: '998314',
      isDefault: true,
    });
    expect(tax.status).toBe(200);

    const pkg = await h.superAdmin.post('/platform/service-packages', {
      code: `ANNUAL_${randomUUID().slice(0, 6).toUpperCase()}`,
      name: 'Growth Annual Plan',
      baseAnnualFeePaise: 3_000_000,
      includedDoctors: 5,
      includedBranches: 1,
      includedStaff: 6,
      includedAppointments: 5000,
      includedMessages: 10000,
      includedStorageMb: 2048,
      whatsappAddonFeePaise: 500_000,
      calendarAddonFeePaise: 300_000,
      features: [{ featureKey: 'whatsapp', featureLabel: 'WhatsApp Automation', isEnabled: true }],
    });
    expect(pkg.status).toBe(201);
    pkgId = pkg.body.id;
  });

  it('creates a quotation, blocks conversion before acceptance, then converts ACCEPTED quotation into DRAFT contract', async () => {
    const q = await h.superAdmin.post('/platform/quotations', {
      tenantId: clinicA.id,
      packageId: pkgId,
      placeOfSupplyStateCode: '27',
      durationMonths: 12,
      discountPaise: 0,
      validUntil: '2028-12-31',
      terms: 'Annual upfront or installment payment. Manual approval required.',
      items: [{ description: 'Growth Annual Plan', itemKind: 'BASE_SERVICE', quantity: 1, unitPricePaise: 3_000_000 }],
    });
    expect(q.status).toBe(201);
    expect(q.body.quotationNumber).toMatch(/^MC-QTN-\d{4}-\d{6}$/);
    expect(q.body.taxAmountPaise).toBe(540_000);
    expect(q.body.totalPaise).toBe(3_540_000);
    quotationId = q.body.id;

    // Cannot convert DRAFT quotation directly
    const badConvert = await h.superAdmin.post(`/platform/quotations/${quotationId}/convert`, {
      startDate: '2027-01-01',
      authorizedRepresentative: 'Dr. Asha',
      contactEmail: 'asha@sunrise.example',
      contactPhone: '+919800000001',
    });
    expect(badConvert.status).toBe(409);

    expect((await h.superAdmin.patch(`/platform/quotations/${quotationId}/status`, { status: 'SENT' })).status).toBe(200);
    expect((await h.superAdmin.patch(`/platform/quotations/${quotationId}/status`, { status: 'ACCEPTED' })).status).toBe(200);

    const conv = await h.superAdmin.post(`/platform/quotations/${quotationId}/convert`, {
      startDate: '2027-01-01',
      authorizedRepresentative: 'Dr. Asha',
      contactEmail: 'asha@sunrise.example',
      contactPhone: '+919800000001',
      clinicAddress: 'Baner, Pune',
    });
    expect(conv.status).toBe(201);
    expect(conv.body.status).toBe('DRAFT'); // Never auto-activated!
    expect(conv.body.contractNumber).toMatch(/^MC-CON-\d{4}-\d{6}$/);
    expect(conv.body.cgstPaise).toBe(270_000); // Intra-state 27 == 27 -> split 9% + 9%
    expect(conv.body.sgstPaise).toBe(270_000);
    expect(conv.body.igstPaise).toBe(0);
    expect(conv.body.finalPayablePaise).toBe(3_540_000);
    contractId = conv.body.id;
    contractNumber = conv.body.contractNumber;
  });

  it('computes inter-state IGST on contracts for out-of-state clinics', async () => {
    const inter = await h.superAdmin.post('/platform/contracts', {
      tenantId: clinicB.id,
      clinicLegalName: 'Apex Heart Clinic',
      clinicAddress: 'Bengaluru, Karnataka',
      placeOfSupplyState: 'Karnataka',
      placeOfSupplyStateCode: '29',
      authorizedRepresentative: 'Dr. Rao',
      contactEmail: 'rao@apex.example',
      contactPhone: '+919800000002',
      startDate: '2027-01-01',
      durationMonths: 12,
      discountPaise: 500_000,
      items: [{ description: 'Enterprise Base', itemKind: 'BASE_SERVICE', quantity: 1, unitPricePaise: 2_500_000 }],
    });
    expect(inter.status).toBe(201);
    expect(inter.body.taxablePaise).toBe(2_000_000);
    expect(inter.body.cgstPaise).toBe(0);
    expect(inter.body.sgstPaise).toBe(0);
    expect(inter.body.igstPaise).toBe(360_000);
    expect(inter.body.finalPayablePaise).toBe(2_360_000);
  });

  it('enforces RBAC: doctors/receptionists cannot read clinic financials; clinic admins cannot touch platform or self-approve', async () => {
    expect((await doctorA.get('/clinic/contract')).status).toBe(403);
    expect((await receptionA.get('/clinic/contract')).status).toBe(403);
    expect((await doctorA.get('/clinic/invoices')).status).toBe(403);
    expect((await receptionA.get('/clinic/payments')).status).toBe(403);
    expect((await clinicA.admin.get('/platform/contracts')).status).toBe(403);
    expect((await clinicA.admin.post(`/platform/contracts/${contractId}/activate`, {})).status).toBe(403);
    expect((await clinicA.admin.get('/clinic/contract')).status).toBe(200);
    // Cross-tenant isolation: clinicB cannot download clinicA's contract PDF
    expect((await clinicB.admin.get(`/clinic/contract/${contractId}/pdf`)).status).toBe(404);
  });

  it('handles document magic-byte validation, clinic payment proof (never self-verifies), partial installments, and receipt PDFs', async () => {
    // Reject spoofed file body even with application/pdf Content-Type
    const fakeUpload = await request(h.app.getHttpServer())
      .post('/api/v1/clinic/contract/documents?kind=PAYMENT_PROOF&fileName=fake.pdf')
      .set('Authorization', `Bearer ${clinicA.admin.accessToken}`)
      .set('X-Clinic-Id', clinicA.id)
      .set('Content-Type', 'application/pdf')
      .send(Buffer.from('not-a-real-pdf-file'));
    expect(fakeUpload.status).toBe(400);

    // Accept valid PDF bytes
    const validUpload = await request(h.app.getHttpServer())
      .post(`/api/v1/clinic/contract/documents?kind=PAYMENT_PROOF&contractId=${contractId}&fileName=utr-proof.pdf`)
      .set('Authorization', `Bearer ${clinicA.admin.accessToken}`)
      .set('X-Clinic-Id', clinicA.id)
      .set('Content-Type', 'application/pdf')
      .send(Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n'));
    expect(validUpload.status).toBe(201);
    const docId = validUpload.body.id;

    // Cross-tenant cannot download clinicA's document
    expect((await clinicB.admin.get(`/clinic/contract-documents/${docId}`)).status).toBe(404);

    // Clinic admin submits payment proof #1 (₹10,000) — must stay PENDING_VERIFICATION and NOT activate contract
    const proof = await clinicA.admin.post('/clinic/payments/submit-proof', {
      amountPaise: 1_000_000,
      method: 'UPI',
      paymentDate: '2027-01-02',
      utrNumber: 'UTR123456789',
      proofDocumentId: docId,
      notes: 'First installment',
    });
    expect(proof.status).toBe(201);
    expect(proof.body.status).toBe('PENDING_VERIFICATION');
    paymentProofId = proof.body.id;

    // Verify contract is still DRAFT and no receipts exist yet
    const cCheck = await h.superAdmin.get(`/platform/contracts/${contractId}`);
    expect(cCheck.body.status).toBe('DRAFT');
    expect((await clinicA.admin.get('/clinic/receipts')).body).toHaveLength(0);

    // Super Admin verifies installment #1 -> receipt issued, balance drops to ₹25,400, contract STILL DRAFT
    const v1 = await h.superAdmin.post(`/platform/payments/${paymentProofId}/verify`, { notes: 'Confirmed in bank feed' });
    expect(v1.status).toBe(201);
    expect(v1.body.payment.status).toBe('VERIFIED');
    expect(v1.body.receipt.receiptNumber).toMatch(/^MC-RCP-\d{4}-\d{6}$/);
    expect(v1.body.balance.outstandingPaise).toBe(2_540_000);
    expect(v1.body.balance.paymentStatus).toBe('PARTIALLY_PAID');
    receipt1Id = v1.body.receipt.id;
    payment1Id = paymentProofId;

    const cAfterPay = await h.superAdmin.get(`/platform/contracts/${contractId}`);
    expect(cAfterPay.body.status).toBe('DRAFT'); // Verification NEVER auto-activates!

    // Download receipt PDF & verify magic bytes
    const rPdf = await request(h.app.getHttpServer())
      .get(`/api/v1/clinic/receipts/${receipt1Id}/pdf`)
      .set('Authorization', `Bearer ${clinicA.admin.accessToken}`)
      .set('X-Clinic-Id', clinicA.id)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(rPdf.status).toBe(200);
    expect((rPdf.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Manual approval & activation -> issues ClinicLicense with package limits
    expect((await h.superAdmin.post(`/platform/contracts/${contractId}/approve`, { reason: 'Legal approved' })).status).toBe(201);
    const act = await h.superAdmin.post(`/platform/contracts/${contractId}/activate`, { reason: 'Go-live approved' });
    expect(act.status).toBe(201);
    expect(act.body.status).toBe('ACTIVE');
    expect(act.body.licenseReference).toMatch(/^MC-LIC-\d{4}-\d{6}$/);

    // Clinic license limits are enforced by BillingService.limitsFor (branchLimit = 1)
    const licRes = await h.superAdmin.get(`/platform/licenses?tenantId=${clinicA.id}`);
    expect(licRes.status).toBe(200);
    expect(licRes.body).toHaveLength(1);
    licenseId = licRes.body[0].id;
    expect(licRes.body[0].branchLimit).toBe(1);

    // Creating branch 1 works; creating branch 2 is blocked by license limit!
    const b1 = await clinicA.admin.post('/clinic/branches', { name: 'Main Branch' });
    expect(b1.status).toBe(201);
    const b2 = await clinicA.admin.post('/clinic/branches', { name: 'Second Branch' });
    expect(b2.status).toBe(409);
  });

  it('supports partial refund validation and enforces refund <= verified payment amount', async () => {
    const over = await h.superAdmin.post(`/platform/payments/${payment1Id}/refund`, {
      amountPaise: 1_500_000,
      reason: 'Exceeds paid',
    });
    expect(over.status).toBe(409);

    const ref = await h.superAdmin.post(`/platform/payments/${payment1Id}/refund`, {
      amountPaise: 200_000,
      reason: 'Goodwill partial adjustment',
    });
    expect(ref.status).toBe(201);
    expect(ref.body.paymentStatus).toBe('PARTIALLY_REFUNDED');
  });

  it('verifies Razorpay webhook raw-body HMAC signature, deduplicates events, checks amount mismatch, and never auto-activates', async () => {
    // Seed a pending Razorpay order row in clinicB via owner DB handle so we can test the signed webhook end-to-end
    const cB = (await h.superAdmin.get(`/platform/contracts?tenantId=${clinicB.id}`)).body[0];
    const orderId = `order_test_${randomUUID().slice(0, 12)}`;
    const rzpPaymentId = `pay_test_${randomUUID().slice(0, 12)}`;
    await h.app.get(DbService).platform('00000000-0000-0000-0000-000000000000', (tx) =>
      tx.payment.create({
        data: {
          tenantId: clinicB.id,
          contractId: cB.id,
          channel: 'RAZORPAY',
          method: 'RAZORPAY_ONLINE',
          status: 'PENDING_VERIFICATION',
          amountPaise: 2_360_000n,
          paymentDate: new Date('2027-01-05T00:00:00.000Z'),
          razorpayOrderId: orderId,
        },
      }),
    );

    const badSig = await request(h.app.getHttpServer())
      .post('/api/v1/webhooks/razorpay')
      .set('x-razorpay-signature', 'deadbeef')
      .send({ event: 'payment.captured' });
    expect(badSig.status).toBe(403);

    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: rzpPaymentId, order_id: orderId, amount: 2_360_000 } } },
    });
    const goodSig = createHmac('sha256', WEBHOOK_SECRET).update(payload).digest('hex');

    // Amount mismatch check
    const mismatchPayload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: `${rzpPaymentId}_bad`, order_id: orderId, amount: 100 } } },
    });
    const mismatchSig = createHmac('sha256', WEBHOOK_SECRET).update(mismatchPayload).digest('hex');
    const mismatch = await request(h.app.getHttpServer())
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', mismatchSig)
      .set('x-razorpay-event-id', `evt_mismatch_${orderId}`)
      .send(mismatchPayload);
    expect(mismatch.status).toBe(409);

    // Valid webhook processes & creates receipt
    const ok = await request(h.app.getHttpServer())
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', goodSig)
      .set('x-razorpay-event-id', `evt_ok_${orderId}`)
      .send(payload);
    expect(ok.status).toBe(200);
    expect(ok.body.processed).toBe(true);
    expect(ok.body.duplicate).toBe(false);

    // Duplicate delivery is safely ignored
    const dup = await request(h.app.getHttpServer())
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', goodSig)
      .set('x-razorpay-event-id', `evt_ok_${orderId}`)
      .send(payload);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);

    // Contract B STILL DRAFT — Razorpay payment NEVER auto-activates!
    const cBAfter = await h.superAdmin.get(`/platform/contracts/${cB.id}`);
    expect(cBAfter.body.status).toBe('DRAFT');
  });

  it('issues immutable invoices, credit notes, PDFs, and enforces immutability triggers', async () => {
    const inv = await h.superAdmin.post('/platform/invoices', {
      contractId,
      kind: 'ANNUAL_SERVICE',
      invoiceDate: '2027-01-01',
    });
    expect(inv.status).toBe(201);
    expect(inv.body.invoiceNumber).toMatch(/^MC-INV-\d{4}-\d{6}$/);
    expect(inv.body.totalPayablePaise).toBe(3_540_000);
    invoiceId = inv.body.id;

    // Cross-tenant cannot download invoice PDF
    expect((await clinicB.admin.get(`/clinic/invoices/${invoiceId}/pdf`)).status).toBe(404);

    // Credit note cannot exceed invoice total
    expect((await h.superAdmin.post('/platform/credit-notes', {
      contractId,
      invoiceId,
      amountPaise: 5_000_000,
      reason: 'Too large',
    })).status).toBe(409);

    const cn = await h.superAdmin.post('/platform/credit-notes', {
      contractId,
      invoiceId,
      amountPaise: 140_000,
      taxAmountPaise: 0,
      reason: 'Onboarding fee waiver',
    });
    expect(cn.status).toBe(201);
    expect(cn.body.creditNoteNumber).toMatch(/^MC-CRN-\d{4}-\d{6}$/);

    // Immutability check: DB rejects modifying contract_number
    await expect(
      h.app.get(DbService).platform('00000000-0000-0000-0000-000000000000', (tx) =>
        tx.clinicContract.update({ where: { id: contractId }, data: { contractNumber: 'TAMPERED' } }),
      ),
    ).rejects.toThrow(/immutable/);

    // Download invoice PDF
    const iPdf = await request(h.app.getHttpServer())
      .get(`/api/v1/clinic/invoices/${invoiceId}/pdf`)
      .set('Authorization', `Bearer ${clinicA.admin.accessToken}`)
      .set('X-Clinic-Id', clinicA.id)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(iPdf.status).toBe(200);
    expect((iPdf.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('runs expiry monitoring worker with deduplicated reminders and NEVER auto-suspends', async () => {
    // 30 days before 2027-12-31 => 2027-12-01
    const tick1 = await runContractWorkerTick(h.app.get(DbService), new Date('2027-12-01T10:00:00.000Z'));
    expect(tick1.markedExpiringSoon).toBeGreaterThanOrEqual(1);
    expect(tick1.remindersLogged).toBeGreaterThanOrEqual(2); // 60d + 30d windows

    // Second run on the same day must be idempotent (0 duplicate reminders)
    const tick2 = await runContractWorkerTick(h.app.get(DbService), new Date('2027-12-01T12:00:00.000Z'));
    expect(tick2.remindersLogged).toBe(0);

    // Past end date => EXPIRED, NOT SUSPENDED!
    const tick3 = await runContractWorkerTick(h.app.get(DbService), new Date('2028-01-05T10:00:00.000Z'));
    expect(tick3.markedExpired).toBeGreaterThanOrEqual(1);

    const cAfter = await h.superAdmin.get(`/platform/contracts/${contractId}`);
    expect(cAfter.body.status).toBe('EXPIRED');
    const lAfter = await h.superAdmin.get(`/platform/licenses/${licenseId}`);
    expect(lAfter.body.status).toBe('EXPIRED');
    expect(lAfter.body.status).not.toBe('SUSPENDED');
  });

  it('requires manual Super Admin reason to suspend/reactivate license and handles contract renewal workflow', async () => {
    expect((await h.superAdmin.post(`/platform/licenses/${licenseId}/suspend`, {})).status).toBe(400);
    const sus = await h.superAdmin.post(`/platform/licenses/${licenseId}/suspend`, { reason: 'Overdue balance after grace period' });
    expect(sus.status).toBe(201);
    expect(sus.body.status).toBe('SUSPENDED');

    const reac = await h.superAdmin.post(`/platform/licenses/${licenseId}/reactivate`, { reason: 'Payment received & reviewed' });
    expect(reac.status).toBe(201);
    expect(reac.body.status).toBe('ACTIVE');

    // Clinic submits renewal request
    const renReq = await clinicA.admin.post('/clinic/contract/renewal-request', {
      requestedDurationM: 12,
      notes: 'Please renew for 2028',
    });
    expect(renReq.status).toBe(201);
    expect(renReq.body.status).toBe('PENDING');

    const renewalsList = await h.superAdmin.get('/platform/renewals');
    expect(renewalsList.status).toBe(200);
    expect(renewalsList.body.requests.length).toBeGreaterThanOrEqual(1);

    const renewed = await h.superAdmin.post(`/platform/contracts/${contractId}/renew`, {
      startDate: '2028-01-01',
      durationMonths: 12,
      discountPaise: 0,
    });
    expect(renewed.status).toBe(201);
    expect(renewed.body.previousContractId).toBe(contractId);
    renewedContractId = renewed.body.id;

    const oldC = await h.superAdmin.get(`/platform/contracts/${contractId}`);
    expect(oldC.body.status).toBe('RENEWED');
    expect(renewedContractId).toBeTruthy();
  });

  it('separates Contract Value, Invoiced, Collected, and Outstanding in financial reports and exports CSV', async () => {
    const rev = await h.superAdmin.get('/platform/reports/revenue');
    expect(rev.status).toBe(200);
    expect(rev.body.contractValuePaise).toBeGreaterThan(0);
    expect(rev.body.invoicedPaise).toBeGreaterThan(0);
    expect(rev.body.netCollectedPaise).toBeGreaterThan(0);
    expect(rev.body.disclaimer).toContain('CA');
    expect(contractNumber).toMatch(/^MC-CON-/);

    const csvRes = await h.superAdmin.get('/platform/reports/revenue?format=csv');
    expect(csvRes.status).toBe(200);
    expect(csvRes.text ?? JSON.stringify(csvRes.body)).toContain('Contract Value');
    expect((await h.superAdmin.get('/platform/reports/outstanding')).status).toBe(200);
    expect((await h.superAdmin.get('/platform/reports/payments')).status).toBe(200);
    expect((await h.superAdmin.get('/platform/contract-audit-logs')).status).toBe(200);
  });
});
