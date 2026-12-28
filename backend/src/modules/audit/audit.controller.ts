import { Controller, Get, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import { BRAND } from '../../common/brand.js';
import { CurrentActor, CurrentClinic, RequirePermission, SuperAdminOnly } from '../../common/access.js';
import type { Actor, ClinicContext } from '../../common/access.js';
import { PageQuery, toPage, toSkipTake } from '../../common/pagination.js';
import { DbService } from '../../database/db.service.js';

class AuditQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Action or prefix, for example "staff" or "staff.invited"' })
  @IsOptional() @IsString() @Matches(/^[a-z_.]{1,80}$/)
  action?: string;
}

class PlatformAuditQuery extends AuditQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  clinicId?: string;
}

const newestFirst = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

@ApiTags('Audit log')
@Controller()
export class AuditController {
  constructor(private readonly db: DbService) {}

  @Get('clinic/audit-logs')
  @RequirePermission('audit:read')
  async clinicLogs(@CurrentClinic() ctx: ClinicContext, @Query() q: AuditQuery) {
    const where = { tenantId: ctx.tenantId, action: q.action ? { startsWith: q.action } : undefined };
    return this.db.tenant(ctx, async (tx) => {
      const total = await tx.auditLog.count({ where });
      const rows = await tx.auditLog.findMany({ where, orderBy: newestFirst, ...toSkipTake(q) });
      // Clinics learn that the platform acted, not which operator or from where.
      const items = rows.map(({ id, action, actorType, actorName, entityType, entityId, metadata, createdAt }) => ({
        id, action, actorType, entityType, entityId, metadata, createdAt,
        actorName: actorType === 'PLATFORM' ? BRAND.admin : actorName,
      }));
      return toPage(items, total, q);
    });
  }

  @Get('platform/audit-logs')
  @SuperAdminOnly()
  async platformLogs(@CurrentActor() actor: Actor, @Query() q: PlatformAuditQuery) {
    const where = { tenantId: q.clinicId, action: q.action ? { startsWith: q.action } : undefined };
    return this.db.platform(actor.userId, async (tx) => {
      const total = await tx.auditLog.count({ where });
      const items = await tx.auditLog.findMany({
        where, orderBy: newestFirst, ...toSkipTake(q), include: { clinic: { select: { id: true, name: true } } },
      });
      return toPage(items, total, q);
    });
  }
}
