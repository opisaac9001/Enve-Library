import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { clubs, clubMembers, clubPicks, clubMeetings } from '../../db/schema';

@Injectable()
export class ClubHistoryRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async agenda(userId: number) {
    return this.db
      .select({
        clubId: clubs.id,
        name: clubs.name,
        id: clubPicks.id,
        bookId: clubPicks.bookId,
        finishBy: clubPicks.finishBy,
        startsAt: clubMeetings.startsAt,
        checkpoint: clubMeetings.checkpoint,
      })
      .from(clubMembers)
      .innerJoin(clubs, eq(clubs.id, clubMembers.clubId))
      .innerJoin(clubPicks, eq(clubPicks.clubId, clubs.id))
      .leftJoin(clubMeetings, and(eq(clubMeetings.pickId, clubPicks.id), gt(clubMeetings.startsAt, new Date())))
      .where(and(eq(clubMembers.userId, userId), eq(clubPicks.phase, 'reading')))
      .orderBy(asc(clubMeetings.startsAt), asc(clubPicks.finishBy), asc(clubs.id))
      .limit(100);
  }

  async archive(id: number, limit: number, before?: number) {
    return this.db
      .select({ id: clubPicks.id, bookId: clubPicks.bookId, closedAt: clubPicks.closedAt })
      .from(clubPicks)
      .where(and(eq(clubPicks.clubId, id), eq(clubPicks.phase, 'past'), before ? lt(clubPicks.id, before) : undefined))
      .orderBy(desc(clubPicks.id))
      .limit(limit);
  }
}
