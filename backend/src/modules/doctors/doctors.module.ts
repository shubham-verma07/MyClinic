import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentClinic, RequirePermission } from '../../common/access.js';
import type { AppRequest, ClinicContext } from '../../common/access.js';
import { StaffModule } from '../staff/staff.module.js';
import { CreateDoctorDto, DoctorQuery, PHOTO_TYPES, UpdateDoctorDto } from './doctors.dto.js';
import { DoctorsService } from './doctors.service.js';

@ApiTags('Doctors')
@Controller('doctors')
export class DoctorsController {
  constructor(private readonly doctors: DoctorsService) {}

  @Get() @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Doctors you may see', description: 'Admins: all. Receptionists: at their branches. Doctors: themselves.' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: DoctorQuery) {
    return this.doctors.list(ctx, q);
  }

  @Post() @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Add a doctor', description: 'Invites a new person, or makes a staff member a doctor.' })
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateDoctorDto) {
    return this.doctors.create(ctx, dto);
  }

  // Before ':id', which would take "me" for an ID
  @Get('me') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Your own doctor profile; 404 for everybody else' })
  own(@CurrentClinic() ctx: ClinicContext) {
    return this.doctors.own(ctx);
  }

  @Get(':id') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'One doctor, with the current availability' })
  get(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.doctors.get(ctx, id);
  }

  @Patch(':id') @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Change profile, contact details or branches' })
  update(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDoctorDto) {
    return this.doctors.update(ctx, id, dto);
  }

  @Post(':id/activate') @HttpCode(200) @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Take appointments again' })
  activate(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.doctors.setActive(ctx, id, true);
  }

  @Post(':id/deactivate') @HttpCode(200) @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Take no new appointments', description: 'Existing ones stay and appear under schedule conflicts. Sign-in is not affected.' })
  deactivate(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.doctors.setActive(ctx, id, false);
  }

  @Get(':id/photo') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Profile picture' })
  async photo(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const { contentType, bytes } = await this.doctors.photo(ctx, id);
    // Never shown as a page of its own
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(bytes, { type: contentType, disposition: 'inline' });
  }

  @Put(':id/photo') @HttpCode(204) @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Set the profile picture', description: 'Raw image bytes, up to 300 KB.' })
  @ApiConsumes(...PHOTO_TYPES) @ApiBody({ schema: { type: 'string', format: 'binary' } })
  setPhoto(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) {
    return this.doctors.setPhoto(ctx, id, req.body);
  }

  @Delete(':id/photo') @HttpCode(204) @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Remove the profile picture' })
  removePhoto(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.doctors.removePhoto(ctx, id);
  }
}

@Module({ imports: [StaffModule], controllers: [DoctorsController], providers: [DoctorsService] })
export class DoctorsModule {}
