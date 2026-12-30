import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService } from '../../database/db.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { settingsOf } from '../scheduling/settings.js';
import { timezoneOf } from '../scheduling/rules.js';
import { localDay } from '../scheduling/time.js';
import { dayToKey, loadDoctorWaitContext, priorityRank } from './check-in-queue.service.js';
import type { QueueSummaryQuery } from './operations.dto.js';
import { effectiveQueueConfigTx, QueueConfigService } from './queue-config.service.js';
import { estimateWaitTime, formatTokenCode, localMinuteOf } from './queue-wait-estimator.js';

@Injectable()
export class QueueViewsService {
  constructor(
    private readonly db: DbService,
    private readonly config: QueueConfigService,
  ) {}

  /** Aaj Ka Hisaab: real database aggregation for a clinic day (no hardcoded demo figures). */
  async getDailySummary(ctx: ClinicContext, q: QueueSummaryQuery) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      const ownDoc = !readsAll
        ? await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } })
        : null;
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const day = q.date ?? localDay(now, timezone);
      const dateKey = dayToKey(day);

      const rows = await tx.queueEntry.findMany({
        where: {
          tenantId: ctx.tenantId,
          dateKey,
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
          ...(!readsAll ? { doctorProfileId: ownDoc?.id ?? '00000000-0000-0000-0000-000000000000' } : q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        },
        select: {
          id: true,
          status: true,
          arrivalAt: true,
          calledAt: true,
          consultationStartedAt: true,
          completedAt: true,
          branchId: true,
          doctorProfileId: true,
          appointment: { select: { isWalkIn: true } },
          branch: { select: { id: true, name: true } },
          doctorProfile: { select: { id: true, specialization: true, membership: { select: { displayName: true } } } },
        },
      });

      const emptyCounts = () => ({
        total: 0,
        waiting: 0,
        called: 0,
        inConsultation: 0,
        completed: 0,
        skipped: 0,
        cancelled: 0,
        noShow: 0,
        walkIns: 0,
        booked: 0,
        waitSamples: [] as number[],
        consultSamples: [] as number[],
      });

      const totals = emptyCounts();
      const byDoctor = new Map<string, ReturnType<typeof emptyCounts> & { doctorId: string; displayName: string; specialization: string | null; branchNames: Set<string> }>();
      const byBranch = new Map<string, ReturnType<typeof emptyCounts> & { branchId: string; name: string }>();
      const byHour = new Map<number, number>();

      const bump = (bucket: ReturnType<typeof emptyCounts>, r: (typeof rows)[number]) => {
        bucket.total += 1;
        if (r.appointment.isWalkIn) bucket.walkIns += 1;
        else bucket.booked += 1;
        if (r.status === 'WAITING' || r.status === 'CHECKED_IN' || r.status === 'SCHEDULED') bucket.waiting += 1;
        else if (r.status === 'CALLED') bucket.called += 1;
        else if (r.status === 'IN_CONSULTATION') bucket.inConsultation += 1;
        else if (r.status === 'COMPLETED') bucket.completed += 1;
        else if (r.status === 'SKIPPED') bucket.skipped += 1;
        else if (r.status === 'CANCELLED') bucket.cancelled += 1;
        else if (r.status === 'NO_SHOW') bucket.noShow += 1;

        const waitEnd = r.consultationStartedAt ?? r.calledAt;
        if (waitEnd) {
          const mins = Math.max(0, Math.round((waitEnd.getTime() - r.arrivalAt.getTime()) / 60_000));
          if (mins <= 600) bucket.waitSamples.push(mins);
        }
        if (r.consultationStartedAt && r.completedAt) {
          const dur = Math.max(1, Math.round((r.completedAt.getTime() - r.consultationStartedAt.getTime()) / 60_000));
          if (dur <= 240) bucket.consultSamples.push(dur);
        }
      };

      const avg = (nums: number[]) => nums.length === 0 ? null : Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);

      for (const r of rows) {
        bump(totals, r);
        const docBucket = byDoctor.get(r.doctorProfileId) ?? {
          ...emptyCounts(),
          doctorId: r.doctorProfileId,
          displayName: r.doctorProfile.membership.displayName,
          specialization: r.doctorProfile.specialization,
          branchNames: new Set<string>(),
        };
        docBucket.branchNames.add(r.branch.name);
        bump(docBucket, r);
        byDoctor.set(r.doctorProfileId, docBucket);

        const brBucket = byBranch.get(r.branchId) ?? { ...emptyCounts(), branchId: r.branchId, name: r.branch.name };
        bump(brBucket, r);
        byBranch.set(r.branchId, brBucket);

        const localHr = Math.floor(localMinuteOf(r.arrivalAt, timezone) / 60);
        byHour.set(localHr, (byHour.get(localHr) ?? 0) + 1);
      }

      const serialize = (b: ReturnType<typeof emptyCounts>) => ({
        total: b.total,
        waiting: b.waiting,
        called: b.called,
        inConsultation: b.inConsultation,
        completed: b.completed,
        skipped: b.skipped,
        cancelled: b.cancelled,
        noShow: b.noShow,
        walkIns: b.walkIns,
        booked: b.booked,
        averageWaitMinutes: avg(b.waitSamples),
        averageConsultationMinutes: avg(b.consultSamples),
      });

      return {
        date: day,
        timezone,
        generatedAt: now.toISOString(),
        totals: serialize(totals),
        byDoctor: Array.from(byDoctor.values())
          .map((d) => ({ doctorId: d.doctorId, displayName: d.displayName, specialization: d.specialization, branches: [...d.branchNames], ...serialize(d) }))
          .sort((a, b) => b.total - a.total),
        byBranch: Array.from(byBranch.values())
          .map((br) => ({ branchId: br.branchId, name: br.name, ...serialize(br) }))
          .sort((a, b) => b.total - a.total),
        hourlyVolume: Array.from(byHour.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([hour, count]) => ({ hour: `${String(hour).padStart(2, '0')}:00`, count })),
      };
    });
  }

  /** Public Patient "Mera Number" snapshot. Strictly zero PII/phone/medical data. */
  async getPublicTracking(rawToken: string) {
    const resolved = await this.config.resolveTrackingToken(rawToken);
    if (!resolved) throw AppError.notFound('Queue token');
    const now = new Date();
    return this.db.tenant({ tenantId: resolved.tenantId, userId: '' }, async (tx) => {
      const [clinic, queueCfg, settings] = await Promise.all([
        tx.clinic.findUnique({ where: { id: resolved.tenantId }, select: { name: true, timezone: true } }),
        effectiveQueueConfigTx(tx, resolved.tenantId, resolved.branchId),
        settingsOf(tx, resolved.tenantId),
      ]);
      if (!queueCfg.patientAccessEnabled) {
        throw AppError.forbidden('PATIENT_TRACKING_DISABLED', 'Public queue tracking is currently disabled by the clinic.');
      }
      const rows = await tx.queueEntry.findMany({
        where: {
          tenantId: resolved.tenantId,
          branchId: resolved.branchId,
          doctorProfileId: resolved.doctorProfileId,
          dateKey: resolved.dateKey,
        },
        include: {
          branch: { select: { name: true } },
          doctorProfile: { select: { consultationMinutes: true, specialization: true, membership: { select: { displayName: true } } } },
        },
      });
      const mine = rows.find((r) => r.id === resolved.queueEntryId);
      if (!mine) throw AppError.notFound('Queue token');

      const sess = await tx.queueSession.findUnique({
        where: {
          tenantId_branchId_doctorProfileId_dateKey: {
            tenantId: resolved.tenantId,
            branchId: resolved.branchId,
            doctorProfileId: resolved.doctorProfileId,
            dateKey: resolved.dateKey,
          },
        },
        select: { status: true, consultationRoom: true },
      });

      const sorted = [...rows].sort((a, b) => {
        if (settings.queuePriorityFirst) {
          const pDiff = priorityRank(a.priority) - priorityRank(b.priority);
          if (pDiff !== 0) return pDiff;
        }
        return a.manualOrderOffset - b.manualOrderOffset || a.arrivalAt.getTime() - b.arrivalAt.getTime() || a.queueNumber - b.queueNumber;
      });

      const serving = sorted.find((r) => r.status === 'IN_CONSULTATION') ?? sorted.find((r) => r.status === 'CALLED') ?? null;
      const aheadRows = sorted.filter((r) => {
        if (r.id === mine.id) return false;
        if (r.status === 'IN_CONSULTATION' || r.status === 'CALLED') return true;
        if (r.status !== 'WAITING' && r.status !== 'CHECKED_IN') return false;
        if (mine.status !== 'WAITING' && mine.status !== 'CHECKED_IN') return false;
        const pMine = settings.queuePriorityFirst ? priorityRank(mine.priority) : 0;
        const pR = settings.queuePriorityFirst ? priorityRank(r.priority) : 0;
        if (pR !== pMine) return pR < pMine;
        if (r.manualOrderOffset !== mine.manualOrderOffset) return r.manualOrderOffset < mine.manualOrderOffset;
        if (r.arrivalAt.getTime() !== mine.arrivalAt.getTime()) return r.arrivalAt.getTime() < mine.arrivalAt.getTime();
        return r.queueNumber < mine.queueNumber;
      });

      const dayIso = `${resolved.dateKey.slice(0, 4)}-${resolved.dateKey.slice(4, 6)}-${resolved.dateKey.slice(6, 8)}`;
      const timezone = clinic?.timezone ?? 'Asia/Kolkata';
      const waitCtx = await loadDoctorWaitContext(tx, resolved.tenantId, [resolved.doctorProfileId], [resolved.branchId], dayIso, now, queueCfg.useObservedDuration);
      const isWaiting = mine.status === 'WAITING' || mine.status === 'CHECKED_IN';
      const estimatedWait = isWaiting
        ? estimateWaitTime({
            aheadItems: aheadRows.map((a) => ({
              status: a.status as 'CHECKED_IN' | 'WAITING' | 'CALLED' | 'IN_CONSULTATION',
              consultationStartedAt: a.consultationStartedAt,
            })),
            baseDurationMinutes: mine.doctorProfile.consultationMinutes ?? queueCfg.defaultConsultationMinutes,
            observedDurationsMinutes: waitCtx.observedByDoctor.get(resolved.doctorProfileId),
            useObservedDuration: queueCfg.useObservedDuration,
            minObservedSamples: queueCfg.minObservedSamples,
            now,
            currentLocalMinute: dayIso === localDay(now, timezone) ? localMinuteOf(now, timezone) : undefined,
            shifts: waitCtx.shiftsByKey.get(`${resolved.branchId}:${resolved.doctorProfileId}`),
            breaks: waitCtx.breaksByDoctor.get(resolved.doctorProfileId),
          })
        : null;

      return {
        tokenCode: mine.tokenCode || formatTokenCode(queueCfg.tokenPrefix, mine.queueNumber, queueCfg.numberPadding),
        status: mine.status,
        sessionStatus: sess?.status ?? 'OPEN',
        recallCount: mine.recallCount,
        lastRecalledAt: mine.lastRecalledAt?.toISOString() ?? null,
        currentServingToken: serving ? (serving.tokenCode || formatTokenCode(queueCfg.tokenPrefix, serving.queueNumber, queueCfg.numberPadding)) : null,
        patientsAhead: isWaiting ? aheadRows.length : 0,
        position: isWaiting ? aheadRows.length + 1 : null,
        estimatedWait,
        clinicName: clinic?.name ?? 'Clinic',
        branchName: mine.branch.name,
        doctorName: mine.doctorProfile.membership.displayName,
        doctorSpecialization: mine.doctorProfile.specialization,
        consultationRoom: mine.consultationRoom ?? sess?.consultationRoom ?? null,
        date: dayIso,
        timezone,
        lastUpdatedAt: now.toISOString(),
      };
    });
  }

  /** Public TV Display snapshot. STRICTLY zero patient names, phones, visit reasons, or medical info. */
  async getPublicDisplay(rawToken: string) {
    const resolved = await this.config.resolveDisplayToken(rawToken);
    if (!resolved) throw AppError.notFound('Display screen');
    const now = new Date();
    return this.db.tenant({ tenantId: resolved.tenantId, userId: '' }, async (tx) => {
      await tx.queueDisplayToken.update({ where: { id: resolved.id }, data: { lastUsedAt: now } });
      const [clinic, branch, queueCfg, settings] = await Promise.all([
        tx.clinic.findUnique({ where: { id: resolved.tenantId }, select: { name: true, timezone: true } }),
        resolved.branchId ? tx.branch.findUnique({ where: { id: resolved.branchId }, select: { name: true } }) : Promise.resolve(null),
        effectiveQueueConfigTx(tx, resolved.tenantId, resolved.branchId),
        settingsOf(tx, resolved.tenantId),
      ]);
      const timezone = clinic?.timezone ?? 'Asia/Kolkata';
      const day = localDay(now, timezone);
      const dateKey = dayToKey(day);

      const rows = await tx.queueEntry.findMany({
        where: {
          tenantId: resolved.tenantId,
          dateKey,
          ...(resolved.branchId ? { branchId: resolved.branchId } : {}),
          ...(resolved.doctorProfileId ? { doctorProfileId: resolved.doctorProfileId } : {}),
          status: { in: ['CHECKED_IN', 'WAITING', 'CALLED', 'IN_CONSULTATION'] },
        },
        select: {
          id: true,
          branchId: true,
          doctorProfileId: true,
          queueNumber: true,
          tokenCode: true,
          status: true,
          priority: true,
          manualOrderOffset: true,
          arrivalAt: true,
          calledAt: true,
          lastRecalledAt: true,
          recallCount: true,
          consultationRoom: true,
          branch: { select: { name: true } },
          doctorProfile: { select: { specialization: true, membership: { select: { displayName: true } } } },
        },
      });

      const docIds = [...new Set(rows.map((r) => r.doctorProfileId))];
      const sessions = docIds.length > 0
        ? await tx.queueSession.findMany({
            where: { tenantId: resolved.tenantId, dateKey, doctorProfileId: { in: docIds } },
            select: { branchId: true, doctorProfileId: true, status: true, consultationRoom: true },
          })
        : [];
      const sessMap = new Map(sessions.map((s) => [`${s.branchId}:${s.doctorProfileId}`, s]));

      const sorted = [...rows].sort((a, b) => {
        if (settings.queuePriorityFirst) {
          const pDiff = priorityRank(a.priority) - priorityRank(b.priority);
          if (pDiff !== 0) return pDiff;
        }
        return a.manualOrderOffset - b.manualOrderOffset || a.arrivalAt.getTime() - b.arrivalAt.getTime() || a.queueNumber - b.queueNumber;
      });

      const grouped = new Map<string, {
        key: string;
        branchName: string;
        doctorName: string;
        specialization: string | null;
        consultationRoom: string | null;
        sessionStatus: string;
        current: { tokenCode: string; status: string; recallCount: number; calledAt: string | null; lastRecalledAt: string | null } | null;
        upcoming: { tokenCode: string; priority: string }[];
        waitingCount: number;
      }>();

      for (const r of sorted) {
        const k = `${r.branchId}:${r.doctorProfileId}`;
        const sess = sessMap.get(k);
        const tokenCode = r.tokenCode || formatTokenCode(queueCfg.tokenPrefix, r.queueNumber, queueCfg.numberPadding);
        const board = grouped.get(k) ?? {
          key: k,
          branchName: r.branch.name,
          doctorName: queueCfg.tvShowDoctorNames ? r.doctorProfile.membership.displayName : 'Consultation',
          specialization: queueCfg.tvShowDoctorNames ? r.doctorProfile.specialization : null,
          consultationRoom: r.consultationRoom ?? sess?.consultationRoom ?? null,
          sessionStatus: sess?.status ?? 'OPEN',
          current: null,
          upcoming: [],
          waitingCount: 0,
        };
        if (r.status === 'IN_CONSULTATION' || (r.status === 'CALLED' && !board.current)) {
          board.current = {
            tokenCode,
            status: r.status,
            recallCount: r.recallCount,
            calledAt: r.calledAt?.toISOString() ?? null,
            lastRecalledAt: r.lastRecalledAt?.toISOString() ?? null,
          };
        } else if (r.status === 'WAITING' || r.status === 'CHECKED_IN') {
          board.waitingCount += 1;
          if (board.upcoming.length < queueCfg.tvShowNextCount) {
            board.upcoming.push({ tokenCode, priority: r.priority });
          }
        }
        grouped.set(k, board);
      }

      const boards = Array.from(grouped.values());
      const featured = boards
        .filter((b) => b.current !== null)
        .sort((a, b) => {
          const aTime = new Date(a.current!.lastRecalledAt ?? a.current!.calledAt ?? 0).getTime();
          const bTime = new Date(b.current!.lastRecalledAt ?? b.current!.calledAt ?? 0).getTime();
          return bTime - aTime;
        })[0] ?? null;

      return {
        clinicName: clinic?.name ?? 'Clinic',
        branchName: branch?.name ?? null,
        date: day,
        timezone,
        theme: queueCfg.tvTheme,
        showDoctorNames: queueCfg.tvShowDoctorNames,
        audioEnabled: queueCfg.tvAudioEnabled,
        rotationSeconds: queueCfg.tvRotationSeconds,
        announcementText: queueCfg.tvAnnouncementText,
        featured,
        boards,
        lastUpdatedAt: now.toISOString(),
      };
    });
  }
}
