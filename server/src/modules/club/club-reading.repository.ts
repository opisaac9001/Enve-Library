import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, lt, lte, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { unionAll } from 'drizzle-orm/pg-core';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { audiobookProgress, bookFiles, clubCheckpoints, clubMessages, readingProgress, userBookStatus, users } from '../../db/schema';
import { lockClub } from './club-lock';

@Injectable()
export class ClubReadingRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async progress(userId: number, bookId: number) {
    const [[status], [text], [audio]] = await Promise.all([
      this.db
        .select({ value: userBookStatus.status })
        .from(userBookStatus)
        .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.bookId, bookId))),
      this.db
        .select({ percentage: readingProgress.percentage })
        .from(readingProgress)
        .innerJoin(bookFiles, eq(bookFiles.id, readingProgress.bookFileId))
        .where(and(eq(bookFiles.bookId, bookId), eq(readingProgress.userId, userId)))
        .orderBy(desc(readingProgress.lastReadAt), desc(readingProgress.bookFileId))
        .limit(1),
      this.db
        .select({ percentage: audiobookProgress.percentage })
        .from(audiobookProgress)
        .where(and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookId))),
    ]);
    return { status: status?.value, text: text?.percentage ?? 0, audio: audio?.percentage ?? 0 };
  }

  async checkpoint(userId: number, pickId: number) {
    const [manual] = await this.db
      .select({ checkpoint: clubCheckpoints.checkpoint })
      .from(clubCheckpoints)
      .where(and(eq(clubCheckpoints.pickId, pickId), eq(clubCheckpoints.userId, userId)));
    return manual?.checkpoint ?? 0;
  }

  async setCheckpoint(userId: number, clubId: number, pickId: number, checkpoint: number) {
    if (!checkpoint) {
      await this.db.delete(clubCheckpoints).where(and(eq(clubCheckpoints.userId, userId), eq(clubCheckpoints.pickId, pickId)));
      return;
    }
    await this.db
      .insert(clubCheckpoints)
      .values({ pickId, clubId, userId, checkpoint })
      .onConflictDoUpdate({ target: [clubCheckpoints.pickId, clubCheckpoints.userId], set: { checkpoint } });
  }

  async removePost(clubId: number, userId: number, host: boolean, pickId: number, messageId: number, visibleThrough: number) {
    return this.db.transaction(async (tx) => {
      if (host) await lockClub(tx, clubId, userId);
      const removed = await tx
        .delete(clubMessages)
        .where(
          and(
            eq(clubMessages.pickId, pickId),
            eq(clubMessages.id, messageId),
            lte(clubMessages.checkpoint, visibleThrough),
            host ? undefined : eq(clubMessages.userId, userId),
          ),
        )
        .returning({ id: clubMessages.id });
      return removed.length > 0;
    });
  }

  async threads(userId: number, pickId: number, checkpoints: readonly number[], limit: number) {
    // Each branch stops at the page boundary using the checkpoint index.
    const queries = checkpoints.map((point) => this.threadQuery(userId, pickId, point, limit));
    return queries.length === 1 ? queries[0] : unionAll(queries[0], queries[1], ...queries.slice(2));
  }

  async thread(userId: number, pickId: number, checkpoint: number, limit: number, before?: number) {
    return this.threadQuery(userId, pickId, checkpoint, limit, before);
  }

  private threadQuery(userId: number, pickId: number, checkpoint: number, limit: number, before?: number) {
    return this.db
      .select({
        id: clubMessages.id,
        author: users.name,
        mine: sql<boolean>`${clubMessages.userId} = ${userId}`,
        body: clubMessages.body,
        checkpoint: clubMessages.checkpoint,
        postedAt: clubMessages.postedAt,
      })
      .from(clubMessages)
      .innerJoin(users, eq(users.id, clubMessages.userId))
      .where(and(eq(clubMessages.pickId, pickId), eq(clubMessages.checkpoint, checkpoint), before ? lt(clubMessages.id, before) : undefined))
      .orderBy(desc(clubMessages.id))
      .limit(limit);
  }
}
