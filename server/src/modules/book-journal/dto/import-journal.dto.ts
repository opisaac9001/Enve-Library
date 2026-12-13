import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  NotContains,
  ValidateNested,
} from 'class-validator';
import {
  BOOK_JOURNAL_BODY_MAX_LENGTH,
  BOOK_JOURNAL_QUOTE_MAX_LENGTH,
  BOOK_JOURNAL_CHAPTER_TITLE_MAX_LENGTH,
  JOURNAL_IMPORT_BATCH,
  JOURNAL_IMPORT_SOURCES,
  type JournalImportEntry,
  type JournalImportRequest,
  type JournalImportSource,
} from '@bookorbit/types';

class ImportEntryDto implements JournalImportEntry {
  @IsOptional() @IsUUID() sourceId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(20000) occurrence?: number;
  @IsString() @NotContains('\u0000') @Matches(/\S/) @MaxLength(BOOK_JOURNAL_BODY_MAX_LENGTH) body!: string;
  @IsOptional() @IsString() @NotContains('\u0000') @MaxLength(BOOK_JOURNAL_QUOTE_MAX_LENGTH) quote?: string;
  @IsOptional() @IsString() @NotContains('\u0000') @MaxLength(BOOK_JOURNAL_CHAPTER_TITLE_MAX_LENGTH) chapterTitle?: string;
  @IsOptional() @IsISO8601({ strict: true }) createdAt?: string;
}

export class ImportJournalDto implements JournalImportRequest {
  @IsInt() @Min(1) accountId!: number;
  @IsIn(JOURNAL_IMPORT_SOURCES) source!: JournalImportSource;
  @IsString() @NotContains('\u0000') @Matches(/\S/) @MaxLength(1000) title!: string;
  @IsBoolean() apply!: boolean;
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(JOURNAL_IMPORT_BATCH)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ImportEntryDto)
  entries!: ImportEntryDto[];
}
