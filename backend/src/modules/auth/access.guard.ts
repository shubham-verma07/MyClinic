import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import {
  ACCESS_RULE, CLINIC_HEADER, toActor, type AccessRule, type AppRequest, type ClinicContext, type Principal,
} from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { permissionsFor, type Permission } from '../../common/permissions.js';
import type { Env } from '../../config/env.js';
import { PrincipalService } from '../identity/principal.service.js';

export interface AccessTokenClaims {
  sub: string;
  sid: string;
}

/** Global guard: authentication, platform access, clinic membership and permissions. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly principals: PrincipalService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
      context.getHandler(), context.getClass(),
    ]);
    // Deny by default: forgetting a decorator must never open a route.
    if (!rule) throw AppError.forbidden('NO_ACCESS_RULE', 'This action is not available.');
    if (rule.kind === 'public') return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const principal = await this.authenticate(req);
    req.principal = principal;

    if (rule.kind === 'super-admin' && !principal.isSuperAdmin) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to do this.');
    }
    if (rule.kind === 'super-admin' && !principal.mfaVerified && this.config.get('SUPER_ADMIN_MFA', { infer: true }) === 'required') {
      throw AppError.forbidden('MFA_REQUIRED', 'Turn on two-step sign-in in your account first.');
    }
    if (rule.kind === 'clinic') req.clinicContext = this.enterClinic(req, principal, rule.anyOf);
    return true;
  }

  private async authenticate(req: AppRequest): Promise<Principal> {
    const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) throw AppError.unauthorized('UNAUTHENTICATED', 'Sign in to continue.');
    let claims: AccessTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessTokenClaims>(token);
    } catch {
      throw AppError.unauthorized('TOKEN_INVALID', 'Your session has expired. Sign in again.');
    }
    const principal = await this.principals.resolve(claims.sub, claims.sid);
    if (!principal) throw AppError.unauthorized('SESSION_ENDED', 'Your session has ended. Sign in again.');
    return principal;
  }

  /** The header only selects among the caller's own memberships; it grants nothing. */
  private enterClinic(req: AppRequest, principal: Principal, anyOf: Permission[]): ClinicContext {
    const clinicId = req.headers[CLINIC_HEADER];
    if (typeof clinicId !== 'string' || !isUUID(clinicId)) {
      throw AppError.badRequest('CLINIC_REQUIRED', 'Choose a clinic first.');
    }
    const membership = principal.memberships.find((m) => m.tenantId === clinicId.toLowerCase());
    // Same answer for "no such clinic" and "not your clinic".
    if (!membership) throw AppError.forbidden('CLINIC_ACCESS_DENIED', 'You do not have access to this clinic.');
    if (membership.clinicStatus !== 'ACTIVE') {
      throw AppError.forbidden('CLINIC_SUSPENDED', 'This clinic is suspended. Contact support.');
    }
    const permissions = permissionsFor(membership.roles, membership.managesSchedules, membership.approvesAppointments);
    if (!anyOf.some((p) => permissions.includes(p))) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to do this.');
    }
    return { ...toActor(req), tenantId: membership.tenantId, membershipId: membership.membershipId, permissions };
  }
}
