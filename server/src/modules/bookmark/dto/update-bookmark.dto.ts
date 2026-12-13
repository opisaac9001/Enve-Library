import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, ValidateIf } from 'class-validator';

import { BookmarkNoteDto } from './bookmark-note.dto';

function trimText({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export class UpdateBookmarkDto extends BookmarkNoteDto {
  @ValidateIf((o: UpdateBookmarkDto) => o.title !== undefined)
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  title?: string;
}
