import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { CLUB_CHECKPOINTS } from '@bookorbit/types';

function trim({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim() : value;
}

export class CreateClubDto {
  @Transform(trim) @IsString() @Length(1, 80) name: string;
}
export class JoinClubDto {
  @Matches(/^[a-f0-9]{32}$/) code: string;
}
export class NominateDto {
  @IsInt() @Min(1) @Max(2147483647) bookId: number;
}
export class PickDto {
  @IsInt() @Min(1) @Max(2147483647) pickId: number;
}
export class StartReadDto extends PickDto {
  @IsOptional() @IsISO8601({ strict: true }) finishBy?: string;
  @IsOptional() @IsInt() @Min(1) @Max(2147483647) expectedCurrentPickId?: number | null;
}
export class HostCandidatesDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) after?: number;
}
export class TransferHostDto {
  @IsInt() @Min(1) @Max(2147483647) userId: number;
}
export class DiscussDto extends PickDto {
  @IsIn(CLUB_CHECKPOINTS) checkpoint: number;
  @Transform(trim) @IsString() @Length(1, 2000) body: string;
}

export class CheckpointDto extends PickDto {
  @IsIn(CLUB_CHECKPOINTS) checkpoint: number;
}
export class PlanMeetingDto extends CheckpointDto {
  @IsISO8601({ strict: true }) @Matches(/T\d{2}:\d{2}.*Z$/) startsAt: string;
}
export class MeetingDto extends PickDto {
  @IsInt() @Min(1) @Max(2147483647) meetingId: number;
}
export class AttendanceDto extends MeetingDto {
  @IsBoolean() attending: boolean;
}
export class RemovePostDto extends PickDto {
  @IsInt() @Min(1) @Max(2147483647) messageId: number;
}
export class ArchivePageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) before?: number;
}

export class ThreadPageDto extends ArchivePageDto {
  @IsIn(CLUB_CHECKPOINTS.map(String)) checkpoint: string;
}
