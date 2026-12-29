import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { RequiredText } from '../../common/validators.js';
import { WhatsappDirection, WhatsappMessageStatus } from '../../generated/prisma/enums.js';

export class ConfigureWhatsappDto {
  @RequiredText(4, 64)
  wabaId!: string;

  @RequiredText(4, 64)
  phoneNumberId!: string;

  @RequiredText(7, 20)
  @Matches(/^\+?[\d\s()-]{7,20}$/, { message: 'Enter a valid WhatsApp business phone number' })
  displayPhone!: string;

  @ApiPropertyOptional({ description: 'Meta permanent system user access token (write-only, encrypted at rest)' })
  @IsOptional() @IsString() @MinLength(16) @MaxLength(2048)
  accessToken?: string;

  @ApiPropertyOptional({ description: 'Meta app secret for X-Hub-Signature-256 verification (write-only, encrypted at rest)' })
  @IsOptional() @IsString() @MinLength(8) @MaxLength(512)
  appSecret?: string;

  @ApiPropertyOptional({ description: 'Custom webhook verify token; hashed before storage (leave blank to keep existing)' })
  @IsOptional() @IsString() @MinLength(12) @MaxLength(128)
  verifyToken?: string;

  @ApiPropertyOptional({ description: 'Generate and return a new one-time webhook verify token' })
  @IsOptional() @IsBoolean()
  rotateVerifyToken?: boolean;

  @ApiPropertyOptional({ example: 'v22.0' })
  @IsOptional() @Matches(/^v\d{1,2}\.\d{1,2}$/, { message: 'apiVersion must look like v22.0' })
  apiVersion?: string;
}

export class SendWhatsappTestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  patientId!: string;

  @RequiredText(1, 80)
  template!: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional() @IsObject()
  variables?: Record<string, string>;
}

export class WhatsappMessageQuery extends PageQuery {
  @ApiPropertyOptional({ enum: WhatsappDirection })
  @IsOptional() @IsIn(Object.values(WhatsappDirection))
  direction?: WhatsappDirection;

  @ApiPropertyOptional({ enum: WhatsappMessageStatus })
  @IsOptional() @IsIn(Object.values(WhatsappMessageStatus))
  status?: WhatsappMessageStatus;
}
