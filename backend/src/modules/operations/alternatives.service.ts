import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { timezoneOf } from '../scheduling/rules.js';
import { settingsOf } from '../scheduling/settings.js';
import { addDays, localDay } from '../scheduling/time.js';
import { matchesTimeWindow } from './waiting-list.service.js';

export interface AlternativesQuery {
  doctorId: string;
  branchId: string;
  date?: string;
  preferredTimeWindow?: 'ANY' | 'MORNING' | 'AFTERNOON' | 'EVENING';
  allowAlternativeDoctor?: boolean;
  allowAlternativeBranch?: boolean;
  limit?: number;
}

export interface AlternativeSlot {
  doctorId: string;
  doctorName: string;
  branchId: string;
  branchName: string;
  date: string;
  startsAt: string;
  endsAt: string;
  tier: 1 | 2 | 3 | 4 | 5;
  reason: string;
}

export interface PatientPreferenceInput {
  preferredTimeWindow?: 'ANY' | 'MORNING' | 'AFTERNOON' | 'EVENING' | null;
  preferredDoctorId?: string | null;
  preferredBranchId?: string | null;
  preferredWeekdays?: number[];
  allowAlternativeDoctor?: boolean;
  allowAlternativeBranch?: boolean;
}

@Injectable()
export class AlternativesService {
  constructor(
    private readonly db: DbService,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
  ) {}

  async suggestAlternatives(ctx: ClinicContext | { tenantId: string }, q: AlternativesQuery) {
    const scope = 'userId' in ctx ? ctx : { tenantId: ctx.tenantId, userId: '' };
    const limit = Math.max(1, Math.min(q.limit ?? 8, 20));
    return this.db.tenant(scope, async (tx) => {
      const settings = await settingsOf(tx, ctx.tenantId);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const from = q.date ?? localDay(new Date(), timezone);
      const to = addDays(from, Math.max(1, Math.min(settings.alternativeSearchDays, 14)));
      const prefWindow = q.preferredTimeWindow ?? 'ANY';

      const doctor = await tx.doctorProfile.findFirst({
        where: { id: q.doctorId, tenantId: ctx.tenantId, isActive: true, membership: { status: 'ACTIVE' } },
        select: { id: true, specialization: true, membership: { select: { displayName: true } } },
      });
      if (!doctor) throw AppError.notFound('Doctor');
      const branch = await tx.branch.findFirst({
        where: { id: q.branchId, tenantId: ctx.tenantId, isActive: true },
        select: { id: true, name: true },
      });
      if (!branch) throw AppError.notFound('Branch');

      const ranked: AlternativeSlot[] = [];

      // Tiers 1–3: Same doctor, same branch across [from..to]
      const sameDoc = await this.availability.find(tx, ctx.tenantId, doctor.id, { from, to, branchIds: [branch.id] });
      for (const day of sameDoc.days) {
        for (const s of day.slots) {
          const matchesWindow = matchesTimeWindow(s.startsAt, prefWindow, timezone);
          const tier: 1 | 2 | 3 = day.date === from ? 1 : matchesWindow ? 3 : 2;
          ranked.push({
            doctorId: doctor.id,
            doctorName: doctor.membership.displayName,
            branchId: branch.id,
            branchName: branch.name,
            date: day.date,
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt.toISOString(),
            tier,
            reason: tier === 1 ? 'Same doctor & same date' : tier === 3 ? 'Same doctor & preferred time window' : 'Same doctor & nearest date',
          });
        }
      }

      // Tier 4: Same specialty & same branch (ONLY when patient allows alternative doctor!)
      if (q.allowAlternativeDoctor && doctor.specialization) {
        const peerDocs = await tx.doctorProfile.findMany({
          where: {
            tenantId: ctx.tenantId,
            id: { not: doctor.id },
            isActive: true,
            specialization: { equals: doctor.specialization, mode: 'insensitive' },
            membership: {
              status: 'ACTIVE',
              OR: [{ branches: { some: { branchId: branch.id } } }, { branches: { none: {} } }],
            },
          },
          take: 5,
          select: { id: true, membership: { select: { displayName: true } } },
        });
        for (const peer of peerDocs) {
          const avail = await this.availability.find(tx, ctx.tenantId, peer.id, { from, to, branchIds: [branch.id] });
          for (const day of avail.days) {
            for (const s of day.slots.slice(0, 3)) {
              ranked.push({
                doctorId: peer.id,
                doctorName: peer.membership.displayName,
                branchId: branch.id,
                branchName: branch.name,
                date: day.date,
                startsAt: s.startsAt.toISOString(),
                endsAt: s.endsAt.toISOString(),
                tier: 4,
                reason: 'Same specialty & branch',
              });
            }
          }
        }
      }

      // Tier 5: Alternative branch (ONLY when patient allows alternative branch!)
      if (q.allowAlternativeBranch) {
        const otherBranches = await tx.branch.findMany({
          where: { tenantId: ctx.tenantId, id: { not: branch.id }, isActive: true },
          take: 5,
          select: { id: true, name: true },
        });
        for (const ob of otherBranches) {
          const avail = await this.availability.find(tx, ctx.tenantId, doctor.id, { from, to, branchIds: [ob.id] });
          for (const day of avail.days) {
            for (const s of day.slots.slice(0, 3)) {
              ranked.push({
                doctorId: doctor.id,
                doctorName: doctor.membership.displayName,
                branchId: ob.id,
                branchName: ob.name,
                date: day.date,
                startsAt: s.startsAt.toISOString(),
                endsAt: s.endsAt.toISOString(),
                tier: 5,
                reason: 'Same doctor at alternative branch',
              });
            }
          }
        }
      }

      ranked.sort((a, b) => a.tier - b.tier || a.startsAt.localeCompare(b.startsAt));
      return {
        timezone,
        searchWindow: { from, to },
        alternatives: ranked.slice(0, limit),
      };
    });
  }

  async getPreference(ctx: ClinicContext, patientId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId: ctx.tenantId, erasedAt: null }, select: { id: true } });
      if (!patient) throw AppError.notFound('Patient');
      return tx.patientAppointmentPreference.findUnique({ where: { tenantId_patientId: { tenantId: ctx.tenantId, patientId } } });
    });
  }

  async upsertPreference(ctx: ClinicContext, patientId: string, input: PatientPreferenceInput) {
    return this.db.tenant(ctx, async (tx) => {
      const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId: ctx.tenantId, erasedAt: null }, select: { id: true } });
      if (!patient) throw AppError.notFound('Patient');
      const pref = await tx.patientAppointmentPreference.upsert({
        where: { tenantId_patientId: { tenantId: ctx.tenantId, patientId } },
        create: {
          tenantId: ctx.tenantId,
          patientId,
          preferredTimeWindow: input.preferredTimeWindow ?? null,
          preferredDoctorId: input.preferredDoctorId ?? null,
          preferredBranchId: input.preferredBranchId ?? null,
          preferredWeekdays: (input.preferredWeekdays ?? []).filter((d) => d >= 1 && d <= 7),
          allowAlternativeDoctor: Boolean(input.allowAlternativeDoctor),
          allowAlternativeBranch: Boolean(input.allowAlternativeBranch),
        },
        update: {
          ...(input.preferredTimeWindow !== undefined ? { preferredTimeWindow: input.preferredTimeWindow } : {}),
          ...(input.preferredDoctorId !== undefined ? { preferredDoctorId: input.preferredDoctorId } : {}),
          ...(input.preferredBranchId !== undefined ? { preferredBranchId: input.preferredBranchId } : {}),
          ...(input.preferredWeekdays !== undefined ? { preferredWeekdays: input.preferredWeekdays.filter((d) => d >= 1 && d <= 7) } : {}),
          ...(input.allowAlternativeDoctor !== undefined ? { allowAlternativeDoctor: input.allowAlternativeDoctor } : {}),
          ...(input.allowAlternativeBranch !== undefined ? { allowAlternativeBranch: input.allowAlternativeBranch } : {}),
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'patient.preferences_updated',
        entityType: 'patient_preference',
        entityId: pref.id,
        tenantId: ctx.tenantId,
      });
      return pref;
    });
  }

  async clearPreference(ctx: ClinicContext, patientId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId: ctx.tenantId, erasedAt: null }, select: { id: true } });
      if (!patient) throw AppError.notFound('Patient');
      await tx.patientAppointmentPreference.deleteMany({ where: { tenantId: ctx.tenantId, patientId } });
      return { cleared: true };
    });
  }
}
