import { Body, Controller, Get, Inject, Injectable, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { CurrentClinic, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { IfPresent, NullablePhone, NullableText, PatchText, RequiredText } from '../../common/validators.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ENTITLEMENTS, type Entitlements } from '../billing/billing.port.js';

/** Safety cap: the list is not paginated because clinics have a handful of branches. */
const MAX_BRANCHES = 100;

class BranchDetailsDto {
  @NullablePhone() phone?: string | null;
  @NullableText(255) addressLine?: string | null;
  @NullableText(100) city?: string | null;
  @NullableText(100) state?: string | null;
  @NullableText(12) postalCode?: string | null;
}

export class CreateBranchDto extends BranchDetailsDto {
  @RequiredText(2, 120) name!: string;
}

export class UpdateBranchDto extends BranchDetailsDto {
  @PatchText(2, 120) name?: string;

  @ApiPropertyOptional() @IfPresent() @IsBoolean()
  isActive?: boolean;
}

@Injectable()
export class BranchesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
  ) {}

  list(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.branch.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        take: MAX_BRANCHES,
        include: { _count: { select: { staff: true } } },
      });
      return rows.map(({ _count, ...branch }) => ({ ...branch, staffCount: _count.staff }));
    });
  }

  async create(ctx: ClinicContext, dto: CreateBranchDto) {
    const limits = await this.entitlements.limitsFor(ctx.tenantId);
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR UPDATE`;
      const totalBranches = await tx.branch.count({ where: { tenantId: ctx.tenantId } });
      if (totalBranches >= MAX_BRANCHES) {
        throw AppError.conflict('BRANCH_LIMIT', `A clinic can have up to ${MAX_BRANCHES} branches.`);
      }
      if (limits.maxBranches !== null) {
        const activeBranches = await tx.branch.count({ where: { tenantId: ctx.tenantId, isActive: true } });
        if (activeBranches >= limits.maxBranches) {
          throw AppError.conflict('PLAN_LIMIT_REACHED', `Your current plan allows up to ${limits.maxBranches} active branches.`);
        }
      }
      await this.assertNameFree(tx, ctx, dto.name);
      const branch = await tx.branch.create({ data: { ...dto, tenantId: ctx.tenantId } });
      await this.audit.record(tx, ctx, {
        action: 'branch.created', entityType: 'branch', entityId: branch.id, tenantId: ctx.tenantId, metadata: { name: branch.name },
      });
      return branch;
    });
  }

  async update(ctx: ClinicContext, id: string, dto: UpdateBranchDto) {
    const limits = dto.isActive === true ? await this.entitlements.limitsFor(ctx.tenantId) : null;
    return this.db.tenant(ctx, async (tx) => {
      if (limits?.maxBranches !== null && limits?.maxBranches !== undefined) {
        await tx.$queryRaw`SELECT id FROM clinics WHERE id = ${ctx.tenantId}::uuid FOR UPDATE`;
      }
      const existing = await tx.branch.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Branch');
      if (!existing.isActive && dto.isActive === true && limits && limits.maxBranches !== null) {
        const activeBranches = await tx.branch.count({ where: { tenantId: ctx.tenantId, isActive: true } });
        if (activeBranches >= limits.maxBranches) {
          throw AppError.conflict('PLAN_LIMIT_REACHED', `Your current plan allows up to ${limits.maxBranches} active branches.`);
        }
      }
      if (dto.name && dto.name !== existing.name) await this.assertNameFree(tx, ctx, dto.name);
      const branch = await tx.branch.update({ where: { id, tenantId: ctx.tenantId }, data: { ...dto } });
      await this.audit.record(tx, ctx, {
        action: 'branch.updated', entityType: 'branch', entityId: id, tenantId: ctx.tenantId,
        metadata: { name: branch.name, fields: Object.entries(dto).filter(([, v]) => v !== undefined).map(([k]) => k) },
      });
      return branch;
    });
  }

  private async assertNameFree(tx: Tx, ctx: ClinicContext, name: string): Promise<void> {
    const taken = await tx.branch.findFirst({ where: { tenantId: ctx.tenantId, name }, select: { id: true } });
    if (taken) throw AppError.conflict('BRANCH_NAME_TAKEN', 'Another branch already has this name.');
  }
}

@ApiTags('Clinic: branches')
@Controller('clinic/branches')
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get() @RequirePermission('branch:read')
  list(@CurrentClinic() ctx: ClinicContext) {
    return this.branches.list(ctx);
  }

  @Post() @RequirePermission('branch:manage')
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateBranchDto) {
    return this.branches.create(ctx, dto);
  }

  /** Branches are closed (isActive = false), never deleted: later records refer to them. */
  @Patch(':id') @RequirePermission('branch:manage')
  update(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBranchDto) {
    return this.branches.update(ctx, id, dto);
  }
}

@Module({ controllers: [BranchesController], providers: [BranchesService] })
export class BranchesModule {}
