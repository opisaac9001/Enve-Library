import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { clubAttendees, clubMeetings, clubMembers, clubMessages, clubPicks, users } from '../../db/schema';
import { lockClub } from './club-lock';

type Db = NodePgDatabase<typeof schema>;
type CurrentRead = { clubId: number; pickId: number; userId: number; role: 'member' | 'host' };

@Injectable()
export class ClubCurrentReadRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private write({ clubId, userId, pickId, role }: CurrentRead, action: (tx: Pick<Db, 'select' | 'insert' | 'delete' | 'update'>) => Promise<void>) {
    return this.db.transaction(async (tx) => {
      // Posting also references the account. Lock it before the membership that deletion cascades to.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('key share');
      if (role === 'host') await lockClub(tx, clubId, userId);
      const [pick] = await tx
        .select({ id: clubPicks.id })
        .from(clubPicks)
        .innerJoin(clubMembers, eq(clubMembers.clubId, clubPicks.clubId))
        .where(and(eq(clubMembers.clubId, clubId), eq(clubMembers.userId, userId), eq(clubPicks.id, pickId), eq(clubPicks.phase, 'reading')))
        .for('update');
      if (!pick) throw new ConflictException('The club has changed.');
      await action(tx);
    });
  }

  post(read: CurrentRead, checkpoint: number, body: string) {
    return this.write(read, async (tx) => {
      await tx.insert(clubMessages).values({ pickId: read.pickId, userId: read.userId, checkpoint, body });
    });
  }

  finish(read: CurrentRead) {
    return this.write(read, async (tx) => {
      await tx.update(clubPicks).set({ phase: 'past', closedAt: new Date() }).where(eq(clubPicks.id, read.pickId));
    });
  }

  async meeting(userId: number, pickId: number) {
    const [row] = await this.db
      .select({
        id: clubMeetings.id,
        startsAt: clubMeetings.startsAt,
        checkpoint: clubMeetings.checkpoint,
        going: count(clubAttendees.userId),
        attending: sql<boolean>`coalesce(bool_or(${clubAttendees.userId} = ${userId}),false)`,
      })
      .from(clubMeetings)
      .leftJoin(clubAttendees, eq(clubAttendees.meetingId, clubMeetings.id))
      .where(eq(clubMeetings.pickId, pickId))
      .groupBy(clubMeetings.id);
    return row;
  }

  planMeeting(read: CurrentRead, startsAt: Date, checkpoint: number) {
    return this.write(read, async (tx) => {
      const added = await tx
        .insert(clubMeetings)
        .values({ clubId: read.clubId, pickId: read.pickId, startsAt, checkpoint })
        .onConflictDoNothing()
        .returning({ id: clubMeetings.id });
      if (!added.length) throw new ConflictException('Cancel the existing meeting first.');
    });
  }

  cancelMeeting(read: CurrentRead, meetingId: number) {
    return this.write(read, async (tx) => {
      const removed = await tx
        .delete(clubMeetings)
        .where(and(eq(clubMeetings.id, meetingId), eq(clubMeetings.pickId, read.pickId)))
        .returning({ id: clubMeetings.id });
      if (!removed.length) throw new ConflictException('The meeting changed.');
    });
  }

  setAttendance(read: CurrentRead, meetingId: number, attending: boolean) {
    return this.write(read, async (tx) => {
      const [row] = await tx
        .select({ id: clubMeetings.id })
        .from(clubMeetings)
        .where(and(eq(clubMeetings.id, meetingId), eq(clubMeetings.pickId, read.pickId), gt(clubMeetings.startsAt, new Date())));
      if (!row) throw new ConflictException('The meeting changed.');
      if (attending) await tx.insert(clubAttendees).values({ clubId: read.clubId, meetingId, userId: read.userId }).onConflictDoNothing();
      else await tx.delete(clubAttendees).where(and(eq(clubAttendees.meetingId, meetingId), eq(clubAttendees.userId, read.userId)));
    });
  }
}
