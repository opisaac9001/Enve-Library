import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import { UserStatisticsFilterQueryDto } from './user-statistics-filter-query.dto';

export class PlayerStatisticsQueryDto extends UserStatisticsFilterQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  days = 30;

  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2_147_483_647, { each: true })
  declare libraryIds?: number[];
}

export class PlayerFunnelQueryDto extends PlayerStatisticsQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  comparePrevious?: 'true' | 'false';
}
