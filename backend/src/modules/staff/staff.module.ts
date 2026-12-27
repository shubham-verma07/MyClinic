import { Module } from '@nestjs/common';
import { MembershipInviter } from './membership-inviter.js';
import { StaffController } from './staff.controller.js';
import { StaffService } from './staff.service.js';

@Module({ controllers: [StaffController], providers: [StaffService, MembershipInviter], exports: [MembershipInviter, StaffService] })
export class StaffModule {}
