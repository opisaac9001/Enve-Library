import { ENVE_DISCOVERY_MODES, ENVE_DISCOVERY_TAG_LIMIT, type EnveDiscoveryMode } from '@bookorbit/types';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, NotContains } from 'class-validator';

export class DiscoverDto {
  @IsIn(ENVE_DISCOVERY_MODES)
  mode: EnveDiscoveryMode = 'all';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @NotContains('\0')
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  q?: string;

  @IsArray()
  @ArrayMaxSize(ENVE_DISCOVERY_TAG_LIMIT)
  @ArrayUnique()
  @Transform(({ value }: { value: unknown }) =>
    (Array.isArray(value) ? value : [value]).map((id: unknown) => (typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id)),
  )
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2147483647, { each: true })
  tagIds: number[] = [];

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  offset = 0;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 24;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  maxMinutes?: number;
}

export class DiscoverTagsDto extends DiscoverDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @NotContains('\0')
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  tagQuery?: string;
}
