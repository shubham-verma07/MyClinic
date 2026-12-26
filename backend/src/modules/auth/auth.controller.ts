import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiCookieAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsString, Length, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { Authenticated, CurrentActor, CurrentPrincipal, Public } from '../../common/access.js';
import type { Actor, AppRequest, Principal } from '../../common/access.js';
import { permissionsFor } from '../../common/permissions.js';
import { NewPassword, NormalizeEmail, RequiredText } from '../../common/validators.js';
import type { Env } from '../../config/env.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { AuthService } from './auth.service.js';
import { SessionService, type ClientInfo, type IssuedTokens } from './session.service.js';

export const REFRESH_COOKIE = 'clinic_refresh';
const COOKIE_PATH = '/api/v1/auth';

class LoginDto {
  @ApiProperty({ example: 'admin@example.com' })
  @NormalizeEmail() @IsEmail() @MaxLength(254)
  email!: string;

  @ApiProperty() @IsString() @Length(1, 128)
  password!: string;
}

class LinkTokenDto {
  @ApiProperty({ description: 'Token from the one-time link' }) @IsString() @Length(43, 43)
  token!: string;
}

class AcceptInvitationDto extends LinkTokenDto {
  @ApiProperty({ description: 'New password, or the existing one if the account has one already' })
  @IsString() @Length(1, 128)
  password!: string;
}

class ResetPasswordDto extends LinkTokenDto {
  @NewPassword()
  password!: string;
}

class ChangePasswordDto {
  @ApiProperty() @IsString() @Length(1, 128)
  currentPassword!: string;

  @NewPassword()
  newPassword!: string;
}

class UpdateMeDto {
  @RequiredText(2, 160)
  fullName!: string;
}

export class AccessTokenResponse {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ description: 'Seconds until the access token expires' }) expiresIn!: number;
}

const clientOf = (req: AppRequest): ClientInfo => ({
  ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id,
});

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Post('login') @HttpCode(200) @Public()
  async login(@Body() dto: LoginDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response): Promise<AccessTokenResponse> {
    await this.limitByIp('login', req, 60);
    return this.respond(res, await this.auth.login(dto.email, dto.password, clientOf(req)));
  }

  /** The refresh cookie is HttpOnly, SameSite=Strict and limited to this path. */
  @Post('refresh') @HttpCode(200) @Public() @ApiCookieAuth(REFRESH_COOKIE)
  async refresh(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response): Promise<AccessTokenResponse> {
    await this.limitByIp('refresh', req, 300);
    return this.respond(res, await this.sessions.refresh(readCookie(req), clientOf(req)));
  }

  @Post('logout') @HttpCode(204) @Public() @ApiCookieAuth(REFRESH_COOKIE)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(readCookie(req), clientOf(req));
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Post('invitations/preview') @HttpCode(200) @Public()
  async previewInvitation(@Body() dto: LinkTokenDto, @Req() req: AppRequest) {
    await this.limitByIp('link', req, 60);
    return this.auth.previewInvitation(dto.token);
  }

  @Post('invitations/accept') @HttpCode(200) @Public()
  async acceptInvitation(
    @Body() dto: AcceptInvitationDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response,
  ): Promise<AccessTokenResponse> {
    await this.limitByIp('link', req, 60);
    return this.respond(res, await this.auth.acceptInvitation(dto.token, dto.password, clientOf(req)));
  }

  @Post('password/reset') @HttpCode(204) @Public()
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() req: AppRequest): Promise<void> {
    await this.limitByIp('link', req, 60);
    await this.auth.resetPassword(dto.token, dto.password, clientOf(req));
  }

  @Post('password/change') @HttpCode(204) @Authenticated()
  changePassword(
    @Body() dto: ChangePasswordDto, @CurrentPrincipal() principal: Principal, @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.auth.changePassword(principal, actor, dto.currentPassword, dto.newPassword);
  }

  @Get('me') @Authenticated()
  me(@CurrentPrincipal() p: Principal) {
    return {
      user: { id: p.userId, email: p.email, fullName: p.fullName, isSuperAdmin: p.isSuperAdmin },
      clinics: p.memberships.map((m) => ({
        id: m.tenantId, name: m.clinicName, slug: m.clinicSlug, status: m.clinicStatus, timezone: m.timezone,
        roles: m.roles, permissions: permissionsFor(m.roles),
      })),
    };
  }

  @Patch('me') @HttpCode(204) @Authenticated()
  updateMe(@Body() dto: UpdateMeDto, @CurrentPrincipal() p: Principal): Promise<void> {
    return this.auth.updateProfile(p.userId, dto.fullName);
  }

  private limitByIp(name: string, req: AppRequest, limit: number) {
    return this.limiter.consume(`ip:${name}:${req.ip}`, limit, 60);
  }

  private respond(res: Response, tokens: IssuedTokens): AccessTokenResponse {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...this.cookieOptions(), expires: tokens.refreshExpiresAt });
    return { accessToken: tokens.accessToken, expiresIn: tokens.expiresIn };
  }

  private cookieOptions() {
    return {
      httpOnly: true, sameSite: 'strict' as const, path: COOKIE_PATH,
      secure: this.config.get('COOKIE_SECURE', { infer: true }) === 'true',
    };
  }
}

function readCookie(req: AppRequest): string | undefined {
  const value: unknown = req.cookies?.[REFRESH_COOKIE];
  return typeof value === 'string' ? value : undefined;
}
