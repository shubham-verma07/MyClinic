import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentClinic, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { InviteStaffDto, StaffQuery, UpdateStaffDto } from './staff.dto.js';
import { StaffService } from './staff.service.js';

@ApiTags('Clinic: staff')
@Controller('clinic/staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get() @RequirePermission('staff:read')
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: StaffQuery) {
    return this.staff.list(ctx, q);
  }

  /** Returns a one-time invitation link. It is shown once and must be passed on by the admin. */
  @Post() @RequirePermission('staff:manage')
  invite(@CurrentClinic() ctx: ClinicContext, @Body() dto: InviteStaffDto) {
    return this.staff.invite(ctx, dto);
  }

  @Get(':id') @RequirePermission('staff:read')
  get(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.get(ctx, id);
  }

  @Patch(':id') @RequirePermission('staff:manage')
  update(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto) {
    return this.staff.update(ctx, id, dto);
  }

  @Post(':id/disable') @HttpCode(200) @RequirePermission('staff:manage')
  disable(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.disable(ctx, id);
  }

  @Post(':id/enable') @HttpCode(200) @RequirePermission('staff:manage')
  enable(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.enable(ctx, id);
  }

  @Post(':id/invitation') @RequirePermission('staff:manage')
  renewInvitation(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.renewInvitation(ctx, id);
  }
}
