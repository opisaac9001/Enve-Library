import { ApiProperty } from '@nestjs/swagger';
import { ENVE_POSITION_BATCH_LIMIT } from '@bookorbit/types';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsInt, Max, Min } from 'class-validator';

export class PositionsDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
    minItems: 1,
    maxItems: ENVE_POSITION_BATCH_LIMIT,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(ENVE_POSITION_BATCH_LIMIT)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2_147_483_647, { each: true })
  bookIds!: number[];
}
