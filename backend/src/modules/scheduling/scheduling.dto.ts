import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches,
  Max, Min, ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NullableText, PatchText, RequiredText } from '../../common/validators.js';
import { BreakKind, DoctorSelfService, LeaveCategory, LeaveDuration, RequestStatus } from '../../generated/prisma/enums.js';
import { IsDay, IsTime, OptionalDay, OptionalTime } from './time.js';

const Weekday = () => ApiProperty({ minimum: 1, maximum: 7, description: '1 = Monday, 7 = Sunday' });
const parseQueryBool = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class BreakDto {
  @IsTime() start!: string;
  @IsTime() end!: string;
  @ApiProperty({ enum: BreakKind }) @IsEnum(BreakKind) kind!: BreakKind;
  @NullableText(80) label?: string | null;
}

export class DaySessionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @IsTime() start!: string;
  @IsTime() end!: string;

  @ApiPropertyOptional({ type: [BreakDto] })
  @IfPresent() @IsArray() @ArrayMaxSize(12) @ValidateNested({ each: true }) @Type(() => BreakDto)
  breaks?: BreakDto[];
}

export class WeekSessionDto extends DaySessionDto {
  @Weekday() @IsInt() @Min(1) @Max(7) weekday!: number;
}

const OwnSize = (min: number, max: number) => (target: object, key: string) => {
  ApiPropertyOptional({ minimum: min, maximum: max, nullable: true, type: Number, description: "Omit or null: the doctor's own value" })(target, key);
  IsOptional()(target, key); IsInt()(target, key); Min(min)(target, key); Max(max)(target, key);
};

export class PutScheduleDto {
  @ApiProperty({ type: [WeekSessionDto], description: 'The whole week. Weekdays without an entry are days off.' })
  @IsArray() @ArrayMaxSize(56) @ValidateNested({ each: true }) @Type(() => WeekSessionDto)
  sessions!: WeekSessionDto[];

  /** First day of these hours. Default: today. */
  @OptionalDay() effectiveFrom?: string;
  /** Last day. Without it they apply until further notice. */
  @OptionalDay() effectiveTo?: string;

  @OwnSize(5, 240) consultationMinutes?: number | null;
  @OwnSize(0, 120) bufferMinutes?: number | null;
  @OwnSize(5, 480) slotIntervalMinutes?: number | null;
  @NullableText(500) note?: string | null;
}

export class CreateOverrideDto {
  @IsDay() date!: string;

  @ApiProperty({ type: [DaySessionDto], description: 'Hours on this date. Empty: a day off.' })
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => DaySessionDto)
  sessions!: DaySessionDto[];

  @NullableText(500) note?: string | null;
}

export class CreateBreakDto extends BreakDto {
  @Weekday() @IsInt() @Min(1) @Max(7) weekday!: number;
}

export class UpdateBreakDto {
  @OptionalTime() start?: string;
  @OptionalTime() end?: string;
  @ApiPropertyOptional({ enum: BreakKind }) @IfPresent() @IsEnum(BreakKind) kind?: BreakKind;
  @NullableText(80) label?: string | null;
}

export class DecisionDto {
  @NullableText(500) note?: string | null;
}

export const HALVES = ['FIRST', 'SECOND'] as const;

export class UpdateLeaveDto {
  @ApiPropertyOptional({ enum: LeaveDuration }) @IfPresent() @IsEnum(LeaveDuration) duration?: LeaveDuration;
  @ApiPropertyOptional({ enum: LeaveCategory }) @IfPresent() @IsEnum(LeaveCategory) category?: LeaveCategory;
  @OptionalDay() startDate?: string;
  /** Full days only. Default: the start date. */
  @OptionalDay() endDate?: string;
  @ApiPropertyOptional({ enum: HALVES, description: 'For HALF_DAY' }) @IfPresent() @IsIn(HALVES) half?: (typeof HALVES)[number];
  /** For CUSTOM */
  @OptionalTime() start?: string;
  /** For CUSTOM */
  @OptionalTime() end?: string;
  @NullableText(500) note?: string | null;
}

export class CreateLeaveDto extends UpdateLeaveDto {
  @ApiProperty({ enum: LeaveDuration }) @IsEnum(LeaveDuration) declare duration: LeaveDuration;
  @ApiProperty({ enum: LeaveCategory }) @IsEnum(LeaveCategory) declare category: LeaveCategory;
  @IsDay() declare startDate: string;
}

export class LeaveQuery extends PageQuery {
  @ApiPropertyOptional({ enum: RequestStatus }) @IsOptional() @IsEnum(RequestStatus) status?: RequestStatus;
  /** Leaves that touch the range */
  @OptionalDay() from?: string;
  @OptionalDay() to?: string;
}

export class ClinicLeaveQuery extends LeaveQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() doctorId?: string;
}

export class CreateHolidayDto {
  @RequiredText(2, 120) name!: string;
  @IsDay() date!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String, description: 'null: the whole clinic' }) @IsOptional() @IsUUID() branchId?: string | null;
  @ApiPropertyOptional({ description: 'Repeats every year on the same date' }) @IfPresent() @IsBoolean() isAnnual?: boolean;
  @NullableText(500) description?: string | null;
}

export class UpdateHolidayDto {
  @PatchText(2, 120) name?: string;
  @OptionalDay() date?: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String }) @IsOptional() @IsUUID() branchId?: string | null;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() isAnnual?: boolean;
  @ApiPropertyOptional({ description: 'false: the day is a normal working day again' }) @IfPresent() @IsBoolean() isActive?: boolean;
  @NullableText(500) description?: string | null;
}

export class HolidayQuery extends PageQuery {
  @ApiPropertyOptional({ minimum: 2000, maximum: 2099 }) @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2099) year?: number;
  /** Holidays of this branch and of the whole clinic */
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}

export class AvailabilityQuery {
  /** Default: today */
  @OptionalDay() from?: string;
  /** Default: six days after `from`. At most 31 days in all. */
  @OptionalDay() to?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ minimum: 5, maximum: 240, description: 'Minutes, if not the usual consultation' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240)
  duration?: number;
}

export class CalendarQuery extends PageQuery {
  /** Any day of the period. Default: today */
  @OptionalDay() date?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ type: Boolean, description: 'Include cancelled appointments' })
  @IsOptional() @Transform(parseQueryBool) @IsBoolean()
  includeCancelled?: boolean;
}

export class AppointmentTypeDto {
  @ApiProperty({ example: 'CONSULTATION', maxLength: 60 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @Length(1, 60)
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, { message: 'code may contain letters, digits, hyphens and underscores' })
  code!: string;

  @RequiredText(1, 100)
  label!: string;

  @ApiProperty({ minimum: 5, maximum: 240 })
  @IsInt() @Min(5) @Max(240)
  durationMinutes!: number;
}

export class SettingsDto {
  @ApiPropertyOptional({ enum: DoctorSelfService, description: 'What doctors may do with their own leave' })
  @IfPresent() @IsEnum(DoctorSelfService) doctorLeave?: DoctorSelfService;
  @ApiPropertyOptional({ enum: DoctorSelfService, description: 'What doctors may do with their own hours' })
  @IfPresent() @IsEnum(DoctorSelfService) doctorSchedule?: DoctorSelfService;
  /** Where a half day of leave begins or ends */
  @OptionalTime() halfDayTime?: string;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() allowDuplicateRegistration?: boolean;
  @ApiPropertyOptional({ minimum: 5, maximum: 1440, default: 15, description: 'Minutes before a pending appointment expires' })
  @IfPresent() @IsInt() @Min(5) @Max(1440) approvalExpiryMinutes?: number;
  @ApiPropertyOptional({ enum: DoctorSelfService, default: 'APPROVAL', description: 'What doctors and external requests may do to reschedule an appointment' })
  @IfPresent() @IsEnum(DoctorSelfService) reschedulePolicy?: DoctorSelfService;
  @ApiPropertyOptional({ minimum: 0, maximum: 20, default: 3 })
  @IfPresent() @IsInt() @Min(0) @Max(20) maxReschedulesPerAppointment?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 10080, default: 60, description: 'Minutes before start after which patients cannot self-cancel' })
  @IfPresent() @IsInt() @Min(0) @Max(10080) patientCancelCutoffMinutes?: number;
  @ApiPropertyOptional({ default: false, description: 'Whether patients must provide a reason when cancelling via self-service' })
  @IfPresent() @IsBoolean() requireCancelReason?: boolean;
  @ApiPropertyOptional({ default: true, description: 'Whether staff-created appointments wait for approval' })
  @IfPresent() @IsBoolean() requireApprovalForStaff?: boolean;
  @ApiPropertyOptional({ default: true, description: 'Whether external bookings wait for approval' })
  @IfPresent() @IsBoolean() requireApprovalForExternal?: boolean;
  @ApiPropertyOptional({ minimum: 5, maximum: 1440, default: 15, description: 'Minutes before a waitlist offer expires' })
  @IfPresent() @IsInt() @Min(5) @Max(1440) waitlistOfferExpiryMinutes?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 20, description: 'Max walk-in appointments per doctor per day' })
  @IfPresent() @IsInt() @Min(1) @Max(200) walkInDailyCapacityPerDoctor?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 240, default: 30, description: 'Minutes before appointment start when check-in opens' })
  @IfPresent() @IsInt() @Min(0) @Max(240) earlyCheckInMinutes?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 180, default: 15, description: 'Late-arrival grace period in minutes' })
  @IfPresent() @IsInt() @Min(0) @Max(180) lateGraceMinutes?: number;
  @ApiPropertyOptional({ default: false, description: 'Enable verified WhatsApp/QR/link self check-in' })
  @IfPresent() @IsBoolean() selfCheckInEnabled?: boolean;
  @ApiPropertyOptional({ minimum: 5, maximum: 180, default: 15, description: 'Grace period before an appointment is eligible for no-show review' })
  @IfPresent() @IsInt() @Min(5) @Max(180) noShowGraceMinutes?: number;
  @ApiPropertyOptional({ default: true, description: 'Automatically match and offer released slots to eligible waitlist entries' })
  @IfPresent() @IsBoolean() autoNotifyWaitlist?: boolean;
  @ApiPropertyOptional({ default: true, description: 'Order waiting patients by priority level before arrival time' })
  @IfPresent() @IsBoolean() queuePriorityFirst?: boolean;
  @ApiPropertyOptional({ default: true, description: 'Enable automated post-appointment feedback requests' })
  @IfPresent() @IsBoolean() feedbackEnabled?: boolean;
  @ApiPropertyOptional({ minimum: 0, maximum: 1440, default: 30, description: 'Minutes after completion before feedback request is sent' })
  @IfPresent() @IsInt() @Min(0) @Max(1440) feedbackDelayMinutes?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 168, default: 24, description: 'Hours before sending one feedback reminder' })
  @IfPresent() @IsInt() @Min(1) @Max(168) feedbackReminderDelayHours?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 1, default: 1, description: 'Maximum reminders per feedback request (0 or 1)' })
  @IfPresent() @IsInt() @Min(0) @Max(1) feedbackMaxReminders?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 30, default: 7, description: 'Days ahead to search for smart alternative slots' })
  @IfPresent() @IsInt() @Min(1) @Max(30) alternativeSearchDays?: number;
  @ApiPropertyOptional({ default: true, description: 'Require patient acceptance before doctor substitution takes effect' })
  @IfPresent() @IsBoolean() substitutionRequirePatientApproval?: boolean;
  @ApiPropertyOptional({ type: [AppointmentTypeDto], description: 'Configured appointment types and durations' })
  @IfPresent() @IsArray() @ArrayMaxSize(50)
  @ArrayUnique((t: unknown) => {
    if (typeof t !== 'object' || t === null) return t;
    const code = (t as { code?: unknown }).code;
    return typeof code === 'string' ? code.trim().toLowerCase() : code;
  }, { message: 'appointmentTypes codes must be unique' })
  @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => AppointmentTypeDto)
  appointmentTypes?: AppointmentTypeDto[];
}
