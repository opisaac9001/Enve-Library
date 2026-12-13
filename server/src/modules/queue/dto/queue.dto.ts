import { Transform } from 'class-transformer';
import { IsInt, Max, Min, ValidateIf } from 'class-validator';
import type { EnveQueueMove } from '@bookorbit/types';

export class QueueBookParamDto {
  @Transform(({ value }) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value))
  @IsInt()
  @Min(1)
  @Max(2147483647)
  bookId: number;
}

export class MoveQueueBookDto implements EnveQueueMove {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  beforeBookId: number | null;
}
