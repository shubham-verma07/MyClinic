import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentActor, SuperAdminOnly } from '../../common/access.js';
import type { Actor } from '../../common/access.js';
import { ClinicAdminDto, ClinicQuery, CreateClinicDto, UpdateClinicDto } from './clinics.dto.js';
import { ClinicsService } from './clinics.service.js';

@ApiTags('Platform: clinics')
@SuperAdminOnly()
@Controller('platform/clinics')
export class ClinicsController {
  constructor(private readonly clinics: ClinicsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() q: ClinicQuery) {
    return this.clinics.list(actor, q);
  }

  /** Registers a clinic and returns a one-time invitation link for its first admin. */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateClinicDto) {
    return this.clinics.create(actor, dto);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.clinics.get(actor, id);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateClinicDto) {
    return this.clinics.update(actor, id, dto);
  }

  @Post(':id/suspend') @HttpCode(200)
  suspend(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.clinics.setStatus(actor, id, 'SUSPENDED');
  }

  @Post(':id/reactivate') @HttpCode(200)
  reactivate(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.clinics.setStatus(actor, id, 'ACTIVE');
  }

  @Post(':id/admins')
  inviteAdmin(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ClinicAdminDto) {
    return this.clinics.inviteAdmin(actor, id, dto);
  }

  @Post(':id/admins/:membershipId/invitation')
  renewInvitation(
    @CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ) {
    return this.clinics.renewAdminInvitation(actor, id, membershipId);
  }

  @Post(':id/admins/:membershipId/password-reset')
  resetPassword(
    @CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ) {
    return this.clinics.issueAdminPasswordReset(actor, id, membershipId);
  }
}
