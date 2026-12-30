import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake, type PageQuery } from '../../common/pagination.js';
import { normalizeValidPhone } from '../../common/validators.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import type { TenantCipher } from '../../crypto/tenant-cipher.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { PatientAccessAction } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { OCCUPYING } from '../scheduling/rules.js';
import { toDate, toDay } from '../scheduling/time.js';
import { compareConsentNewestFirst, consentScopeIds, currentConsents } from './consent.js';
import { normalizeWhatsappPhone } from '../whatsapp/whatsapp.security.js';
import type {
  CreatePatientDto, FamilyRelationship, MergePatientDto, PatientAppointmentBucket, PatientAppointmentsQuery, PatientQuery,
  PatientSearchQuery, RecordConsentDto, UpdatePatientDto, VerifyPatientDto,
} from './privacy.dto.js';

export function normalizePersonName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

const PHONE = 'patients.phone_encrypted';
const WA_BODY = 'whatsapp_messages.body_encrypted';
type PatientRow = Prisma.PatientGetPayload<object>;

async function lockTenantPhone(tx: Tx, tenantId: string, phoneIndex: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${phoneIndex}`}, 0))`;
}

function last4Of(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** Patient identity and consent. Every read and write leaves an entry in patient_access_logs. */
@Injectable()
export class PatientsService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

  async list(ctx: ClinicContext, q: PatientQuery) {
    const cipher = await this.crypto.forTenant(ctx);
    const where: Prisma.PatientWhereInput = {
      tenantId: ctx.tenantId,
      erasedAt: null,
      mergedIntoId: null,
      isActive: q.isActive,
      registrationSource: q.registrationSource,
      isVerified: q.isVerified,
      fullName: q.search ? { contains: q.search.trim(), mode: 'insensitive' } : undefined,
      phoneIndex: q.phone ? cipher.lookup(PHONE, q.phone) : undefined,
    };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.patient.count({ where });
      const rows = await tx.patient.findMany({ where, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], ...toSkipTake(q) });
      const statsMap = new Map<string, { totalAppointments: number; lastAppointmentAt: Date | null }>();
      if (rows.length > 0) {
        const scopeWhere = await appointmentScopeOf(tx, ctx);
        const grouped = await tx.appointment.groupBy({
          by: ['patientId'],
          where: {
            AND: [
              { tenantId: ctx.tenantId, patientId: { in: rows.map((r) => r.id) } },
              scopeWhere,
            ],
          },
          _count: { _all: true },
          _max: { startsAt: true },
        });
        for (const g of grouped) {
          statsMap.set(g.patientId, {
            totalAppointments: g._count._all,
            lastAppointmentAt: g._max.startsAt ?? null,
          });
        }
        await this.log(tx, ctx, 'LIST', ...rows.map((r) => r.id));
      }
      // Lists show the last digits only; opening one patient shows the number and is logged as such.
      return toPage(
        rows.map((r) => {
          const stats = statsMap.get(r.id);
          return {
            ...toPatient(r, cipher, true),
            totalAppointments: stats?.totalAppointments ?? 0,
            lastAppointmentAt: stats?.lastAppointmentAt ?? null,
          };
        }),
        total,
        q,
      );
    });
  }

  async search(ctx: ClinicContext, q: PatientSearchQuery) {
    const term = q.q?.trim() ?? '';
    const normalizedPhone = term ? normalizeValidPhone(term) : null;
    if (!normalizedPhone && term.length < 2) return { items: [] };
    const cipher = await this.crypto.forTenant(ctx);
    const where: Prisma.PatientWhereInput = {
      tenantId: ctx.tenantId,
      erasedAt: null,
      mergedIntoId: null,
      ...(normalizedPhone
        ? { phoneIndex: cipher.lookup(PHONE, normalizedPhone) }
        : { fullName: { contains: term, mode: 'insensitive' } }),
    };
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.patient.findMany({
        where,
        orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
        take: q.limit,
      });
      if (rows.length > 0) await this.log(tx, ctx, 'LIST', ...rows.map((r) => r.id));
      return {
        items: rows.map((r) => ({
          id: r.id,
          fullName: r.fullName,
          phone: maskPhone(decryptPhone(r, cipher)),
          isActive: r.isActive,
          isMinor: r.isMinor,
          createdAt: r.createdAt,
        })),
      };
    });
  }

  async create(ctx: ClinicContext, dto: CreatePatientDto) {
    const cipher = await this.crypto.forTenant(ctx);
    const id = randomUUID();
    const phoneFields = phoneData(cipher, id, dto.phone);
    const verified = dto.isVerified ?? true;
    return this.db.tenant(ctx, async (tx) => {
      if (phoneFields.phoneIndex && !dto.allowDuplicatePhone) {
        await lockTenantPhone(tx, ctx.tenantId, phoneFields.phoneIndex);
        const matches = await tx.patient.findMany({
          where: {
            tenantId: ctx.tenantId,
            phoneIndex: phoneFields.phoneIndex,
            erasedAt: null,
            mergedIntoId: null,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: 5,
        });
        if (matches.length > 0) {
          throw AppError.conflict('DUPLICATE_PHONE', 'A patient with this phone number already exists.', {
            matches: matches.map((m) => ({
              id: m.id,
              fullName: m.fullName,
              phone: maskPhone(m.phoneLast4 ?? decryptPhone(m, cipher)),
            })),
          });
        }
      }
      const now = new Date();
      const row = await tx.patient.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          fullName: dto.fullName,
          isMinor: dto.isMinor,
          registrationSource: 'MANUAL',
          isVerified: verified,
          verifiedAt: verified ? now : null,
          verifiedBy: verified ? ctx.membershipId : null,
          internalNotes: dto.internalNotes ?? null,
          ...profileData(dto),
          ...phoneFields,
        },
      });
      await this.log(tx, ctx, 'CREATE', id);
      return { ...toPatient(row, cipher), consents: [] };
    });
  }

  /**
   * Lists all active, non-erased, non-merged patient records linked to a blind-indexed phone number
   * inside one clinic tenant. Never merges records or decrypts phone numbers.
   */
  async listByPhoneIndex(tx: Tx, tenantId: string, phoneIndex: string) {
    return tx.patient.findMany({
      where: {
        tenantId,
        phoneIndex,
        erasedAt: null,
        isActive: true,
        mergedIntoId: null,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        fullName: true,
        familyRelationship: true,
        contactOwnerPatientId: true,
        dateOfBirth: true,
        isVerified: true,
        preferredLanguage: true,
        registrationSource: true,
        createdAt: true,
      },
    });
  }

  /** Finds active patients sharing a blind-indexed phone number with the same normalized full name. */
  async findMatchingPatientsByPhoneAndName(tx: Tx, tenantId: string, phoneIndex: string, fullName: string) {
    const target = normalizePersonName(fullName);
    const all = await this.listByPhoneIndex(tx, tenantId, phoneIndex);
    return all.filter((p) => normalizePersonName(p.fullName) === target);
  }

  /**
   * Creates a separate family-member patient record securely sharing a blind-indexed WhatsApp phone number.
   * Never overwrites another patient's identity and never merges family members into one profile.
   */
  async createFamilyMemberFromWhatsapp(params: {
    tx: Tx;
    tenantId: string;
    cipher: TenantCipher;
    fromPhone: string;
    phoneIndex: string;
    fullName: string;
    familyRelationship: FamilyRelationship;
    dateOfBirth?: string | null;
    contactOwnerPatientId?: string | null;
  }): Promise<{ patientId: string; fullName: string; created: boolean }> {
    const normalizedPhone = normalizeWhatsappPhone(params.fromPhone);
    if (!normalizedPhone) {
      throw AppError.badRequest('INVALID_PHONE', 'A valid phone number is required to register a patient.');
    }
    const cleanName = params.fullName.replace(/\s+/g, ' ').trim();
    if (cleanName.length < 2 || cleanName.length > 160) {
      throw AppError.badRequest('INVALID_NAME', 'A valid patient name is required (2–160 characters).');
    }

    await lockTenantPhone(params.tx, params.tenantId, params.phoneIndex);

    const newId = randomUUID();
    await params.tx.patient.create({
      data: {
        id: newId,
        tenantId: params.tenantId,
        fullName: cleanName,
        phoneEncrypted: params.cipher.encrypt(PHONE, newId, normalizedPhone),
        phoneIndex: params.phoneIndex,
        phoneLast4: last4Of(normalizedPhone),
        registrationSource: 'WHATSAPP',
        familyRelationship: params.familyRelationship,
        contactOwnerPatientId: params.contactOwnerPatientId ?? null,
        dateOfBirth: params.dateOfBirth ? toDate(params.dateOfBirth) : null,
        isVerified: false,
        verifiedAt: null,
        verifiedBy: null,
        isActive: true,
      },
    });
    await params.tx.patientAccessLog.create({
      data: {
        tenantId: params.tenantId,
        patientId: newId,
        membershipId: null,
        action: 'CREATE',
      },
    });
    return { patientId: newId, fullName: cleanName, created: true };
  }

  /**
   * Automatic, race-safe patient registration or reuse for WhatsApp self-service booking.
   * Uses a tenant-scoped advisory lock keyed on (tenantId, phoneIndex) so concurrent bookings
   * from the same number never create duplicates, while keeping clinics isolated and never
   * overwriting an existing patient's name, verification status, or registration source.
   */
  async findOrCreateFromWhatsapp(params: {
    tx: Tx;
    tenantId: string;
    cipher: TenantCipher;
    fromPhone: string;
    phoneIndex: string;
    fullName: string;
  }): Promise<{ patientId: string; fullName: string; created: boolean }> {
    const normalizedPhone = normalizeWhatsappPhone(params.fromPhone);
    if (!normalizedPhone) {
      throw AppError.badRequest('INVALID_PHONE', 'A valid phone number is required to register a patient.');
    }
    const cleanName = params.fullName.replace(/\s+/g, ' ').trim();
    if (cleanName.length < 2 || cleanName.length > 160) {
      throw AppError.badRequest('INVALID_NAME', 'A valid patient name is required (2–160 characters).');
    }

    await lockTenantPhone(params.tx, params.tenantId, params.phoneIndex);

    const existing = await params.tx.patient.findFirst({
      where: {
        tenantId: params.tenantId,
        phoneIndex: params.phoneIndex,
        erasedAt: null,
        isActive: true,
        mergedIntoId: null,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: { id: true, fullName: true },
    });
    if (existing) {
      return { patientId: existing.id, fullName: existing.fullName, created: false };
    }

    const newId = randomUUID();
    await params.tx.patient.create({
      data: {
        id: newId,
        tenantId: params.tenantId,
        fullName: cleanName,
        phoneEncrypted: params.cipher.encrypt(PHONE, newId, normalizedPhone),
        phoneIndex: params.phoneIndex,
        phoneLast4: last4Of(normalizedPhone),
        registrationSource: 'WHATSAPP',
        isVerified: false,
        verifiedAt: null,
        verifiedBy: null,
        isActive: true,
      },
    });
    await params.tx.patientAccessLog.create({
      data: {
        tenantId: params.tenantId,
        patientId: newId,
        membershipId: null,
        action: 'CREATE',
      },
    });
    return { patientId: newId, fullName: cleanName, created: true };
  }

  async verify(ctx: ClinicContext, id: string, dto: VerifyPatientDto) {
    const verified = dto.verified ?? true;
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await this.findActive(tx, ctx, id);
      const row = await tx.patient.update({
        where: { id, tenantId: ctx.tenantId },
        data: {
          isVerified: verified,
          verifiedAt: verified ? new Date() : null,
          verifiedBy: verified ? ctx.membershipId : null,
        },
      });
      await this.log(tx, ctx, 'UPDATE', id);
      await this.audit.record(tx, ctx, {
        action: verified ? 'patient.verified' : 'patient.unverified',
        entityType: 'patient',
        entityId: id,
        tenantId: ctx.tenantId,
      });
      const verifiedByName = verified ? ctx.name : null;
      return { ...toPatient(row, cipher), verifiedByName, consents: await currentConsents(tx, ctx.tenantId, id) };
    });
  }

  async get(ctx: ClinicContext, id: string) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const row = await this.find(tx, ctx, id);
      const mergedFrom = await tx.patient.findMany({
        where: { tenantId: ctx.tenantId, mergedIntoId: id },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      const scopeWhere = await appointmentScopeOf(tx, ctx);
      const now = new Date();
      const [statusGroups, lastAppt, upcomingCount, noticeExists, verifier, sharedPhonePatients] = await Promise.all([
        tx.appointment.groupBy({
          by: ['status'],
          where: { AND: [{ tenantId: ctx.tenantId, patientId: id }, scopeWhere] },
          _count: { _all: true },
        }),
        tx.appointment.findFirst({
          where: { AND: [{ tenantId: ctx.tenantId, patientId: id }, scopeWhere] },
          orderBy: { startsAt: 'desc' },
          select: { startsAt: true },
        }),
        tx.appointment.count({
          where: { AND: [{ tenantId: ctx.tenantId, patientId: id, status: { in: OCCUPYING }, endsAt: { gt: now } }, scopeWhere] },
        }),
        tx.privacyNotice.findFirst({ where: { tenantId: ctx.tenantId }, select: { id: true } }),
        row.verifiedBy
          ? tx.membership.findFirst({ where: { id: row.verifiedBy, tenantId: ctx.tenantId }, select: { displayName: true } })
          : Promise.resolve(null),
        row.phoneIndex
          ? tx.patient.findMany({
              where: {
                tenantId: ctx.tenantId,
                phoneIndex: row.phoneIndex,
                id: { not: id },
                erasedAt: null,
                isActive: true,
                mergedIntoId: null,
              },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                fullName: true,
                familyRelationship: true,
                isVerified: true,
                registrationSource: true,
              },
            })
          : Promise.resolve([]),
      ]);
      const byStatus = new Map(statusGroups.map((g) => [g.status, g._count._all]));
      const totalAppointments = [...byStatus.values()].reduce((acc, n) => acc + n, 0);
      await this.log(tx, ctx, 'VIEW', id);
      return {
        ...toPatient(row, cipher),
        verifiedByName: verifier?.displayName ?? null,
        mergedFromIds: mergedFrom.map((m) => m.id),
        sharedPhonePatients,
        hasPublishedPrivacyNotice: Boolean(noticeExists),
        appointmentStats: {
          total: totalAppointments,
          upcoming: upcomingCount,
          pendingApproval: byStatus.get('PENDING_APPROVAL') ?? 0,
          completed: byStatus.get('COMPLETED') ?? 0,
          cancelled: (byStatus.get('CANCELLED') ?? 0) + (byStatus.get('REJECTED') ?? 0) + (byStatus.get('EXPIRED') ?? 0),
          noShow: byStatus.get('NO_SHOW') ?? 0,
          lastAppointmentAt: lastAppt?.startsAt ?? null,
        },
        consents: await currentConsents(tx, ctx.tenantId, id),
      };
    });
  }

  async communications(ctx: ClinicContext, id: string, q: PageQuery) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      const patientIds = await consentScopeIds(tx, ctx.tenantId, id);
      const [waTotal, waRows, deliveryRows] = await Promise.all([
        tx.whatsappMessage.count({ where: { tenantId: ctx.tenantId, patientId: { in: patientIds } } }),
        tx.whatsappMessage.findMany({
          where: { tenantId: ctx.tenantId, patientId: { in: patientIds } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          ...toSkipTake(q),
          select: {
            id: true,
            conversationId: true,
            direction: true,
            messageType: true,
            templateName: true,
            phoneLast4: true,
            summary: true,
            bodyEncrypted: true,
            senderMembershipId: true,
            status: true,
            errorMessage: true,
            createdAt: true,
          },
        }),
        tx.notificationDelivery.findMany({
          where: { tenantId: ctx.tenantId, patientId: { in: patientIds } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 25,
          select: {
            id: true,
            channel: true,
            eventType: true,
            template: { select: { code: true } },
            status: true,
            failureReason: true,
            recipientMasked: true,
            sentAt: true,
            deliveredAt: true,
            readAt: true,
            createdAt: true,
          },
        }),
      ]);
      const senderIds = waRows.flatMap((r) => (r.senderMembershipId ? [r.senderMembershipId] : []));
      const senders = senderIds.length > 0
        ? await tx.membership.findMany({ where: { tenantId: ctx.tenantId, id: { in: senderIds } }, select: { id: true, displayName: true } })
        : [];
      const senderMap = new Map(senders.map((s) => [s.id, s.displayName]));
      await this.log(tx, ctx, 'VIEW', id);
      return {
        whatsapp: toPage(
          waRows.map((r) => ({
            id: r.id,
            conversationId: r.conversationId,
            direction: r.direction,
            messageType: r.messageType,
            templateName: r.templateName,
            phoneLast4: r.phoneLast4,
            summary: r.summary,
            body: r.bodyEncrypted ? safeDecrypt(cipher, WA_BODY, r.id, r.bodyEncrypted) : null,
            senderName: r.senderMembershipId ? (senderMap.get(r.senderMembershipId) ?? 'Staff') : null,
            status: r.status,
            errorMessage: r.errorMessage,
            createdAt: r.createdAt,
          })),
          waTotal,
          q,
        ),
        notifications: deliveryRows.map(({ template, recipientMasked, ...d }) => ({
          ...d,
          templateCode: template?.code ?? null,
          recipientLast4: recipientMasked ? recipientMasked.slice(-4) : null,
        })),
      };
    });
  }

  async update(ctx: ClinicContext, id: string, dto: UpdatePatientDto) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await this.findActive(tx, ctx, id);
      const row = await tx.patient.update({
        where: { id, tenantId: ctx.tenantId },
        data: {
          fullName: dto.fullName,
          isMinor: dto.isMinor,
          isActive: dto.isActive,
          internalNotes: dto.internalNotes,
          ...profileData(dto),
          ...phoneData(cipher, id, dto.phone),
        },
      });
      await this.log(tx, ctx, 'UPDATE', id);
      return { ...toPatient(row, cipher), consents: await currentConsents(tx, ctx.tenantId, id) };
    });
  }

  appointments(ctx: ClinicContext, id: string, q: PatientAppointmentsQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      const scopeWhere = await appointmentScopeOf(tx, ctx);
      const { where: bucketWhere, orderBy } = bucketFilter(q.bucket, new Date());
      const where: Prisma.AppointmentWhereInput = {
        AND: [{ tenantId: ctx.tenantId, patientId: id }, scopeWhere, bucketWhere],
      };
      const total = await tx.appointment.count({ where });
      const rows = await tx.appointment.findMany({
        where,
        orderBy,
        ...toSkipTake(q),
        select: {
          id: true,
          appointmentNumber: true,
          status: true,
          source: true,
          appointmentType: true,
          startsAt: true,
          endsAt: true,
          createdAt: true,
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          branch: { select: { id: true, name: true } },
        },
      });
      await this.log(tx, ctx, 'VIEW', id);
      return toPage(
        rows.map((r) => ({
          id: r.id,
          appointmentNumber: r.appointmentNumber,
          status: r.status,
          source: r.source,
          appointmentType: r.appointmentType,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
          branch: { id: r.branch.id, name: r.branch.name },
          createdAt: r.createdAt,
        })),
        total,
        q,
      );
    });
  }

  async merge(ctx: ClinicContext, sourceId: string, dto: MergePatientDto) {
    const { targetPatientId, reason } = dto;
    if (sourceId.toLowerCase() === targetPatientId.toLowerCase()) {
      throw AppError.conflict('SAME_PATIENT', 'Cannot merge a patient record into itself.');
    }
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const [firstId, secondId] = [sourceId, targetPatientId].sort();
      // Lock both rows in deterministic UUID order so concurrent opposing merges cannot deadlock.
      await tx.$queryRaw`
        SELECT id FROM patients
        WHERE tenant_id = ${ctx.tenantId}::uuid AND id IN (${firstId}::uuid, ${secondId}::uuid)
        ORDER BY id
        FOR UPDATE`;
      const [source, target] = await Promise.all([
        this.find(tx, ctx, sourceId),
        this.find(tx, ctx, targetPatientId),
      ]);
      if (source.erasedAt || target.erasedAt) {
        throw AppError.conflict('PATIENT_ERASED', 'Cannot merge an erased patient record.');
      }
      if (source.mergedIntoId || target.mergedIntoId) {
        throw AppError.conflict('PATIENT_MERGED', 'A patient record that has already been merged cannot be merged again.');
      }
      const alreadyAbsorbed = await tx.patient.findFirst({
        where: { tenantId: ctx.tenantId, mergedIntoId: sourceId },
        select: { id: true },
      });
      if (alreadyAbsorbed) {
        throw AppError.conflict('PATIENT_MERGED', 'A patient record that already has merged records cannot be merged into another record.');
      }
      const openErasure = await tx.erasureRequest.findFirst({
        where: { tenantId: ctx.tenantId, patientId: { in: [sourceId, targetPatientId] }, status: 'REQUESTED' },
        select: { id: true },
      });
      if (openErasure) {
        throw AppError.conflict('ERASURE_PENDING', 'Resolve the open erasure request before merging these patient records.');
      }

      const { count: movedAppointments } = await tx.appointment.updateMany({
        where: { tenantId: ctx.tenantId, patientId: sourceId },
        data: { patientId: targetPatientId },
      });
      await tx.patient.update({
        where: { id: sourceId, tenantId: ctx.tenantId },
        data: { isActive: false, mergedIntoId: targetPatientId },
      });
      await this.log(tx, ctx, 'MERGE', sourceId, targetPatientId);
      await this.audit.record(tx, ctx, {
        action: 'patient.merged',
        entityType: 'patient',
        entityId: targetPatientId,
        tenantId: ctx.tenantId,
        metadata: { sourcePatientId: sourceId, targetPatientId, reason, movedAppointments },
      });
      const mergedFrom = await tx.patient.findMany({
        where: { tenantId: ctx.tenantId, mergedIntoId: targetPatientId },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      return {
        sourcePatientId: sourceId,
        targetPatientId,
        movedAppointments,
        target: {
          ...toPatient(target, cipher),
          mergedFromIds: mergedFrom.map((m) => m.id),
          consents: await currentConsents(tx, ctx.tenantId, targetPatientId),
        },
      };
    });
  }

  recordConsent(ctx: ClinicContext, id: string, dto: RecordConsentDto) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const patient = await this.findActive(tx, ctx, id);
      if (dto.givenBy === 'GUARDIAN' && !dto.guardianName) {
        throw AppError.badRequest('GUARDIAN_REQUIRED', "Enter the parent's or guardian's name.");
      }
      if (dto.action === 'GRANTED') {
        if (patient.isMinor && dto.givenBy !== 'GUARDIAN') {
          throw AppError.badRequest('GUARDIAN_REQUIRED', 'Consent for a minor has to come from a parent or guardian.');
        }
        if (!dto.noticeId || !(await tx.privacyNotice.findFirst({ where: { id: dto.noticeId, tenantId }, select: { id: true } }))) {
          throw AppError.badRequest('NOTICE_REQUIRED', 'Choose the privacy notice that was shown to the patient.');
        }
      }
      await tx.consentRecord.create({
        data: {
          tenantId, patientId: id, purpose: dto.purpose, action: dto.action, method: dto.method, givenBy: dto.givenBy,
          noticeId: dto.noticeId, guardianName: dto.givenBy === 'GUARDIAN' ? dto.guardianName : null, recordedBy: ctx.membershipId,
        },
      });
      await this.log(tx, ctx, 'UPDATE', id);
      return currentConsents(tx, tenantId, id);
    });
  }

  consentHistory(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      await this.log(tx, ctx, 'VIEW', id);
      return this.consents(tx, ctx, id);
    });
  }

  /** Everything held about one patient, for an access request. */
  async export(ctx: ClinicContext, id: string) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const row = await this.find(tx, ctx, id);
      const appointments = await tx.appointment.findMany({
        where: { tenantId: ctx.tenantId, patientId: id }, orderBy: { startsAt: 'asc' },
        select: { startsAt: true, endsAt: true, status: true, branch: { select: { name: true } } },
      });
      await this.log(tx, ctx, 'EXPORT', id);
      return {
        exportedAt: new Date(), patient: toPatient(row, cipher), consents: await this.consents(tx, ctx, id),
        appointments: appointments.map(({ branch, ...a }) => ({ ...a, branch: branch.name })),
      };
    });
  }

  accessLog(ctx: ClinicContext, id: string, q: PageQuery) {
    const where = { tenantId: ctx.tenantId, patientId: id };
    return this.db.tenant(ctx, async (tx) => {
      await this.find(tx, ctx, id);
      const total = await tx.patientAccessLog.count({ where });
      const rows = await tx.patientAccessLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...toSkipTake(q) });
      const staff = await tx.membership.findMany({
        where: { tenantId: ctx.tenantId, id: { in: rows.flatMap((r) => r.membershipId ?? []) } }, select: { id: true, displayName: true },
      });
      const names = new Map(staff.map((s) => [s.id, s.displayName]));
      return toPage(rows.map((r) => ({
        id: r.id, action: r.action, ip: r.ip, createdAt: r.createdAt, by: r.membershipId ? names.get(r.membershipId) : 'Retention job',
      })), total, q);
    });
  }

  requestErasure(ctx: ClinicContext, id: string) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      // Locked: two requests at once must not both pass the check below.
      await tx.$queryRaw`SELECT id FROM patients WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
      await this.findActive(tx, ctx, id);
      if (await tx.erasureRequest.findFirst({ where: { tenantId, patientId: id, status: 'REQUESTED' }, select: { id: true } })) {
        throw AppError.conflict('ERASURE_PENDING', 'An erasure request for this patient is already open.');
      }
      const request = await tx.erasureRequest.create({ data: { tenantId, patientId: id, requestedBy: ctx.membershipId } });
      await this.audit.record(tx, ctx, { action: 'patient.erasure_requested', entityType: 'patient', entityId: id, tenantId });
      return { id: request.id, status: request.status, createdAt: request.createdAt };
    });
  }

  private async consents(tx: Tx, ctx: ClinicContext, patientId: string) {
    const patientIds = await consentScopeIds(tx, ctx.tenantId, patientId);
    const rows = await tx.consentRecord.findMany({
      where: { tenantId: ctx.tenantId, patientId: { in: patientIds } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        purpose: true, action: true, method: true, givenBy: true, guardianName: true, createdAt: true,
        notice: { select: { id: true, language: true, version: true } },
      },
    });
    return rows.sort(compareConsentNewestFirst).map((r) => ({
      purpose: r.purpose, action: r.action, method: r.method, givenBy: r.givenBy, guardianName: r.guardianName,
      createdAt: r.createdAt, notice: r.notice,
    }));
  }

  private async find(tx: Tx, ctx: ClinicContext, id: string): Promise<PatientRow> {
    const row = await tx.patient.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!row) throw AppError.notFound('Patient');
    return row;
  }

  private async findActive(tx: Tx, ctx: ClinicContext, id: string): Promise<PatientRow> {
    const row = await this.find(tx, ctx, id);
    if (row.erasedAt) throw AppError.conflict('PATIENT_ERASED', 'The data of this patient was erased.');
    if (row.mergedIntoId) throw AppError.conflict('PATIENT_MERGED', 'This patient record was merged into another record.');
    return row;
  }

  private async log(tx: Tx, ctx: ClinicContext, action: PatientAccessAction, ...patientIds: string[]): Promise<void> {
    await tx.patientAccessLog.createMany({
      data: patientIds.map((patientId) => ({
        tenantId: ctx.tenantId, patientId, membershipId: ctx.membershipId, action, ip: ctx.ip, requestId: ctx.requestId,
      })),
    });
  }
}

/** Matches scheduling/visibility.ts: admins see all; branch-assigned receptionists are branch-scoped; doctors see only their own. */
async function appointmentScopeOf(tx: Tx, ctx: ClinicContext): Promise<Prisma.AppointmentWhereInput> {
  const { tenantId, membershipId, permissions } = ctx;
  if (permissions.includes('doctor:manage')) return {};
  if (!permissions.includes('appointment:read-all')) return { doctorProfile: { membershipId } };
  const own = await tx.membershipBranch.findMany({ where: { tenantId, membershipId }, select: { branchId: true } });
  if (own.length === 0) return {};
  const branchIds = own.map((b) => b.branchId);
  return { OR: [{ doctorProfile: { membershipId } }, { branchId: { in: branchIds } }] };
}

function bucketFilter(
  bucket: PatientAppointmentBucket,
  now: Date,
): { where: Prisma.AppointmentWhereInput; orderBy: Prisma.AppointmentOrderByWithRelationInput[] } {
  switch (bucket) {
    case 'upcoming':
      return {
        where: { status: { in: OCCUPYING }, endsAt: { gt: now } },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      };
    case 'cancelled':
      return {
        where: { status: { in: ['CANCELLED', 'REJECTED', 'EXPIRED'] } },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      };
    case 'history':
      return {
        where: {
          OR: [
            { status: { in: ['COMPLETED', 'NO_SHOW'] } },
            { status: { in: OCCUPYING }, endsAt: { lte: now } },
          ],
        },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      };
    case 'all':
      return {
        where: {},
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      };
  }
}

const safeDecrypt = (cipher: TenantCipher, col: Parameters<TenantCipher['decrypt']>[0], id: string, value: Uint8Array): string | null => {
  try {
    return cipher.decrypt(col, id, value);
  } catch {
    return null;
  }
};

const decryptPhone = (row: PatientRow, cipher: TenantCipher): string | null =>
  row.phoneEncrypted ? cipher.decrypt(PHONE, row.id, row.phoneEncrypted) : null;

const maskPhone = (phone: string | null): string | null => (phone ? `••••${phone.slice(-4)}` : null);

function profileData(dto: Pick<CreatePatientDto, 'email' | 'dateOfBirth' | 'gender' | 'familyRelationship' | 'addressLine' | 'city' | 'state' | 'postalCode'>) {
  return {
    email: dto.email,
    dateOfBirth: dto.dateOfBirth === undefined ? undefined : dto.dateOfBirth === null ? null : toDate(dto.dateOfBirth),
    gender: dto.gender,
    familyRelationship: dto.familyRelationship,
    addressLine: dto.addressLine,
    city: dto.city,
    state: dto.state,
    postalCode: dto.postalCode,
  };
}

function toPatient(row: PatientRow, cipher: TenantCipher, masked = false) {
  const maskedDisplay = masked
    ? (row.phoneLast4 ? `••••${row.phoneLast4}` : maskPhone(decryptPhone(row, cipher)))
    : decryptPhone(row, cipher);
  return {
    id: row.id,
    fullName: row.fullName,
    phone: maskedDisplay,
    phoneLast4: row.phoneLast4 ?? (row.phoneEncrypted ? last4Of(decryptPhone(row, cipher)) : null),
    registrationSource: row.registrationSource,
    preferredLanguage: row.preferredLanguage,
    familyRelationship: row.familyRelationship,
    contactOwnerPatientId: row.contactOwnerPatientId,
    isVerified: row.isVerified,
    verifiedAt: row.verifiedAt,
    ...(masked ? {} : { internalNotes: row.internalNotes }),
    email: row.email,
    dateOfBirth: row.dateOfBirth ? toDay(row.dateOfBirth) : null,
    gender: row.gender,
    addressLine: row.addressLine,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    isMinor: row.isMinor,
    isActive: row.isActive,
    mergedIntoId: row.mergedIntoId,
    erasedAt: row.erasedAt,
    createdAt: row.createdAt,
  };
}

function phoneData(
  cipher: TenantCipher,
  id: string,
  phone: string | null | undefined,
): { phoneEncrypted?: Uint8Array<ArrayBuffer> | null; phoneIndex?: string | null; phoneLast4?: string | null } {
  if (phone === undefined) return {};
  if (phone === null) return { phoneEncrypted: null, phoneIndex: null, phoneLast4: null };
  return {
    phoneEncrypted: cipher.encrypt(PHONE, id, phone),
    phoneIndex: cipher.lookup(PHONE, phone),
    phoneLast4: last4Of(phone),
  };
}
