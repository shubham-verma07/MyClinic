import { Module } from '@nestjs/common';
import { StaffModule } from '../staff/staff.module.js';
import { ClinicsController } from './clinics.controller.js';
import { ClinicsService } from './clinics.service.js';

@Module({ imports: [StaffModule], controllers: [ClinicsController], providers: [ClinicsService] })
export class ClinicsModule {}
