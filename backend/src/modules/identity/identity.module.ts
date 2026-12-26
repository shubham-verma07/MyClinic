import { Global, Module } from '@nestjs/common';
import { IdentityService } from './identity.service.js';
import { PasswordService } from './password.service.js';
import { PrincipalService } from './principal.service.js';

@Global()
@Module({
  providers: [IdentityService, PasswordService, PrincipalService],
  exports: [IdentityService, PasswordService, PrincipalService],
})
export class IdentityModule {}
