import { Inject, Injectable } from '@nestjs/common';
import { AUDIO_FORMAT_LIST, isAudioFormat } from '@bookorbit/types';
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lte, max, min, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { audiobookProgress, bookmarks, bookFiles, books, libraryFolders, koreaderProgressResets } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

export interface PlaybackStateWrite {
  currentFileId: number;
  positionSeconds: number;
  percentage: number;
  capturedAt: Date;
  operationId: string;
  manifestRevision: string;
}

@Injectable()
export class AudiobookRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findAudioFiles(bookId: number) {
    return this.db
      .select({
        id: bookFiles.id,
        ino: bookFiles.ino,
        publicId: bookFiles.publicId,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        durationSeconds: bookFiles.durationSeconds,
        sortOrder: bookFiles.sortOrder,
        mtime: bookFiles.mtime,
        updatedAt: bookFiles.updatedAt,
      })
      .from(bookFiles)
      .where(eq(bookFiles.bookId, bookId));
  }

  async findRoot(bookId: number) {
    const [row] = await this.db
      .select({ path: libraryFolders.path })
      .from(books)
      .innerJoin(libraryFolders, eq(libraryFolders.id, books.libraryFolderId))
      .where(eq(books.id, bookId))
      .limit(1);
    return row?.path;
  }

  async findAsset(bookId: number, publicId: string) {
    const [row] = await this.db
      .select()
      .from(bookFiles)
      .where(and(eq(bookFiles.bookId, bookId), eq(bookFiles.publicId, publicId)))
      .limit(1);
    return row ?? null;
  }

  async findPlaybackState(userId: number, bookId: number) {
    const [row] = await this.db
      .select()
      .from(audiobookProgress)
      .where(and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookId)))
      .limit(1);
    return row ?? null;
  }

  async findPlaybackReset(userId: number, bookId: number) {
    // A single reset stamps every track together. Merged books may have unrelated reset times.
    const { resetAt } = koreaderProgressResets;
    const [reset] = await this.db
      .select({ resetAt: min(resetAt) })
      .from(bookFiles)
      .leftJoin(koreaderProgressResets, and(eq(koreaderProgressResets.userId, userId), eq(koreaderProgressResets.bookFileId, bookFiles.id)))
      .leftJoin(audiobookProgress, and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookFiles.bookId)))
      .where(and(eq(bookFiles.bookId, bookId), inArray(sql<string>`lower(${bookFiles.format})`, AUDIO_FORMAT_LIST), isNull(audiobookProgress.bookId)))
      .having(and(eq(count(resetAt), count()), eq(min(resetAt), max(resetAt))));
    return reset?.resetAt ?? null;
  }

  async findBlockingReset(userId: number, bookId: number, fileId: number, capturedAt: Date) {
    const [reset] = await this.db
      .select({ resetAt: koreaderProgressResets.resetAt })
      .from(koreaderProgressResets)
      .leftJoin(audiobookProgress, and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookId)))
      .where(
        and(
          eq(koreaderProgressResets.userId, userId),
          eq(koreaderProgressResets.bookFileId, fileId),
          gte(koreaderProgressResets.resetAt, capturedAt),
          isNull(audiobookProgress.bookId),
        ),
      )
      .limit(1);
    return reset?.resetAt;
  }

  async createPlaybackState(userId: number, bookId: number, values: PlaybackStateWrite) {
    return this.db.transaction(async (tx) => {
      // The first write and a reset can race even when there is no progress row to lock.
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock_shared(${userId}::int, ${books.libraryId})
        FROM ${books} WHERE ${books.id} = ${bookId}
      `);
      const [reset] = await tx
        .select({ resetAt: koreaderProgressResets.resetAt })
        .from(koreaderProgressResets)
        .where(
          and(
            eq(koreaderProgressResets.userId, userId),
            eq(koreaderProgressResets.bookFileId, values.currentFileId),
            gte(koreaderProgressResets.resetAt, values.capturedAt),
          ),
        )
        .limit(1);
      if (reset) return null;
      const [row] = await tx
        .insert(audiobookProgress)
        .values({ userId, bookId, ...values, revision: 1 })
        .onConflictDoNothing()
        .returning();
      return row ?? null;
    });
  }

  async updatePlaybackState(userId: number, bookId: number, baseRevision: number, values: PlaybackStateWrite) {
    const [row] = await this.db
      .update(audiobookProgress)
      .set({ ...values, revision: sql`${audiobookProgress.revision} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(audiobookProgress.userId, userId),
          eq(audiobookProgress.bookId, bookId),
          eq(audiobookProgress.revision, baseRevision),
          lte(audiobookProgress.capturedAt, values.capturedAt),
        ),
      )
      .returning();
    return row ?? null;
  }

  async deletePlaybackState(userId: number, bookId: number) {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(${userId}::int, ${books.libraryId})
        FROM ${books} WHERE ${books.id} = ${bookId}
      `);
      await tx.delete(audiobookProgress).where(and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookId)));
      const files = await tx.select({ id: bookFiles.id, format: bookFiles.format }).from(bookFiles).where(eq(bookFiles.bookId, bookId));
      const tracks = files.filter((file) => file.format && isAudioFormat(file.format));
      if (!tracks.length) return;
      await tx
        .insert(koreaderProgressResets)
        .values(tracks.map((track) => ({ userId, bookFileId: track.id, resetAt: sql`statement_timestamp()` })))
        .onConflictDoUpdate({
          target: [koreaderProgressResets.userId, koreaderProgressResets.bookFileId],
          set: { resetAt: sql`statement_timestamp()` },
        });
    });
  }

  findAudioBookmarks(userId: number, bookId: number) {
    return this.db
      .select()
      .from(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.bookId, bookId),
          isNull(bookmarks.cfi),
          isNotNull(bookmarks.positionSeconds),
          isNull(bookmarks.deletedAt),
        ),
      )
      .orderBy(asc(bookmarks.positionSeconds), asc(bookmarks.id));
  }

  async findAudioBookmark(userId: number, bookId: number, clientId: string) {
    const [row] = await this.db
      .select()
      .from(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.bookId, bookId),
          eq(bookmarks.clientId, clientId),
          isNull(bookmarks.cfi),
          isNotNull(bookmarks.positionSeconds),
          isNull(bookmarks.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async createAudioBookmark(
    userId: number,
    bookId: number,
    values: { clientId: string; positionSeconds: number; chapterId: string | null; title: string; note: string | null },
  ) {
    const [row] = await this.db
      .insert(bookmarks)
      .values({ userId, bookId, cfi: null, ...values })
      .onConflictDoNothing()
      .returning();
    return row ?? (await this.findAudioBookmark(userId, bookId, values.clientId));
  }

  async updateAudioBookmark(userId: number, bookId: number, clientId: string, values: { title?: string; note?: string | null }) {
    const [row] = await this.db
      .update(bookmarks)
      .set(values)
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.bookId, bookId),
          eq(bookmarks.clientId, clientId),
          isNull(bookmarks.cfi),
          isNotNull(bookmarks.positionSeconds),
          isNull(bookmarks.deletedAt),
        ),
      )
      .returning();
    return row ?? null;
  }

  async deleteAudioBookmark(userId: number, bookId: number, clientId: string) {
    const rows = await this.db
      .update(bookmarks)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.bookId, bookId),
          eq(bookmarks.clientId, clientId),
          isNull(bookmarks.cfi),
          isNotNull(bookmarks.positionSeconds),
          isNull(bookmarks.deletedAt),
        ),
      )
      .returning({ id: bookmarks.id });
    return rows.length > 0;
  }
}
