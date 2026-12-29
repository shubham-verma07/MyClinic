import { Body, Controller, Get, Injectable, Module, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentClinic, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { UpdateClinicDto } from '../clinics/clinics.dto.js';
import { rethrowClinicCodeError } from '../clinics/clinics.service.js';
import { PrincipalService } from '../identity/principal.service.js';

@Injectable()
export class ClinicProfileService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly principals: PrincipalService,
  ) {}

  get(ctx: ClinicContext) {
    return this.db.tenant(ctx, (tx) => tx.clinic.findUniqueOrThrow({ where: { id: ctx.tenantId } }));
  }

  async update(ctx: ClinicContext, dto: UpdateClinicDto) {
    const { clinic, userIds } = await this.db.tenant(ctx, async (tx) => {
      // Serializes code updates per clinic; Task 5's booking tx locks the clinic row or handles the race via the trigger.
      await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR UPDATE`;
      if (dto.code !== undefined) {
        const current = await tx.clinic.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { code: true } });
        if (dto.code !== current.code) {
          const hasAppointment = await tx.appointment.findFirst({ where: { tenantId: ctx.tenantId }, select: { id: true } });
          if (hasAppointment) {
            throw AppError.conflict('CLINIC_CODE_LOCKED', 'Clinic code cannot be changed after appointments exist.');
          }
        }
      }
      const clinic = await tx.clinic.update({ where: { id: ctx.tenantId }, data: { ...dto } }).catch(rethrowClinicCodeError);
      await this.audit.record(tx, ctx, {
        action: 'clinic.updated', entityType: 'clinic', entityId: ctx.tenantId, tenantId: ctx.tenantId,
        metadata: { fields: Object.entries(dto).filter(([, v]) => v !== undefined).map(([k]) => k) },
      });
      const members = await tx.membership.findMany({ where: { tenantId: ctx.tenantId }, select: { userId: true } });
      return { clinic, userIds: members.map((m) => m.userId) };
    });
    // Clinic name and time zone are part of every member's cached principal.
    await this.principals.invalidate(...userIds);
    return clinic;
  }
}

@ApiTags('Clinic: profile')
@Controller('clinic/profile')
export class ClinicProfileController {
  constructor(private readonly profile: ClinicProfileService) {}

  @Get() @RequirePermission('clinic:read')
  get(@CurrentClinic() ctx: ClinicContext) {
    return this.profile.get(ctx);
  }

  @Patch() @RequirePermission('clinic:update')
  update(@CurrentClinic() ctx: ClinicContext, @Body() dto: UpdateClinicDto) {
    return this.profile.update(ctx, dto);
  }
}

@Module({ controllers: [ClinicProfileController], providers: [ClinicProfileService] })
export class ClinicProfileModule {}
