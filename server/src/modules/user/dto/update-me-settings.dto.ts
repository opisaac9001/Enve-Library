import { IsInt, IsNotEmptyObject, IsObject, IsOptional, Min } from 'class-validator';

export class UpdateMeSettingsDto {
  @IsOptional() @IsInt() @Min(1) accountId?: number;
  @IsOptional() @IsObject() expectedYearlyGoals?: Record<string, number>;

  @IsObject()
  @IsNotEmptyObject()
  settings!: Record<string, unknown>;
}
