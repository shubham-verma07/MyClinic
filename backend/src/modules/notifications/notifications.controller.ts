import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Authenticated, CLINIC_HEADER, CurrentClinic, CurrentPrincipal, RequirePermission, type ClinicContext, type Principal } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import {
  ActivateTemplateDto,
  ConfigureProviderDto,
  CreateAutomationRuleDto,
  CreateTemplateDto,
  DeliveryLogQuery,
  EscalationQuery,
  NotificationListQuery,
  NotificationPreferenceQuery,
  PreviewTemplateDto,
  ResolveEscalationDto,
  TemplateQuery,
  UpdateAutomationRuleDto,
  UpdateNotificationPreferencesDto,
  UpdateTemplateDto,
} from './notifications.dto.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'List in-app notifications for the signed-in user (clinic or platform scope).' })
  list(
    @CurrentPrincipal() principal: Principal,
    @Headers(CLINIC_HEADER) clinicId: string | undefined,
    @Query() query: NotificationListQuery,
  ) {
    return this.service.listInApp(principal, clinicId, query);
  }

  @Get('unread-count')
  @Authenticated()
  @ApiOperation({ summary: 'Get unread in-app notification count.' })
  unreadCount(
    @CurrentPrincipal() principal: Principal,
    @Headers(CLINIC_HEADER) clinicId: string | undefined,
  ) {
    return this.service.unreadCount(principal, clinicId);
  }

  @Post(':id/read')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'Mark one in-app notification as read.' })
  markRead(
    @CurrentPrincipal() principal: Principal,
    @Headers(CLINIC_HEADER) clinicId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.markRead(principal, clinicId, id);
  }

  @Post('read-all')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'Mark all unread in-app notifications as read.' })
  markAllRead(
    @CurrentPrincipal() principal: Principal,
    @Headers(CLINIC_HEADER) clinicId: string | undefined,
  ) {
    return this.service.markAllRead(principal, clinicId);
  }
}

@ApiTags('notifications')
@Controller('notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @RequirePermission('clinic:read')
  @ApiOperation({ summary: 'Get communication preferences for the current user or a specified patient.' })
  get(@CurrentClinic() ctx: ClinicContext, @Query() query: NotificationPreferenceQuery) {
    return this.service.getPreferences(ctx, query.patientId);
  }

  @Put()
  @RequirePermission('clinic:read')
  @ApiOperation({ summary: 'Update communication preferences for the current user or a specified patient.' })
  update(@CurrentClinic() ctx: ClinicContext, @Body() dto: UpdateNotificationPreferencesDto) {
    return this.service.updatePreferences(ctx, dto);
  }
}

@ApiTags('notifications')
@Controller('notification-templates')
export class NotificationTemplatesController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List clinic notification templates.' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() query: TemplateQuery) {
    return this.service.listTemplates(ctx, query);
  }

  @Post()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Create a notification template with allow-listed variables.' })
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateTemplateDto) {
    return this.service.createTemplate(ctx, dto);
  }

  @Patch(':id')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Edit a notification template.' })
  update(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTemplateDto) {
    return this.service.updateTemplate(ctx, id, dto);
  }

  @Post(':id/preview')
  @HttpCode(200)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Render a safe preview of a notification template using sample data.' })
  preview(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PreviewTemplateDto) {
    return this.service.previewTemplate(ctx, id, dto);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Activate a notification template (optionally marking Meta approval).' })
  activate(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ActivateTemplateDto) {
    return this.service.setTemplateActive(ctx, id, true, dto);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Deactivate a notification template.' })
  deactivate(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.setTemplateActive(ctx, id, false);
  }
}

@ApiTags('notifications')
@Controller('automation-rules')
export class AutomationRulesController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List event-condition-action automation rules.' })
  list(@CurrentClinic() ctx: ClinicContext) {
    return this.service.listRules(ctx);
  }

  @Post()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Create a declarative automation rule.' })
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateAutomationRuleDto) {
    return this.service.createRule(ctx, dto);
  }

  @Patch(':id')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Update an automation rule.' })
  update(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAutomationRuleDto) {
    return this.service.updateRule(ctx, id, dto);
  }

  @Post(':id/enable')
  @HttpCode(200)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Enable an automation rule.' })
  enable(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.setRuleEnabled(ctx, id, true);
  }

  @Post(':id/disable')
  @HttpCode(200)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Disable an automation rule.' })
  disable(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.setRuleEnabled(ctx, id, false);
  }
}

@ApiTags('notifications')
@Controller('notification-deliveries')
export class NotificationDeliveriesController {
  constructor(private readonly service: NotificationsService) {}

  @Get('summary')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Get notification delivery KPIs (sent, delivered, retrying, failed, exhausted, consent-blocked, escalations).' })
  summary(@CurrentClinic() ctx: ClinicContext) {
    return this.service.deliverySummary(ctx);
  }

  @Get('failures')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List failed, retrying, exhausted, and consent-blocked notification deliveries.' })
  failures(@CurrentClinic() ctx: ClinicContext, @Query() query: DeliveryLogQuery) {
    return this.service.listDeliveryFailures(ctx, query);
  }

  @Get('dead-letter')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List exhausted (dead-letter queue) notification deliveries awaiting manual review.' })
  deadLetter(@CurrentClinic() ctx: ClinicContext, @Query() query: DeliveryLogQuery) {
    return this.service.listDeadLetterDeliveries(ctx, query);
  }

  @Get('escalations')
  @RequirePermission('clinic:update', 'appointment:manage')
  @ApiOperation({ summary: 'List critical notification delivery failure escalations for clinic staff.' })
  escalations(@CurrentClinic() ctx: ClinicContext, @Query() query: EscalationQuery) {
    return this.service.listEscalations(ctx, query);
  }

  @Post('escalations/:id/resolve')
  @HttpCode(200)
  @RequirePermission('clinic:update', 'appointment:manage')
  @ApiOperation({ summary: 'Acknowledge or resolve a delivery failure escalation with an optional internal note.' })
  resolveEscalation(
    @CurrentClinic() ctx: ClinicContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveEscalationDto,
  ) {
    return this.service.resolveEscalation(ctx, id, dto);
  }

  @Get()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List paginated outbound notification delivery logs.' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() query: DeliveryLogQuery) {
    return this.service.listDeliveries(ctx, query);
  }

  @Get(':id')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Get one outbound notification delivery log entry.' })
  get(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getDelivery(ctx, id);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @RequirePermission('clinic:update', 'appointment:manage')
  @ApiOperation({ summary: 'Queue a failed notification delivery for retry.' })
  retry(@CurrentClinic() ctx: ClinicContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.retryDelivery(ctx, id);
  }
}

@ApiTags('notifications')
@Controller('notification-providers')
export class NotificationProvidersController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List configured Email, SMS, and WhatsApp provider statuses (never exposes secrets).' })
  list(@CurrentClinic() ctx: ClinicContext) {
    return this.service.listProviders(ctx);
  }

  @Put(':channel')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Configure encrypted Email or SMS provider credentials.' })
  configure(
    @CurrentClinic() ctx: ClinicContext,
    @Param('channel') rawChannel: string,
    @Body() dto: ConfigureProviderDto,
  ) {
    const channel = rawChannel.toUpperCase();
    if (channel !== 'EMAIL' && channel !== 'SMS') {
      throw AppError.badRequest('INVALID_CHANNEL', 'Only EMAIL and SMS are configured here. Use /api/v1/integrations/whatsapp for WhatsApp.');
    }
    return this.service.configureProvider(ctx, channel, dto);
  }

  @Delete(':channel')
  @HttpCode(204)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Disable and wipe encrypted Email or SMS provider credentials.' })
  async disable(@CurrentClinic() ctx: ClinicContext, @Param('channel') rawChannel: string): Promise<void> {
    const channel = rawChannel.toUpperCase();
    if (channel !== 'EMAIL' && channel !== 'SMS') {
      throw AppError.badRequest('INVALID_CHANNEL', 'Only EMAIL and SMS are managed here.');
    }
    await this.service.disableProvider(ctx, channel);
  }
}
