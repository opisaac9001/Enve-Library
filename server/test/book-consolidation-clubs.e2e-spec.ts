import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';

import { books, clubAttendees, clubCheckpoints, clubMeetings, clubMembers, clubMessages, clubPicks, clubs, clubVotes, users } from '../src/db/schema';
import { BookConsolidationService } from '../src/modules/book-consolidation/book-consolidation.service';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

describe('Club picks during book consolidation', { timeout: 90_000 }, () => {
  let ctx: E2EContext;
  let service: BookConsolidationService;
  let ownerId: number;
  let readerId: number;

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    service = ctx.app.get(BookConsolidationService);
    const [owner, reader] = await ctx.db
      .insert(users)
      .values(['Host', 'Member'].map((name) => ({ name, username: randomUUID(), passwordHash: randomUUID() })))
      .returning({ id: users.id });
    ownerId = owner.id;
    readerId = reader.id;
  });

  afterAll(async () => {
    if (ctx) await closeE2EContext(ctx);
  });

  async function setup(names: string[]) {
    const rootPath = `/tmp/club-merge-${randomUUID()}`;
    const library = await seedLibrary(ctx.db, { rootPath, mode: 'book_per_folder' });
    const [target, source] = await ctx.db
      .insert(books)
      .values(['target', 'source'].map((folder) => ({ ...library, folderPath: `${rootPath}/${folder}` })))
      .returning({ id: books.id });
    const groups = await ctx.db
      .insert(clubs)
      .values(names.map((name) => ({ name, ownerId })))
      .returning({ id: clubs.id });
    const ids = groups.map(({ id }) => id);
    await ctx.db.insert(clubMembers).values(ids.flatMap((clubId) => [ownerId, readerId].map((userId) => ({ clubId, userId }))));
    return { targetBookId: target.id, sourceBookId: source.id, ids };
  }

  it('absorbs a duplicate with only archived club history and keeps separate discussions for each read', async () => {
    const {
      targetBookId,
      sourceBookId,
      ids: [clubId],
    } = await setup(['Rereads']);
    const [first, second] = await ctx.db
      .insert(clubPicks)
      .values([
        { clubId, bookId: targetBookId, phase: 'past', closedAt: new Date('2025-01-01') },
        { clubId, bookId: sourceBookId, phase: 'past', closedAt: new Date('2026-01-01') },
      ])
      .returning();
    const [message] = await ctx.db
      .insert(clubMessages)
      .values({ pickId: second.id, userId: readerId, checkpoint: 25, body: 'A second look' })
      .returning();

    const absorbed = await ctx.db.transaction((tx) =>
      service.absorbDuplicate(tx, { targetBookId, duplicateBookId: sourceBookId, incomingFiles: [], mergedByUserId: null }),
    );

    expect(absorbed).toBe(true);
    expect(await ctx.db.select().from(books).where(eq(books.id, sourceBookId))).toEqual([]);
    expect(await ctx.db.select().from(clubPicks).where(eq(clubPicks.clubId, clubId)).orderBy(clubPicks.id)).toEqual([
      first,
      { ...second, bookId: targetBookId },
    ]);
    expect(await ctx.db.select().from(clubMessages).where(eq(clubMessages.id, message.id))).toEqual([message]);
  });

  it('keeps current reads in either direction and combines ballot votes only within each club', async () => {
    const { targetBookId, sourceBookId, ids } = await setup(['Current source', 'Current target', 'Split vote', 'Single nomination']);
    const [a, b, c, d] = ids;
    const [current, targetBallot, otherCurrent, sourceBallot, ballot, duplicate, single] = await ctx.db
      .insert(clubPicks)
      .values([
        { clubId: a, bookId: sourceBookId, phase: 'reading', finishBy: new Date('2030-01-01') },
        { clubId: a, bookId: targetBookId },
        { clubId: b, bookId: targetBookId, phase: 'reading' },
        { clubId: b, bookId: sourceBookId },
        { clubId: c, bookId: targetBookId },
        { clubId: c, bookId: sourceBookId },
        { clubId: d, bookId: sourceBookId },
      ])
      .returning();
    await ctx.db.insert(clubVotes).values([
      { clubId: a, userId: ownerId, pickId: targetBallot.id },
      { clubId: b, userId: ownerId, pickId: sourceBallot.id },
      { clubId: c, userId: ownerId, pickId: ballot.id },
      { clubId: c, userId: readerId, pickId: duplicate.id },
      { clubId: d, userId: readerId, pickId: single.id },
    ]);
    const checkpoint = { clubId: a, pickId: current.id, userId: readerId, checkpoint: 50 };
    await ctx.db.insert(clubCheckpoints).values(checkpoint);
    const [meeting] = await ctx.db
      .insert(clubMeetings)
      .values({ clubId: a, pickId: current.id, startsAt: new Date('2030-01-01'), checkpoint: 75 })
      .returning();
    const attendee = { clubId: a, meetingId: meeting.id, userId: readerId };
    await ctx.db.insert(clubAttendees).values(attendee);

    await ctx.db.transaction((tx) => service.consolidate(tx, { targetBookId, sourceBookId, destination: null, mergedByUserId: null }));

    expect(await ctx.db.select().from(clubPicks).where(inArray(clubPicks.clubId, ids)).orderBy(clubPicks.id)).toEqual([
      { ...current, bookId: targetBookId },
      otherCurrent,
      ballot,
      { ...single, bookId: targetBookId },
    ]);
    expect(await ctx.db.select().from(clubVotes).where(inArray(clubVotes.clubId, ids)).orderBy(clubVotes.clubId, clubVotes.userId)).toEqual([
      { clubId: c, userId: ownerId, pickId: ballot.id },
      { clubId: c, userId: readerId, pickId: ballot.id },
      { clubId: d, userId: readerId, pickId: single.id },
    ]);
    expect(await ctx.db.select().from(clubCheckpoints).where(eq(clubCheckpoints.pickId, current.id))).toEqual([checkpoint]);
    expect(await ctx.db.select().from(clubMeetings).where(eq(clubMeetings.pickId, current.id))).toEqual([meeting]);
    expect(await ctx.db.select().from(clubAttendees).where(eq(clubAttendees.meetingId, meeting.id))).toEqual([attendee]);
  });
});
