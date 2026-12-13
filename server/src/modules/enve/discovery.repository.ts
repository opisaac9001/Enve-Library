import { Inject, Injectable } from '@nestjs/common';
import { AUDIO_FORMAT_LIST, type EnveDiscoveryMode } from '@bookorbit/types';
import { and, asc, count, desc, eq, exists, inArray, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { RequestUser } from '../../common/types/request-user';
import { accentInsensitiveExactMatchRank, accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
import { enveEditionVisibility, loadEnveEditions } from '../../common/utils/enve-editions';
import { READABLE_FORMATS } from '../../common/utils/resume-modes';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { authors, bookAuthors, bookFiles, bookMetadata, bookNarrators, books, bookTags, narrators, tags } from '../../db/schema';
import type { DiscoverDto, DiscoverTagsDto } from './dto/discover.dto';

const format = sql<string>`lower(${bookFiles.format})`;
const audio = inArray(format, AUDIO_FORMAT_LIST);
const readable = inArray(format, READABLE_FORMATS);

@Injectable()
export class DiscoveryRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async findBooks(user: RequestUser, libraryIds: number[] | null, options: DiscoverDto) {
    const { limit, offset, tagIds } = options;
    const visibility = enveEditionVisibility(this.db, user, libraryIds);
    const [rows, selectedTags] = await Promise.all([
      this.db
        .select({ id: books.id })
        .from(books)
        .where(this.conditions(visibility, options))
        .orderBy(desc(books.addedAt), desc(books.id))
        .limit(limit + 1)
        .offset(offset),
      tagIds.length
        ? this.db
            .select({ id: tags.id, name: tags.name })
            .from(tags)
            .where(
              and(
                inArray(tags.id, tagIds),
                exists(
                  this.db
                    .select({ id: books.id })
                    .from(books)
                    .innerJoin(bookTags, eq(bookTags.bookId, books.id))
                    .where(and(eq(bookTags.tagId, tags.id), visibility, this.matchesMode('all'))),
                ),
              ),
            )
            .orderBy(asc(tags.name), asc(tags.id))
        : undefined,
    ]);
    return { rows, selectedTags };
  }

  loadEditions(userId: number, ids: number[]) {
    return loadEnveEditions(this.db, userId, ids);
  }

  findTags(user: RequestUser, libraryIds: number[] | null, options: DiscoverTagsDto) {
    const { limit, offset, tagIds, tagQuery } = options;
    const visibility = enveEditionVisibility(this.db, user, libraryIds);
    const bookCount = count(bookTags.bookId);
    return this.db
      .select({ id: tags.id, name: tags.name, bookCount })
      .from(tags)
      .innerJoin(bookTags, eq(bookTags.tagId, tags.id))
      .innerJoin(books, eq(books.id, bookTags.bookId))
      .where(
        and(
          this.conditions(visibility, options),
          tagIds.length ? notInArray(tags.id, tagIds) : undefined,
          tagQuery ? accentInsensitiveIlike(tags.name, buildSearchPattern(tagQuery)) : undefined,
        ),
      )
      .groupBy(tags.id, tags.name)
      .orderBy(...(tagQuery ? [accentInsensitiveExactMatchRank(tags.name, tagQuery)] : []), desc(bookCount), asc(tags.name), asc(tags.id))
      .limit(limit + 1)
      .offset(offset);
  }

  private conditions(visibility: SQL | undefined, { mode, q, maxMinutes, tagIds }: DiscoverDto) {
    return and(
      visibility,
      this.matchesMode(mode, maxMinutes),
      q ? this.matchesSearch(q) : undefined,
      ...tagIds.map((id) => inArray(books.id, this.db.select({ id: bookTags.bookId }).from(bookTags).where(eq(bookTags.tagId, id)))),
    );
  }

  private matchesMode(mode: EnveDiscoveryMode, maxMinutes?: number) {
    const files = (...conditions: SQL[]) =>
      this.db
        .select({ id: bookFiles.bookId })
        .from(bookFiles)
        .where(and(eq(bookFiles.bookId, books.id), eq(bookFiles.role, 'content'), ...conditions));
    const withAudio =
      maxMinutes === undefined
        ? exists(files(audio))
        : exists(
            files(audio)
              .groupBy(bookFiles.bookId)
              .having(sql`min(coalesce(${bookFiles.durationSeconds}, 0)) > 0 and sum(${bookFiles.durationSeconds}) <= ${maxMinutes * 60}`),
          );
    switch (mode) {
      case 'all':
        return maxMinutes === undefined ? exists(files(inArray(format, [...READABLE_FORMATS, ...AUDIO_FORMAT_LIST]))) : withAudio;
      case 'listen':
        return withAudio;
      case 'read-along':
        return and(exists(files(eq(format, 'epub'), eq(bookFiles.mediaOverlayAvailable, true))), maxMinutes === undefined ? undefined : withAudio);
      case 'paired':
      case 'read':
        return and(exists(files(readable)), mode === 'paired' || maxMinutes !== undefined ? withAudio : undefined);
    }
  }

  private matchesSearch(term: string) {
    const pattern = buildSearchPattern(term);
    const metadata = this.db
      .select({ id: bookMetadata.bookId })
      .from(bookMetadata)
      .where(or(accentInsensitiveIlike(bookMetadata.title, pattern), accentInsensitiveIlike(bookMetadata.seriesName, pattern)));
    const writtenBy = this.db
      .select({ id: bookAuthors.bookId })
      .from(bookAuthors)
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(accentInsensitiveIlike(authors.name, pattern));
    const narratedBy = this.db
      .select({ id: bookNarrators.bookId })
      .from(bookNarrators)
      .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
      .where(accentInsensitiveIlike(narrators.name, pattern));
    const tagged = this.db
      .select({ id: bookTags.bookId })
      .from(bookTags)
      .innerJoin(tags, eq(tags.id, bookTags.tagId))
      .where(accentInsensitiveIlike(tags.name, pattern));
    return inArray(books.id, metadata.unionAll(writtenBy).unionAll(narratedBy).unionAll(tagged));
  }
}
