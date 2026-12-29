import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentActor, CurrentClinic, RequirePermission, SuperAdminOnly } from '../../common/access.js';
import type { Actor, ClinicContext } from '../../common/access.js';
import { AssignSubscriptionDto, CreatePlanDto, UpdatePlanDto } from './billing.dto.js';
import { BillingService } from './billing.service.js';

@ApiTags('Platform: billing')
@SuperAdminOnly()
@Controller('platform/billing')
export class PlatformBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('plans')
  @ApiOperation({ summary: 'List all platform subscription plans' })
  plans(@CurrentActor() actor: Actor) {
    return this.billing.listPlans(actor.userId);
  }

  @Post('plans')
  @ApiOperation({ summary: 'Create a platform subscription plan' })
  createPlan(@CurrentActor() actor: Actor, @Body() dto: CreatePlanDto) {
    return this.billing.createPlan(actor, dto);
  }

  @Patch('plans/:id')
  @ApiOperation({ summary: 'Update a platform subscription plan' })
  updatePlan(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlanDto) {
    return this.billing.updatePlan(actor, id, dto);
  }

  @Get('clinics/:id/subscription')
  @ApiOperation({ summary: 'Get the current subscription for a clinic' })
  clinicSubscription(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.getPlatformSubscription(actor.userId, id);
  }

  @Put('clinics/:id/subscription')
  @ApiOperation({ summary: 'Assign or update a clinic subscription plan and status' })
  assignSubscription(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignSubscriptionDto,
  ) {
    return this.billing.assignSubscription(actor, id, dto);
  }
}

@ApiTags('Clinic: billing')
@Controller('clinic/billing')
export class ClinicBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('subscription')
  @RequirePermission('clinic:read')
  @ApiOperation({ summary: 'View the current clinic subscription plan, limits and live usage counts' })
  subscription(@CurrentClinic() ctx: ClinicContext) {
    return this.billing.getClinicSubscription(ctx);
  }
}
