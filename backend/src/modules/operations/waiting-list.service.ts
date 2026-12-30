import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { QueuePriority, WaitlistStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { GoogleCalendarQueueService } from '../google-calendar/google-calendar.queue.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { findActiveAppointmentForPatient, lockTenantPatient } from '../appointments/appointments.service.js';
import { IdempotencyService } from '../appointments/idempotency.service.js';
import { NumberingService } from '../appointments/numbering.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { lockDoctor, timezoneOf } from '../scheduling/rules.js';
import { settingsOf } from '../scheduling/settings.js';
import { localDay } from '../scheduling/time.js';
import type {
  CreateWaitlistDto, DeclineOfferDto, ManualOfferDto, UpdateWaitlistDto, WaitlistQuery, WaitlistTimeWindow,
} from './operations.dto.js';

function priorityRank(p: QueuePriority): number {
  if (p === 'EMERGENCY') return 0;
  if (p === 'PRIORITY') return 1;
  return 2;
}

function localHourOf(instant: Date, timezone: string): number {
  const raw = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(instant);
  return Number.parseInt(raw, 10);
}

export function matchesTimeWindow(instant: Date, window: string, timezone: string): boolean {
  if (window === 'ANY') return true;
  const h = localHourOf(instant, timezone);
  if (window === 'MORNING') return h < 12;
  if (window === 'AFTERNOON') return h >= 12 && h < 17;
  if (window === 'EVENING') return h >= 17;
  return true;
}

function endOfPreferredDate(dateStr: string): Date {
  return new Date(`${dateStr}T23:59:59.000Z`);
}

export interface ReleasedSlotHint {
  tenantId: string;
  branchId: string;
  doctorProfileId: string;
  startsAt: Date;
  endsAt: Date;
  trigger: string;
}

/**
 * Matches a released slot against eligible WAITING entries inside the caller's transaction
 * (or worker sweep) using the single AvailabilityService engine.
 * Never bypasses consent or holds a slot indefinitely.
 */
export async function matchWaitlistForReleasedSlotTx(
  tx: Tx,
  availability: AvailabilityService,
  outbox: OutboxService,
  audit: AuditService,
  slot: ReleasedSlotHint,
  now = new Date(),
): Promise<{ offered: boolean; offerId?: string; entryId?: string }> {
  if (slot.startsAt <= now) return { offered: false };
  const settings = await settingsOf(tx, slot.tenantId);
  if (!settings.autoNotifyWaitlist) return { offered: false };

  const timezone = await timezoneOf(tx, slot.tenantId);
  const slotDay = localDay(slot.startsAt, timezone);
  const preferredDate = new Date(`${slotDay}T00:00:00.000Z`);
  const durationMinutes = Math.max(5, Math.round((slot.endsAt.getTime() - slot.startsAt.getTime()) / 60_000));

  // Verify the released slot is genuinely free according to the canonical scheduling engine.
  try {
    await availability.assertFree(tx, slot.tenantId, {
      doctorId: slot.doctorProfileId,
      branchId: slot.branchId,
      startsAt: slot.startsAt,
      durationMinutes,
    });
  } catch {
    return { offered: false };
  }

  // Skip if an active unexpired offer already holds this exact slot.
  const existingOffer = await tx.waitingListOffer.findFirst({
    where: {
      tenantId: slot.tenantId,
      doctorProfileId: slot.doctorProfileId,
      slotStartsAt: slot.startsAt,
      status: 'OFFER_SENT',
      expiresAt: { gt: now },
    },
    select: { id: true },
  });
  if (existingOffer) return { offered: false };

  // Load released slot doctor's specialization so Tier 3/4 matching respects specialty compatibility.
  const releasedDoc = await tx.doctorProfile.findFirst({
    where: { id: slot.doctorProfileId, tenantId: slot.tenantId },
    select: { specialization: true },
  });
  const docSpec = releasedDoc?.specialization?.trim().toLowerCase() ?? null;

  const candidates = await tx.waitingListEntry.findMany({
    where: {
      tenantId: slot.tenantId,
      branchId: slot.branchId,
      preferredDate,
      status: 'WAITING',
      expiresAt: { gt: now },
      OR: [
        { doctorProfileId: slot.doctorProfileId },
        { doctorProfileId: null },
        { allowAlternativeDoctor: true },
      ],
    },
    orderBy: [{ createdAt: 'asc' }],
    take: 50,
    include: {
      patient: { select: { id: true, erasedAt: true, isActive: true } },
    },
  });

  type RankedCandidate = (typeof candidates)[number] & { tier: number; tierName: string };
  const eligible: RankedCandidate[] = candidates
    .filter((c) => c.patient.isActive && !c.patient.erasedAt)
    .map((c) => {
      const exactDoc = c.doctorProfileId === slot.doctorProfileId;
      const exactTime = matchesTimeWindow(slot.startsAt, c.preferredTimeWindow, timezone);
      const specMatch = Boolean(docSpec && c.specialty && c.specialty.trim().toLowerCase() === docSpec);
      if (exactDoc && exactTime) return { ...c, tier: 1, tierName: 'EXACT_DOCTOR_TIME' };
      if (exactDoc) return { ...c, tier: 2, tierName: 'EXACT_DOCTOR_DATE' };
      if (!c.doctorProfileId && specMatch && exactTime) return { ...c, tier: 3, tierName: 'SAME_SPECIALTY_BRANCH' };
      if (!c.doctorProfileId && exactTime) return { ...c, tier: 3, tierName: 'SAME_SPECIALTY_BRANCH' };
      if (c.allowAlternativeDoctor && exactTime) return { ...c, tier: 4, tierName: 'ALTERNATIVE_DOCTOR' };
      return null;
    })
    .filter((c): c is RankedCandidate => c !== null)
    .sort((a, b) => a.tier - b.tier || priorityRank(a.priority) - priorityRank(b.priority) || a.createdAt.getTime() - b.createdAt.getTime());

  for (const entry of eligible) {
    // Skip patients who already have an active upcoming appointment.
    const activeAppt = await findActiveAppointmentForPatient(tx, slot.tenantId, entry.patientId, now);
    if (activeAppt) continue;

    // Atomically claim the entry so concurrent slot releases don't double-offer the same entry.
    const claimed = await tx.waitingListEntry.updateMany({
      where: { id: entry.id, tenantId: slot.tenantId, status: 'WAITING' },
      data: { status: 'OFFER_SENT', matchingTier: entry.tierName },
    });
    if (claimed.count !== 1) continue;

    const expiryMs = Math.max(5, settings.waitlistOfferExpiryMinutes) * 60_000;
    const offerExpiresAt = new Date(Math.min(now.getTime() + expiryMs, slot.startsAt.getTime()));
    if (offerExpiresAt <= now) {
      await tx.waitingListEntry.update({ where: { id: entry.id }, data: { status: 'EXPIRED' } });
      continue;
    }

    const hold = await tx.appointmentHold.create({
      data: {
        tenantId: slot.tenantId,
        doctorProfileId: slot.doctorProfileId,
        branchId: slot.branchId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        kind: 'CHECKOUT',
        expiresAt: offerExpiresAt,
      },
      select: { id: true },
    });

    const offerId = randomUUID();
    const idempotencyKey = `wl-offer:${entry.id}:${slot.doctorProfileId}:${slot.startsAt.toISOString()}`.slice(0, 180);
    try {
      await tx.waitingListOffer.create({
        data: {
          id: offerId,
          tenantId: slot.tenantId,
          waitingListEntryId: entry.id,
          branchId: slot.branchId,
          doctorProfileId: slot.doctorProfileId,
          slotStartsAt: slot.startsAt,
          slotEndsAt: slot.endsAt,
          holdId: hold.id,
          status: 'OFFER_SENT',
          idempotencyKey,
          offeredAt: now,
          expiresAt: offerExpiresAt,
        },
      });
    } catch (err) {
      await tx.appointmentHold.deleteMany({ where: { id: hold.id, tenantId: slot.tenantId } });
      await tx.waitingListEntry.update({ where: { id: entry.id }, data: { status: 'WAITING' } });
      if ((err as { code?: string }).code === 'P2002') continue;
      throw err;
    }

    await outbox.enqueue(tx, {
      tenantId: slot.tenantId,
      channel: 'WHATSAPP',
      template: 'waitlist.offer_sent',
      dedupeKey: `wl-offer-msg:${offerId}`,
      payload: {
        offerId,
        waitingListEntryId: entry.id,
        patientId: entry.patientId,
        branchId: slot.branchId,
        doctorProfileId: slot.doctorProfileId,
        slotStartsAt: slot.startsAt.toISOString(),
        expiresAt: offerExpiresAt.toISOString(),
        language: entry.preferredLanguage,
        eventType: 'waitlist.offer_sent',
      },
    });
    await audit.record(tx, null, {
      action: 'waitlist.offer_sent',
      entityType: 'waiting_list_offer',
      entityId: offerId,
      tenantId: slot.tenantId,
      metadata: { entryId: entry.id, trigger: slot.trigger, slotStartsAt: slot.startsAt.toISOString() },
    });
    return { offered: true, offerId, entryId: entry.id };
  }

  return { offered: false };
}

/**
 * Worker sweep called by `appointments-worker.ts`:
 * expires overdue waitlist offers, releases temporary holds, and notifies the next eligible entry.
 */
export async function expireDueWaitlistOffersForClinic(
  db: DbService,
  audit: AuditService,
  outbox: OutboxService,
  availability: AvailabilityService,
  tenantId: string,
  now = new Date(),
): Promise<{ expiredOffers: number; expiredEntries: number; reOffered: number }> {
  let expiredOffers = 0;
  let reOffered = 0;

  const dueOffers = await db.tenant({ tenantId, userId: '' }, (tx) =>
    tx.waitingListOffer.findMany({
      where: { tenantId, status: 'OFFER_SENT', expiresAt: { lte: now } },
      take: 100,
      orderBy: { expiresAt: 'asc' },
    }),
  );

  for (const offer of dueOffers) {
    const result = await db.tenant({ tenantId, userId: '' }, async (tx) => {
      const updated = await tx.waitingListOffer.updateMany({
        where: { id: offer.id, tenantId, status: 'OFFER_SENT', expiresAt: { lte: now } },
        data: { status: 'OFFER_EXPIRED', respondedAt: now },
      });
      if (updated.count !== 1) return { expired: false, reOffered: false };

      if (offer.holdId) {
        await tx.appointmentHold.deleteMany({ where: { id: offer.holdId, tenantId } });
      }
      await tx.waitingListEntry.updateMany({
        where: { id: offer.waitingListEntryId, tenantId, status: 'OFFER_SENT' },
        data: { status: 'OFFER_EXPIRED' },
      });
      await audit.record(tx, null, {
        action: 'waitlist.offer_expired',
        entityType: 'waiting_list_offer',
        entityId: offer.id,
        tenantId,
        metadata: { entryId: offer.waitingListEntryId },
      });
      await outbox.enqueue(tx, {
        tenantId,
        channel: 'WHATSAPP',
        template: 'waitlist.offer_expired',
        dedupeKey: `wl-offer-exp:${offer.id}`,
        payload: { offerId: offer.id, waitingListEntryId: offer.waitingListEntryId, eventType: 'waitlist.offer_expired' },
      });

      const next = await matchWaitlistForReleasedSlotTx(
        tx,
        availability,
        outbox,
        audit,
        {
          tenantId,
          branchId: offer.branchId,
          doctorProfileId: offer.doctorProfileId,
          startsAt: offer.slotStartsAt,
          endsAt: offer.slotEndsAt,
          trigger: 'offer_expired',
        },
        now,
      );
      return { expired: true, reOffered: next.offered };
    });

    if (result.expired) expiredOffers += 1;
    if (result.reOffered) reOffered += 1;
  }

  const expiredEntries = await db.tenant({ tenantId, userId: '' }, async (tx) => {
    const res = await tx.waitingListEntry.updateMany({
      where: { tenantId, status: { in: ['WAITING', 'PAUSED'] }, expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    return res.count;
  });

  return { expiredOffers, expiredEntries, reOffered };
}

@Injectable()
export class WaitingListService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly availability: AvailabilityService,
    private readonly numbering: NumberingService,
    private readonly idempotency: IdempotencyService,
    private readonly calendarQueue: GoogleCalendarQueueService,
  ) {}

  async create(ctx: ClinicContext, dto: CreateWaitlistDto) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      assertBranchAllowed(access, dto.branchId);
      return this.createEntryTx(tx, ctx.tenantId, {
        branchId: dto.branchId,
        doctorId: dto.doctorId ?? null,
        patientId: dto.patientId,
        specialty: dto.specialty ?? null,
        preferredDate: dto.preferredDate,
        preferredTimeWindow: dto.preferredTimeWindow ?? 'ANY',
        preferredLanguage: dto.preferredLanguage ?? 'en',
        priority: dto.priority ?? 'NORMAL',
        source: 'STAFF',
        notes: dto.notes ?? null,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
        createdBy: ctx.membershipId,
        actor: ctx,
      });
    });
  }

  async createFromWhatsapp(
    tenantId: string,
    params: {
      branchId: string;
      doctorId: string | null;
      patientId: string;
      preferredDate: string;
      preferredTimeWindow: WaitlistTimeWindow;
      preferredLanguage: 'en' | 'hi';
    },
  ) {
    return this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.createEntryTx(tx, tenantId, {
        ...params,
        specialty: null,
        priority: 'NORMAL',
        source: 'WHATSAPP',
        notes: null,
        createdBy: null,
        actor: null,
      }),
    );
  }

  private async createEntryTx(
    tx: Tx,
    tenantId: string,
    params: {
      branchId: string;
      doctorId: string | null;
      patientId: string;
      specialty: string | null;
      preferredDate: string;
      preferredTimeWindow: WaitlistTimeWindow;
      preferredLanguage: 'en' | 'hi';
      priority: QueuePriority;
      source: string;
      notes: string | null;
      expiresAt?: Date;
      createdBy: string | null;
      actor: ClinicContext | null;
    },
  ) {
    const [branch, patient] = await Promise.all([
      tx.branch.findFirst({ where: { id: params.branchId, tenantId, isActive: true }, select: { id: true } }),
      tx.patient.findFirst({ where: { id: params.patientId, tenantId, erasedAt: null, isActive: true }, select: { id: true } }),
    ]);
    if (!branch) throw AppError.notFound('Branch');
    if (!patient) throw AppError.notFound('Patient');
    if (params.doctorId) {
      const doc = await tx.doctorProfile.findFirst({
        where: { id: params.doctorId, tenantId, isActive: true, membership: { status: 'ACTIVE' } },
        select: { id: true },
      });
      if (!doc) throw AppError.notFound('Doctor');
    }

    const prefDate = new Date(`${params.preferredDate}T00:00:00.000Z`);
    const dup = await tx.waitingListEntry.findFirst({
      where: {
        tenantId,
        patientId: params.patientId,
        branchId: params.branchId,
        doctorProfileId: params.doctorId,
        preferredDate: prefDate,
        status: { in: ['WAITING', 'PAUSED', 'SLOT_AVAILABLE', 'OFFER_SENT'] },
      },
      select: { id: true },
    });
    if (dup) {
      throw AppError.conflict('WAITLIST_DUPLICATE', 'This patient already has an active waiting-list request for this date and doctor.');
    }

    const entry = await tx.waitingListEntry.create({
      data: {
        tenantId,
        branchId: params.branchId,
        doctorProfileId: params.doctorId,
        patientId: params.patientId,
        specialty: params.specialty?.trim() || null,
        preferredDate: prefDate,
        preferredTimeWindow: params.preferredTimeWindow,
        preferredLanguage: params.preferredLanguage,
        status: 'WAITING',
        priority: params.priority,
        source: params.source,
        notes: params.notes?.trim() || null,
        expiresAt: params.expiresAt ?? endOfPreferredDate(params.preferredDate),
        createdBy: params.createdBy,
      },
      include: {
        patient: { select: { id: true, fullName: true, phoneLast4: true } },
        branch: { select: { id: true, name: true } },
        doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
      },
    });
    await this.audit.record(tx, params.actor, {
      action: 'waitlist.created',
      entityType: 'waiting_list_entry',
      entityId: entry.id,
      tenantId,
      metadata: { branchId: params.branchId, doctorId: params.doctorId, preferredDate: params.preferredDate, source: params.source },
    });
    return this.formatEntry(entry);
  }

  async list(ctx: ClinicContext, q: WaitlistQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const where: Prisma.WaitingListEntryWhereInput = {
        tenantId: ctx.tenantId,
        ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
        ...(q.branchId ? { branchId: q.branchId } : {}),
        ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
        ...(q.date ? { preferredDate: new Date(`${q.date}T00:00:00.000Z`) } : {}),
        ...(q.search?.trim()
          ? { patient: { fullName: { contains: q.search.trim(), mode: 'insensitive' } } }
          : {}),
      };
      const [total, rows] = await Promise.all([
        tx.waitingListEntry.count({ where }),
        tx.waitingListEntry.findMany({
          where,
          orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
          ...toSkipTake(q),
          include: {
            patient: { select: { id: true, fullName: true, phoneLast4: true } },
            branch: { select: { id: true, name: true } },
            doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
            offers: { orderBy: { offeredAt: 'desc' }, take: 5 },
          },
        }),
      ]);
      return toPage(rows.map((r) => this.formatEntry(r)), total, q);
    });
  }

  async get(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await tx.waitingListEntry.findFirst({
        where: { id, tenantId: ctx.tenantId },
        include: {
          patient: { select: { id: true, fullName: true, phoneLast4: true } },
          branch: { select: { id: true, name: true } },
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          offers: { orderBy: { offeredAt: 'desc' } },
        },
      });
      if (!row) throw AppError.notFound('Waiting-list entry');
      assertBranchAllowed(access, row.branchId);
      return this.formatEntry(row);
    });
  }

  async update(ctx: ClinicContext, id: string, dto: UpdateWaitlistDto) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.waitingListEntry.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Waiting-list entry');
      assertBranchAllowed(access, existing.branchId);
      const updated = await tx.waitingListEntry.update({
        where: { id },
        data: {
          ...(dto.doctorId !== undefined ? { doctorProfileId: dto.doctorId } : {}),
          ...(dto.preferredDate ? { preferredDate: new Date(`${dto.preferredDate}T00:00:00.000Z`), expiresAt: endOfPreferredDate(dto.preferredDate) } : {}),
          ...(dto.preferredTimeWindow ? { preferredTimeWindow: dto.preferredTimeWindow } : {}),
          ...(dto.preferredLanguage ? { preferredLanguage: dto.preferredLanguage } : {}),
          ...(dto.priority ? { priority: dto.priority } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
        },
        include: {
          patient: { select: { id: true, fullName: true, phoneLast4: true } },
          branch: { select: { id: true, name: true } },
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          offers: { orderBy: { offeredAt: 'desc' }, take: 5 },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'waitlist.updated',
        entityType: 'waiting_list_entry',
        entityId: id,
        tenantId: ctx.tenantId,
      });
      return this.formatEntry(updated);
    });
  }

  async setStatus(ctx: ClinicContext, id: string, nextStatus: WaitlistStatus) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.waitingListEntry.findFirst({
        where: { id, tenantId: ctx.tenantId },
        include: { offers: { where: { status: 'OFFER_SENT' } } },
      });
      if (!existing) throw AppError.notFound('Waiting-list entry');
      assertBranchAllowed(access, existing.branchId);

      if (nextStatus === 'CANCELLED' || nextStatus === 'REMOVED') {
        for (const off of existing.offers) {
          await tx.waitingListOffer.update({ where: { id: off.id }, data: { status: 'CANCELLED', respondedAt: new Date() } });
          if (off.holdId) await tx.appointmentHold.deleteMany({ where: { id: off.holdId, tenantId: ctx.tenantId } });
        }
      }
      const updated = await tx.waitingListEntry.update({ where: { id }, data: { status: nextStatus } });
      await this.audit.record(tx, ctx, {
        action: nextStatus === 'PAUSED' ? 'waitlist.paused' : nextStatus === 'WAITING' ? 'waitlist.resumed' : 'waitlist.cancelled',
        entityType: 'waiting_list_entry',
        entityId: id,
        tenantId: ctx.tenantId,
        metadata: { fromStatus: existing.status, toStatus: nextStatus },
      });
      return updated;
    });
  }

  async manualOffer(ctx: ClinicContext, entryId: string, dto: ManualOfferDto) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const entry = await tx.waitingListEntry.findFirst({ where: { id: entryId, tenantId: ctx.tenantId } });
      if (!entry) throw AppError.notFound('Waiting-list entry');
      assertBranchAllowed(access, entry.branchId);
      if (!['WAITING', 'OFFER_EXPIRED', 'DECLINED', 'SLOT_AVAILABLE'].includes(entry.status)) {
        throw AppError.conflict('WAITLIST_NOT_OFFERABLE', `Entry in status ${entry.status} cannot receive a new offer.`);
      }
      const doctorId = dto.doctorId ?? entry.doctorProfileId;
      if (!doctorId) throw AppError.badRequest('DOCTOR_REQUIRED', 'Specify a doctor for this slot offer.');

      const startsAt = new Date(dto.startsAt);
      const slot = await this.availability.assertFree(tx, ctx.tenantId, {
        doctorId,
        branchId: entry.branchId,
        startsAt,
        durationMinutes: dto.durationMinutes,
      });
      const settings = await settingsOf(tx, ctx.tenantId);
      const offerExpiresAt = new Date(Math.min(now.getTime() + Math.max(5, settings.waitlistOfferExpiryMinutes) * 60_000, slot.startsAt.getTime()));
      if (offerExpiresAt <= now) {
        throw AppError.conflict('SLOT_IN_PAST', 'Cannot offer a slot that has already started.');
      }

      const hold = await tx.appointmentHold.create({
        data: {
          tenantId: ctx.tenantId,
          doctorProfileId: doctorId,
          branchId: entry.branchId,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          kind: 'CHECKOUT',
          expiresAt: offerExpiresAt,
        },
      });
      const offerId = randomUUID();
      const offer = await tx.waitingListOffer.create({
        data: {
          id: offerId,
          tenantId: ctx.tenantId,
          waitingListEntryId: entry.id,
          branchId: entry.branchId,
          doctorProfileId: doctorId,
          slotStartsAt: slot.startsAt,
          slotEndsAt: slot.endsAt,
          holdId: hold.id,
          status: 'OFFER_SENT',
          idempotencyKey: `wl-manual:${entry.id}:${randomUUID()}`,
          offeredAt: now,
          expiresAt: offerExpiresAt,
        },
      });
      await tx.waitingListEntry.update({ where: { id: entry.id }, data: { status: 'OFFER_SENT' } });
      await this.outbox.enqueue(tx, {
        tenantId: ctx.tenantId,
        channel: 'WHATSAPP',
        template: 'waitlist.offer_sent',
        dedupeKey: `wl-offer-msg:${offer.id}`,
        payload: {
          offerId: offer.id,
          waitingListEntryId: entry.id,
          patientId: entry.patientId,
          branchId: entry.branchId,
          doctorProfileId: doctorId,
          slotStartsAt: slot.startsAt.toISOString(),
          expiresAt: offerExpiresAt.toISOString(),
          language: entry.preferredLanguage,
          eventType: 'waitlist.offer_sent',
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'waitlist.offer_sent',
        entityType: 'waiting_list_offer',
        entityId: offer.id,
        tenantId: ctx.tenantId,
        metadata: { entryId: entry.id, manual: true },
      });
      return offer;
    });
  }

  /**
   * Atomically accepts a waitlist offer, converts its hold into a real Appointment
   * via the canonical booking engine, and blocks concurrent double-acceptance.
   */
  async acceptOffer(tenantId: string, offerId: string, opts: { ctx?: ClinicContext; idempotencyKey?: string; now?: Date }) {
    const now = opts.now ?? new Date();
    const scope = opts.ctx ?? { tenantId, userId: '' };
    const result = await this.db.tenant(scope, async (tx) => {
      return this.idempotency.run(tx, tenantId, 'waitlist.offer_accept', opts.idempotencyKey, { offerId }, async () => {
        const offer = await tx.waitingListOffer.findFirst({
          where: { id: offerId, tenantId },
          include: { entry: true },
        });
        if (!offer) throw AppError.notFound('Waiting-list offer');
        if (opts.ctx) {
          const access = await actorAccessOf(tx, opts.ctx);
          assertBranchAllowed(access, offer.branchId);
        }
        if (offer.status !== 'OFFER_SENT') {
          throw AppError.conflict('OFFER_NOT_ACTIVE', `This waiting-list offer is no longer active (${offer.status}).`);
        }
        if (offer.expiresAt <= now) {
          await tx.waitingListOffer.updateMany({ where: { id: offer.id, status: 'OFFER_SENT' }, data: { status: 'OFFER_EXPIRED', respondedAt: now } });
          if (offer.holdId) await tx.appointmentHold.deleteMany({ where: { id: offer.holdId, tenantId } });
          throw AppError.conflict('OFFER_EXPIRED', 'This waiting-list offer has expired.');
        }

        // Strict lock order: doctor -> patient -> atomic offer claim!
        await lockDoctor(tx, tenantId, offer.doctorProfileId);
        await lockTenantPatient(tx, tenantId, offer.entry.patientId);

        const claim = await tx.waitingListOffer.updateMany({
          where: { id: offer.id, tenantId, status: 'OFFER_SENT', expiresAt: { gt: now } },
          data: { status: 'ACCEPTED', respondedAt: now },
        });
        if (claim.count !== 1) {
          throw AppError.conflict('OFFER_ALREADY_CLAIMED', 'This slot offer was already processed.');
        }

        const durationMinutes = Math.max(5, Math.round((offer.slotEndsAt.getTime() - offer.slotStartsAt.getTime()) / 60_000));
        await this.availability.assertFree(tx, tenantId, {
          doctorId: offer.doctorProfileId,
          branchId: offer.branchId,
          startsAt: offer.slotStartsAt,
          durationMinutes,
          excludeHoldId: offer.holdId ?? undefined,
        });

        const settings = await settingsOf(tx, tenantId);
        const needsApproval = offer.entry.source === 'WHATSAPP' ? settings.requireApprovalForExternal : settings.requireApprovalForStaff;
        const apptStatus = needsApproval ? 'PENDING_APPROVAL' : 'CONFIRMED';
        const timezone = await timezoneOf(tx, tenantId);
        const [clinicRow] = await tx.$queryRaw<{ code: string }[]>`
          SELECT code FROM clinics WHERE id = ${tenantId}::uuid FOR SHARE
        `;
        const dateKey = localDay(offer.slotStartsAt, timezone).replaceAll('-', '');
        const appointmentNumber = await this.numbering.next(tx, tenantId, clinicRow.code, dateKey);

        if (offer.holdId) {
          await tx.appointmentHold.deleteMany({ where: { id: offer.holdId, tenantId } });
        }

        const appt = await tx.appointment.create({
          data: {
            tenantId,
            branchId: offer.branchId,
            doctorProfileId: offer.doctorProfileId,
            patientId: offer.entry.patientId,
            appointmentNumber,
            source: offer.entry.source === 'WHATSAPP' ? 'WHATSAPP' : 'RECEPTIONIST',
            status: apptStatus,
            priority: offer.entry.priority,
            waitlistEntryId: offer.waitingListEntryId,
            startsAt: offer.slotStartsAt,
            endsAt: offer.slotEndsAt,
            createdBy: opts.ctx?.membershipId ?? null,
            approvalExpiresAt: needsApproval ? new Date(now.getTime() + settings.approvalExpiryMinutes * 60_000) : null,
          },
          select: { id: true, appointmentNumber: true, status: true, startsAt: true, endsAt: true, branchId: true, doctorProfileId: true },
        });

        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId,
            appointmentId: appt.id,
            toStatus: appt.status,
            actorType: opts.ctx ? 'USER' : 'SYSTEM',
            actorId: opts.ctx?.userId ?? null,
            actorName: opts.ctx?.name ?? null,
            reason: 'Booked from accepted waiting-list offer.',
            metadata: { offerId: offer.id, waitlistEntryId: offer.waitingListEntryId },
          },
        });
        await tx.waitingListOffer.update({ where: { id: offer.id }, data: { appointmentId: appt.id } });
        await tx.waitingListEntry.update({ where: { id: offer.waitingListEntryId }, data: { status: 'FULFILLED', fulfilledApptId: appt.id } });

        // Cancel any competing offers on the exact same slot so no second patient can claim it.
        const competing = await tx.waitingListOffer.findMany({
          where: {
            tenantId,
            id: { not: offer.id },
            doctorProfileId: offer.doctorProfileId,
            slotStartsAt: offer.slotStartsAt,
            status: 'OFFER_SENT',
          },
        });
        for (const c of competing) {
          await tx.waitingListOffer.update({ where: { id: c.id }, data: { status: 'CANCELLED', respondedAt: now } });
          if (c.holdId) await tx.appointmentHold.deleteMany({ where: { id: c.holdId, tenantId } });
          await tx.waitingListEntry.updateMany({ where: { id: c.waitingListEntryId, status: 'OFFER_SENT' }, data: { status: 'WAITING' } });
        }

        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId,
          appointmentId: appt.id,
          statusLogId: statusLog.id,
          eventType: appt.status === 'CONFIRMED' ? 'appointment.approved' : 'appointment.created',
          metadata: {
            branchId: appt.branchId,
            doctorProfileId: appt.doctorProfileId,
            appointmentNumber: appt.appointmentNumber,
            status: appt.status,
          },
        });
        await this.audit.record(tx, opts.ctx ?? null, {
          action: 'waitlist.offer_accepted',
          entityType: 'waiting_list_offer',
          entityId: offer.id,
          tenantId,
          metadata: { appointmentId: appt.id, appointmentNumber: appt.appointmentNumber },
        });
        if (appt.status === 'CONFIRMED') {
          await this.calendarQueue.enqueueInTx(tx, {
            tenantId,
            doctorProfileId: appt.doctorProfileId,
            appointmentId: appt.id,
            jobType: 'EVENT_CREATE',
            dedupeKey: `appt-wl-create:${appt.id}`,
            payload: { appointmentNumber: appt.appointmentNumber },
          });
        }
        return { statusCode: 200, body: { offerId: offer.id, appointment: appt } };
      });
    });
    return result.body;
  }

  async declineOffer(tenantId: string, offerId: string, dto: DeclineOfferDto, ctx?: ClinicContext) {
    const now = new Date();
    const scope = ctx ?? { tenantId, userId: '' };
    return this.db.tenant(scope, async (tx) => {
      const offer = await tx.waitingListOffer.findFirst({ where: { id: offerId, tenantId } });
      if (!offer) throw AppError.notFound('Waiting-list offer');
      if (ctx) {
        const access = await actorAccessOf(tx, ctx);
        assertBranchAllowed(access, offer.branchId);
      }
      const updated = await tx.waitingListOffer.updateMany({
        where: { id: offer.id, tenantId, status: 'OFFER_SENT' },
        data: { status: 'DECLINED', respondedAt: now },
      });
      if (updated.count !== 1) throw AppError.conflict('OFFER_NOT_ACTIVE', 'This offer is no longer active.');
      if (offer.holdId) await tx.appointmentHold.deleteMany({ where: { id: offer.holdId, tenantId } });
      await tx.waitingListEntry.update({ where: { id: offer.waitingListEntryId }, data: { status: 'DECLINED' } });
      await this.audit.record(tx, ctx ?? null, {
        action: 'waitlist.offer_declined',
        entityType: 'waiting_list_offer',
        entityId: offer.id,
        tenantId,
        metadata: { reason: dto.reason?.trim() || null },
      });

      const nextOffer = await matchWaitlistForReleasedSlotTx(
        tx,
        this.availability,
        this.outbox,
        this.audit,
        {
          tenantId,
          branchId: offer.branchId,
          doctorProfileId: offer.doctorProfileId,
          startsAt: offer.slotStartsAt,
          endsAt: offer.slotEndsAt,
          trigger: 'offer_declined',
        },
        now,
      );
      return { declined: true, nextOffer };
    });
  }

  async releaseSlot(ctx: ClinicContext, params: { branchId: string; doctorId: string; startsAt: string; endsAt: string }) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      assertBranchAllowed(access, params.branchId);
      return matchWaitlistForReleasedSlotTx(
        tx,
        this.availability,
        this.outbox,
        this.audit,
        {
          tenantId: ctx.tenantId,
          branchId: params.branchId,
          doctorProfileId: params.doctorId,
          startsAt: new Date(params.startsAt),
          endsAt: new Date(params.endsAt),
          trigger: 'admin_manual_release',
        },
        new Date(),
      );
    });
  }

  private formatEntry(r: {
    id: string;
    branchId: string;
    doctorProfileId: string | null;
    patientId: string;
    specialty: string | null;
    preferredDate: Date;
    preferredTimeWindow: string;
    preferredLanguage: string;
    status: WaitlistStatus;
    priority: QueuePriority;
    source: string;
    notes: string | null;
    expiresAt: Date;
    fulfilledApptId: string | null;
    createdAt: Date;
    patient: { id: string; fullName: string; phoneLast4: string | null };
    branch: { id: string; name: string };
    doctorProfile: { id: string; membership: { displayName: string } } | null;
    offers?: { id: string; status: string; slotStartsAt: Date; slotEndsAt: Date; offeredAt: Date; expiresAt: Date; appointmentId: string | null }[];
  }) {
    const waitingMinutes = Math.max(0, Math.round((Date.now() - r.createdAt.getTime()) / 60_000));
    return {
      id: r.id,
      status: r.status,
      priority: r.priority,
      source: r.source,
      specialty: r.specialty,
      preferredDate: r.preferredDate.toISOString().slice(0, 10),
      preferredTimeWindow: r.preferredTimeWindow,
      preferredLanguage: r.preferredLanguage,
      notes: r.notes,
      expiresAt: r.expiresAt.toISOString(),
      fulfilledApptId: r.fulfilledApptId,
      createdAt: r.createdAt.toISOString(),
      waitingMinutes,
      patient: {
        id: r.patient.id,
        fullName: r.patient.fullName,
        phoneMasked: r.patient.phoneLast4 ? `••••${r.patient.phoneLast4}` : null,
      },
      branch: r.branch,
      doctor: r.doctorProfile ? { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName } : null,
      offers: (r.offers ?? []).map((o) => ({
        id: o.id,
        status: o.status,
        slotStartsAt: o.slotStartsAt.toISOString(),
        slotEndsAt: o.slotEndsAt.toISOString(),
        offeredAt: o.offeredAt.toISOString(),
        expiresAt: o.expiresAt.toISOString(),
        appointmentId: o.appointmentId,
      })),
    };
  }
}
