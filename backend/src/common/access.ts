import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader } from '@nestjs/swagger';
import type { Request } from 'express';
import type { ClinicRole, ClinicStatus } from '../generated/prisma/enums.js';
import type { Permission } from './permissions.js';

export const CLINIC_HEADER = 'x-clinic-id';

export type AccessRule =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'super-admin' }
  | { kind: 'clinic'; anyOf: Permission[] };

export const ACCESS_RULE = 'access-rule';

/** Every route needs exactly one of these four. A route without one is refused by AccessGuard. */
export const Public = () => SetMetadata(ACCESS_RULE, { kind: 'public' } satisfies AccessRule);
export const Authenticated = () =>
  applyDecorators(SetMetadata(ACCESS_RULE, { kind: 'authenticated' } satisfies AccessRule), ApiBearerAuth());
export const SuperAdminOnly = () =>
  applyDecorators(SetMetadata(ACCESS_RULE, { kind: 'super-admin' } satisfies AccessRule), ApiBearerAuth());
/** Several permissions: one of them is enough, and the service decides what each may do. */
export const RequirePermission = (...anyOf: Permission[]) =>
  applyDecorators(
    SetMetadata(ACCESS_RULE, { kind: 'clinic', anyOf } satisfies AccessRule),
    ApiBearerAuth(),
    ApiHeader({ name: 'X-Clinic-Id', required: true, description: 'Clinic to act in. Checked against your memberships.' }),
  );

export interface PrincipalMembership {
  membershipId: string;
  tenantId: string;
  clinicName: string;
  clinicSlug: string;
  clinicStatus: ClinicStatus;
  timezone: string;
  roles: ClinicRole[];
  managesSchedules: boolean;
  approvesAppointments: boolean;
}

export interface Principal {
  userId: string;
  sessionId: string;
  email: string;
  fullName: string;
  isSuperAdmin: boolean;
  emailVerified: boolean;
  mfaEnabled: boolean;
  /** This session passed the second factor. */
  mfaVerified: boolean;
  /** Active memberships only. */
  memberships: PrincipalMembership[];
}

/** Who is acting and from where. Passed to services and written to the audit log. */
export interface Actor {
  userId: string;
  name: string;
  isPlatform: boolean;
  ip?: string;
  requestId?: string;
}

/** Built by AccessGuard after the membership check. `tenantId` is therefore trusted. */
export interface ClinicContext extends Actor {
  tenantId: string;
  membershipId: string;
  permissions: Permission[];
}

export interface AppRequest extends Request {
  id: string;
  principal?: Principal;
  clinicContext?: ClinicContext;
}

export const toActor = (req: AppRequest): Actor => ({
  userId: req.principal!.userId,
  name: req.principal!.fullName,
  isPlatform: req.principal!.isSuperAdmin,
  ip: req.ip,
  requestId: req.id,
});

const requestOf = (ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>();

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext) => requestOf(ctx).principal);
export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext) => toActor(requestOf(ctx)));
export const CurrentClinic = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const context = requestOf(ctx).clinicContext;
  if (!context) throw new Error('@CurrentClinic() needs a route with @RequirePermission()');
  return context;
});
