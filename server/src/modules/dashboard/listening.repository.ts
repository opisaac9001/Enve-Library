import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, exists, gt, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AUDIO_FORMAT_LIST, type ContentFilterRules, type EnveListening, type ListeningBook } from '@bookorbit/types';
import { normalizeAudiobookChapters, orderAudiobookTracks, resolveStoredAudiobookChapters } from '../../common/utils/audiobook-chapters.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { addDateKeyDays } from '../../common/utils/reading-daily-stats.utils';
import { toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import { DB } from '../../db';
import { readingSessionFormatSql } from '../../db/reading-session-format';
import type * as schema from '../../db/schema';
import {
  audiobookProgress,
  authors,
  bookAuthors,
  bookFiles,
  bookMetadata,
  bookNarrators,
  books,
  narrators,
  readingSessions,
  userBookStatus,
} from '../../db/schema';
import type { ReaderClock } from './dashboard-widget.calculations';

const shelfSize = 12;

@Injectable()
export class ListeningRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async shelves(userId: number, libraryIds: number[], filters?: ContentFilterRules): Promise<Omit<EnveListening, 'days'>> {
    if (!libraryIds.length) return { listening: [], saved: [], recent: [] };
    const audio = and(eq(bookFiles.role, 'content'), inArray(sql<string>`lower(${bookFiles.format})`, AUDIO_FORMAT_LIST));
    const visible = and(
      inArray(books.libraryId, libraryIds),
      eq(books.status, 'present'),
      ...(filters ? buildContentFilterClauses(filters, this.db) : []),
    );
    const hasTracks = exists(
      this.db
        .select({ id: bookFiles.id })
        .from(bookFiles)
        .where(and(eq(bookFiles.bookId, books.id), audio)),
    );
    const [listening, saved, recent] = await Promise.all([
      this.db
        .select({ id: books.id })
        .from(audiobookProgress)
        .innerJoin(books, eq(books.id, audiobookProgress.bookId))
        .innerJoin(bookFiles, and(eq(bookFiles.bookId, books.id), eq(bookFiles.id, audiobookProgress.currentFileId), audio))
        .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
        .where(
          and(
            visible,
            eq(audiobookProgress.userId, userId),
            gt(audiobookProgress.percentage, 0),
            lt(audiobookProgress.percentage, 100),
            or(
              isNull(userBookStatus.bookId),
              eq(userBookStatus.source, 'auto'),
              notInArray(userBookStatus.status, ['unread', 'read', 'skimmed', 'abandoned', 'on_hold', 'want_to_read']),
            ),
          ),
        )
        .orderBy(desc(audiobookProgress.capturedAt), desc(books.id))
        .limit(shelfSize),
      this.db
        .select({ id: books.id })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .where(and(visible, eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'want_to_read'), hasTracks))
        .orderBy(desc(userBookStatus.updatedAt), desc(books.id))
        .limit(shelfSize),
      this.db.select({ id: books.id }).from(books).where(and(visible, hasTracks)).orderBy(desc(books.addedAt), desc(books.id)).limit(shelfSize),
    ]);
    const ids = [...new Set([...listening, ...saved, ...recent].map((row) => row.id))];
    if (!ids.length) return { listening: [], saved: [], recent: [] };
    const [metadata, files, writers, performers] = await Promise.all([
      this.db
        .select({
          id: books.id,
          title: bookMetadata.title,
          cover: bookMetadata.coverSource,
          chapters: bookMetadata.chapters,
          currentFileId: audiobookProgress.currentFileId,
          offset: audiobookProgress.positionSeconds,
          percentage: audiobookProgress.percentage,
          capturedAt: audiobookProgress.capturedAt,
        })
        .from(books)
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoin(audiobookProgress, and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, books.id)))
        .where(and(visible, inArray(books.id, ids))),
      this.db
        .select({
          id: bookFiles.id,
          bookId: bookFiles.bookId,
          format: bookFiles.format,
          sortOrder: bookFiles.sortOrder,
          absolutePath: bookFiles.absolutePath,
          durationSeconds: bookFiles.durationSeconds,
        })
        .from(bookFiles)
        .where(and(audio, inArray(bookFiles.bookId, ids))),
      this.db
        .select({ bookId: bookAuthors.bookId, name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, ids))
        .orderBy(asc(bookAuthors.displayOrder)),
      this.db
        .select({ bookId: bookNarrators.bookId, name: narrators.name })
        .from(bookNarrators)
        .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
        .where(inArray(bookNarrators.bookId, ids))
        .orderBy(asc(bookNarrators.displayOrder)),
    ]);
    const grouped = new Map<number, typeof files>();
    for (const file of files) {
      const tracks = grouped.get(file.bookId) ?? [];
      tracks.push(file);
      grouped.set(file.bookId, tracks);
    }
    const results = new Map<number, ListeningBook>();
    for (const row of metadata) {
      const tracks = orderAudiobookTracks(grouped.get(row.id) ?? []);
      const first = tracks[0];
      if (!first?.format) continue;
      const index = tracks.findIndex((track) => track.id === row.currentFileId);
      const durationMs = trackTime(tracks);
      let progress: ListeningBook['progress'] = null;
      if (index >= 0 && row.capturedAt && row.offset !== null && row.percentage !== null) {
        const elapsed = trackTime(tracks.slice(0, index));
        const positionMs = elapsed === null ? null : elapsed + Math.round(row.offset * 1000);
        const chapters = resolveStoredAudiobookChapters(Array.isArray(row.chapters) ? normalizeAudiobookChapters(row.chapters) : null, tracks);
        const chapterIndex = positionMs === null ? -1 : (chapters?.findLastIndex((ch) => ch.startMs <= positionMs) ?? -1);
        const chapter = chapters?.[chapterIndex];
        progress = {
          percentage: row.percentage,
          positionMs,
          capturedAt: row.capturedAt.toISOString(),
          chapter: chapter ? chapter.title || `Chapter ${chapterIndex + 1}` : null,
          chapterStartMs: chapter?.startMs ?? null,
          chapterEndMs: chapter ? (chapters?.[chapterIndex + 1]?.startMs ?? durationMs) : null,
        };
      }
      results.set(row.id, {
        bookId: row.id,
        title: row.title || 'Untitled',
        hasCover: row.cover !== null,
        authors: writers.filter((a) => a.bookId === row.id).map((a) => a.name),
        narrators: performers.filter((n) => n.bookId === row.id).map((n) => n.name),
        fileId: first.id,
        format: first.format,
        tracks: tracks.length,
        durationMs,
        progress,
      });
    }
    const cards = (rows: { id: number }[]) => rows.flatMap((row) => results.get(row.id) ?? []);
    return {
      listening: cards(listening).filter((book) => book.progress && book.progress.percentage > 0 && book.progress.percentage < 100),
      saved: cards(saved),
      recent: cards(recent),
    };
  }

  async week(userId: number, libraryIds: number[], clock: ReaderClock, filters?: ContentFilterRules): Promise<EnveListening['days']> {
    const days = Array.from({ length: 7 }, (_, i) => addDateKeyDays(clock.today, i - 6));
    if (!libraryIds.length) return days.map((day) => ({ day, seconds: 0 }));
    const starts = [...days, addDateKeyDays(clock.today, 1)].map((day) => toTimeZoneStartOfDay(day, clock.timeZone));
    const { startedAt, endedAt, durationSeconds } = readingSessions;
    // Split active time at each local midnight, including 23 and 25 hour days.
    const sums = days.map(
      (_, i) => sql`coalesce(sum(${durationSeconds} * greatest(0, extract(epoch from (
      least(${endedAt}, ${starts[i + 1]}::timestamptz) - greatest(${startedAt}, ${starts[i]}::timestamptz)
    ))) / nullif(extract(epoch from (${endedAt} - ${startedAt})),0)),0)`,
    );
    const [row] = await this.db
      .select({ totals: sql<number[]>`array[${sql.join(sums, sql`, `)}]::float8[]` })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .where(
        and(
          eq(readingSessions.userId, userId),
          inArray(books.libraryId, libraryIds),
          eq(books.status, 'present'),
          gt(endedAt, starts[0]!),
          lt(startedAt, starts[7]!),
          or(
            eq(readingSessions.sessionType, 'listen'),
            and(eq(readingSessions.sessionType, 'read'), inArray(sql<string>`lower(${readingSessionFormatSql()})`, AUDIO_FORMAT_LIST)),
          ),
          ...(filters ? buildContentFilterClauses(filters, this.db) : []),
        ),
      );
    return days.map((day, i) => ({ day, seconds: Math.round(row?.totals[i] ?? 0) }));
  }
}

function trackTime(tracks: { durationSeconds: number | null }[]): number | null {
  let elapsed = 0;
  for (const track of tracks) {
    if (!track.durationSeconds || track.durationSeconds < 0) return null;
    elapsed += Math.round(track.durationSeconds * 1000);
  }
  return elapsed;
}
