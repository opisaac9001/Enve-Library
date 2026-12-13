import { Inject, Injectable } from '@nestjs/common';
import { ENVE_QUEUE_LIMIT } from '@bookorbit/types';
import { and, asc, eq, ne, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { RequestUser } from '../../common/types/request-user';
import { enveEditionVisibility, loadEnveEditions } from '../../common/utils/enve-editions';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { books, readingQueue } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

@Injectable()
export class QueueRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(user: RequestUser, libraryIds: number[] | null) {
    const entries = await this.entries(this.db, user.id, enveEditionVisibility(this.db, user, libraryIds));
    const ids = entries.filter((entry) => entry.visibleId !== null).map((entry) => entry.bookId);
    return loadEnveEditions(this.db, user.id, ids);
  }

  append(user: RequestUser, libraryIds: number[] | null, bookId: number) {
    const visible = enveEditionVisibility(this.db, user, libraryIds);
    return this.db.transaction<'missing' | 'full' | 'added' | 'unchanged'>(async (tx) => {
      const [book] = await tx
        .select({ id: books.id })
        .from(books)
        .where(and(eq(books.id, bookId), visible))
        .for('key share');
      if (!book) return 'missing';
      await this.lock(tx, user.id);
      const entries = await this.entries(tx, user.id, visible);
      if (entries.some((entry) => entry.bookId === bookId)) return 'unchanged';

      if (entries.length === ENVE_QUEUE_LIMIT) {
        const stale = entries.find((entry) => entry.visibleId === null);
        if (!stale) return 'full';
        await this.deleteEntry(tx, user.id, stale.bookId);
      }

      const position = (entries.at(-1)?.position ?? 0) + 1;
      await tx.insert(readingQueue).values({ userId: user.id, bookId, position });
      return 'added';
    });
  }

  move(user: RequestUser, libraryIds: number[] | null, bookId: number, beforeBookId: number | null) {
    const visible = enveEditionVisibility(this.db, user, libraryIds);
    return this.db.transaction<'missing' | 'moved' | 'unchanged'>(async (tx) => {
      await this.lock(tx, user.id);
      const entries = await this.entries(tx, user.id, visible);
      if (
        !entries.some((entry) => entry.visibleId === bookId) ||
        (beforeBookId !== null && !entries.some((entry) => entry.visibleId === beforeBookId))
      ) {
        return 'missing';
      }
      if (bookId === beforeBookId) return 'unchanged';
      const ids = entries.map((entry) => entry.bookId).filter((id) => id !== bookId);
      ids.splice(beforeBookId === null ? ids.length : ids.indexOf(beforeBookId), 0, bookId);
      const position = sql<number>`array_position(${sql.param(ids)}::int[], ${readingQueue.bookId})`;
      const result = await tx
        .update(readingQueue)
        .set({ position })
        .where(and(eq(readingQueue.userId, user.id), ne(readingQueue.position, position)));
      return result.rowCount ? 'moved' : 'unchanged';
    });
  }

  remove(userId: number, bookId: number) {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, userId);
      return this.deleteEntry(tx, userId, bookId);
    });
  }

  private entries(db: Pick<Db, 'select'>, userId: number, visible: SQL | undefined) {
    return db
      .select({ bookId: readingQueue.bookId, position: readingQueue.position, visibleId: books.id })
      .from(readingQueue)
      .leftJoin(books, and(eq(books.id, readingQueue.bookId), visible))
      .where(eq(readingQueue.userId, userId))
      .orderBy(asc(readingQueue.position), asc(readingQueue.bookId))
      .limit(ENVE_QUEUE_LIMIT);
  }

  private async deleteEntry(tx: Tx, userId: number, bookId: number) {
    const result = await tx.delete(readingQueue).where(and(eq(readingQueue.userId, userId), eq(readingQueue.bookId, bookId)));
    return result.rowCount;
  }

  private async lock(tx: Tx, userId: number) {
    // Consolidation locks the books first, then the queues that reference them.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('reading_queue'), ${userId}::int)`);
  }
}
