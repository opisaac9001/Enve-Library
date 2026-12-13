import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

import { BookmarkNoteDto } from './bookmark-note.dto';

/** Largest value the `page_index` integer column holds. */
export const BOOKMARK_PAGE_INDEX_MAX = 2_147_483_647;

@ValidatorConstraint({ name: 'exactlyOneBookmarkLocation', async: false })
class ExactlyOneLocationConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const dto = args.object as CreateBookmarkDto;
    return [dto.cfi, dto.page].filter((location) => location !== undefined && location !== null).length === 1;
  }

  defaultMessage(): string {
    return 'Provide exactly one of cfi or page';
  }
}

@ValidatorConstraint({ name: 'pageRequiresBookFile', async: false })
class PageRequiresBookFileConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const dto = args.object as CreateBookmarkDto;
    return dto.page == null || dto.bookFileId != null;
  }

  defaultMessage(): string {
    return 'bookFileId is required for page bookmarks';
  }
}

export class CreateBookmarkDto extends BookmarkNoteDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  bookFileId?: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  cfi?: string;

  /** Zero-based page index of a PDF; needs `bookFileId`. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(BOOKMARK_PAGE_INDEX_MAX)
  page?: number;

  // Optional locations skip validation when absent, so check the pair on the required title.
  @Validate(ExactlyOneLocationConstraint)
  @Validate(PageRequiresBookFileConstraint)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  title!: string;
}
