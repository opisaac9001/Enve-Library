import type { EnveDiscoveryBook } from '@bookorbit/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type * as schema from '../../db/schema';
import {
  audiobookProgress,
  authors,
  bookAuthors,
  bookFiles,
  bookMetadata,
  bookNarrators,
  bookTags,
  books,
  libraries,
  narrators,
  readingProgress,
  tags,
} from '../../db/schema';
import type { RequestUser } from '../types/request-user';
import { orderAudiobookTracks } from './audiobook-chapters.utils';
import { buildContentFilterClauses } from './content-filter-sql.utils';
import { READABLE_FORMATS, resolveResumeModes } from './resume-modes';

export function enveEditionVisibility(db: NodePgDatabase<typeof schema>, user: RequestUser, libraryIds: number[] | null) {
  return and(
    eq(books.status, 'present'),
    libraryIds === null ? undefined : inArray(books.libraryId, libraryIds),
    ...(user.isSuperuser ? [] : buildContentFilterClauses(user.contentFilters, db)),
  );
}

// Callers supply a bounded page of already authorized book IDs in display order.
export async function loadEnveEditions(db: NodePgDatabase<typeof schema>, userId: number, ids: number[]): Promise<EnveDiscoveryBook[]> {
  if (!ids.length) return [];
  const [metadata, files] = await Promise.all([
    db
      .select({
        id: books.id,
        title: bookMetadata.title,
        hasCover: sql<boolean>`${bookMetadata.coverSource} is not null`,
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
        authors: sql<string[]>`array(
          select ${authors.name} from ${bookAuthors} join ${authors} on ${authors.id} = ${bookAuthors.authorId}
          where ${bookAuthors.bookId} = ${books.id} order by ${bookAuthors.displayOrder}, ${authors.id}
        )`,
        narrators: sql<string[]>`array(
          select ${narrators.name} from ${bookNarrators} join ${narrators} on ${narrators.id} = ${bookNarrators.narratorId}
          where ${bookNarrators.bookId} = ${books.id} order by ${bookNarrators.displayOrder}, ${narrators.id}
        )`,
        tags: sql<EnveDiscoveryBook['tags']>`coalesce((
          select json_agg(json_build_object('id', ${tags.id}, 'name', ${tags.name}) order by ${tags.name}, ${tags.id})
          from ${bookTags} join ${tags} on ${tags.id} = ${bookTags.tagId}
          where ${bookTags.bookId} = ${books.id}
        ), '[]'::json)`,
        primaryFileId: books.primaryFileId,
        formatPriority: libraries.formatPriority,
        currentFileId: audiobookProgress.currentFileId,
        audioPercentage: audiobookProgress.percentage,
      })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(audiobookProgress, and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, books.id)))
      .where(and(inArray(books.id, ids), eq(books.status, 'present'))),
    db
      .select({
        id: bookFiles.id,
        bookId: bookFiles.bookId,
        format: bookFiles.format,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        sortOrder: bookFiles.sortOrder,
        absolutePath: bookFiles.absolutePath,
        durationSeconds: bookFiles.durationSeconds,
        readPercentage: readingProgress.percentage,
        narrationPercentage: readingProgress.narrationPercentage,
      })
      .from(bookFiles)
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .where(and(inArray(bookFiles.bookId, ids), eq(bookFiles.role, 'content')))
      .orderBy(sql`${readingProgress.lastReadAt} desc nulls last`, asc(bookFiles.sortOrder), asc(bookFiles.id)),
  ]);

  const byId = new Map(metadata.map((book) => [book.id, book]));
  const filesByBook = new Map<number, typeof files>();
  for (const file of files) {
    const group = filesByBook.get(file.bookId) ?? [];
    group.push(file);
    filesByBook.set(file.bookId, group);
  }

  const editions: EnveDiscoveryBook[] = [];
  for (const id of ids) {
    const book = byId.get(id);
    if (!book) continue;
    const group = filesByBook.get(id) ?? [];
    const lastRead = group.find(
      (file) => file.readPercentage !== null && !file.mediaOverlayAvailable && READABLE_FORMATS.includes(file.format?.toLowerCase() ?? ''),
    );
    const { readFileId, readFileFormat, readAlongFileId } = resolveResumeModes(group, book.primaryFileId, book.formatPriority, lastRead?.id);
    const tracks = orderAudiobookTracks(group);
    const current = tracks.find((file) => file.id === book.currentFileId);
    const audio = current ?? tracks[0];
    const durationSeconds = tracks.reduce<number | null>(
      (total, track) => (total !== null && track.durationSeconds ? total + track.durationSeconds : null),
      0,
    );
    editions.push({
      id,
      tags: book.tags,
      title: book.title || 'Untitled',
      authors: book.authors,
      narrators: book.narrators,
      hasCover: book.hasCover,
      seriesName: book.seriesName,
      seriesIndex: book.seriesIndex,
      readFileId,
      readFileFormat: readFileFormat?.toLowerCase() ?? null,
      readAlongFileId,
      audioFile: audio?.format ? { id: audio.id, format: audio.format.toLowerCase() } : null,
      durationSeconds: durationSeconds || null,
      readPercentage: group.find((file) => file.id === readFileId)?.readPercentage ?? null,
      audioPercentage: current ? book.audioPercentage : null,
      narrationPercentage: group.find((file) => file.id === readAlongFileId)?.narrationPercentage ?? null,
    });
  }
  return editions;
}
