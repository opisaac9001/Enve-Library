import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { ClubHostCandidates, ClubRoom } from '@bookorbit/types';
import { clubMembers, clubMessages, clubs, audiobookProgress, readingProgress, userBookStatus, users } from '../src/db/schema';
import { BookConsolidationService } from '../src/modules/book-consolidation/book-consolidation.service';
import { createEpubFixture } from './e2e/authorization-matrix/authorization-matrix-fixture-builder';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type AuthorizationMatrixE2EContext,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

describe('Native library clubs', { timeout: 90000 }, () => {
  let ctx: AuthorizationMatrixE2EContext;
  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
  });
  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  async function send(account: TestUserSession, path: string, payload?: object, status = payload ? 204 : 200) {
    const response = await ctx.app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      headers: authHeader(account.accessToken),
      ...(payload ? { payload } : {}),
    });
    expect(response.statusCode, response.body).toBe(status);
    return response.body ? response.json() : null;
  }

  function deleteUser(account: TestUserSession) {
    return ctx.app.inject({ method: 'DELETE', url: '/api/v1/users/' + account.userId, headers: authHeader(ctx.adminToken) });
  }

  it('keeps membership, library visibility and spoiler gates independent', async () => {
    const library = await createLibraryWithFolder(ctx, { name: randomUUID() });
    const path = await createEpubFixture(library.folderPath, 'glass.epub', { title: 'The Glass Tide' });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, path);
    const host = await createUserAndLogin(ctx, { permissions: [] });
    const reader = await createUserAndLogin(ctx, { permissions: [] });
    const guest = await createUserAndLogin(ctx, { permissions: [] });
    for (const account of [host, reader]) await grantLibraryAccess(ctx, account.userId, library.libraryId);
    const call = (account: TestUserSession, path: string, payload?: object) =>
      ctx.app.inject({
        method: payload ? 'POST' : 'GET',
        url: '/api/v1/clubs' + path,
        headers: authHeader(account.accessToken),
        ...(payload ? { payload } : {}),
      });
    const created = await call(host, '', { name: 'Sunday readers' });
    expect(created.statusCode, created.body).toBe(201);
    const room = '/' + created.json().id;
    const view = async (account: TestUserSession) => (await call(account, room)).json<ClubRoom>();
    expect((await call(reader, room)).statusCode).toBe(404);
    expect((await call(host, room + '/nominate', { bookId, userId: reader.userId })).statusCode).toBe(400);
    const { id: pickId } = (await call(host, room + '/nominate', { bookId })).json();
    expect(pickId).toBeDefined();
    for (const member of [reader, guest]) {
      const invite = (await call(host, room + '/invite', {})).json();
      expect((await call(member, '/join', invite)).statusCode).toBe(201);
      expect((await call(member, '/join', invite)).statusCode).toBe(404);
    }
    expect((await view(guest)).ballot).toEqual([]);
    expect((await call(guest, room + '/vote', { pickId })).statusCode).toBe(404);
    for (let i = 0; i < 2; i++) expect((await call(reader, room + '/vote', { pickId })).statusCode).toBe(204);
    expect((await view(host)).ballot[0]).toMatchObject({ votes: 1, mine: false });
    expect((await call(reader, room + '/start', { pickId })).statusCode).toBe(403);
    expect((await call(host, room + '/start', { pickId })).statusCode).toBe(204);
    expect((await view(guest)).current).toBeNull();
    expect((await call(reader, '/reading/' + bookId)).json()).toMatchObject([{ name: 'Sunday readers', host: false }]);
    expect((await call(guest, '/reading/' + bookId)).statusCode).toBe(404);
    const post = { pickId, body: 'The lighthouse opens.', checkpoint: 50 };
    expect((await call(reader, room + '/discuss', post)).statusCode).toBe(403);
    await ctx.db.insert(readingProgress).values({ userId: host.userId, bookFileId, percentage: 60 });
    expect((await call(host, room + '/discuss', post)).statusCode).toBe(204);
    expect((await view(reader)).current).toMatchObject({ progress: 0, posts: [] });
    await ctx.db.insert(readingProgress).values({ userId: reader.userId, bookFileId, percentage: 50 });
    expect((await view(reader)).current?.posts[0].body).toBe(post.body);
    await ctx.db.update(readingProgress).set({ percentage: 49.9 }).where(eq(readingProgress.userId, reader.userId));
    expect((await view(reader)).current?.posts).toEqual([]);
    await ctx.db.insert(audiobookProgress).values({ userId: reader.userId, bookId, currentFileId: bookFileId, percentage: 75 });
    expect((await view(reader)).current?.progress).toBe(75);
    expect((await view(host)).current?.progress).toBe(60);
    await ctx.db.insert(userBookStatus).values({ userId: reader.userId, bookId, status: 'read' });
    expect((await view(reader)).current?.progress).toBe(100);
    expect((await call(reader, room + '/discuss', { ...post, checkpoint: 40 })).statusCode).toBe(400);
    expect((await call(reader, room + '/discuss', { ...post, body: '   ' })).statusCode).toBe(400);

    await ctx.db.insert(clubMessages).values(
      Array.from({ length: 65 }, (_, n) => ({
        pickId,
        userId: host.userId,
        checkpoint: 25,
        body: 'Thought ' + n,
      })),
    );
    const first = (await view(reader)).current!;
    expect(first.posts.filter((item) => item.checkpoint === 50)).toHaveLength(1);
    expect(first.olderCheckpoints).toEqual([25]);
    const pathForPosts = room + '/reads/' + pickId + '/posts?checkpoint=';
    const posts = first.posts.filter((item) => item.checkpoint === 25);
    expect(posts).toHaveLength(12);
    let before = posts.at(-1)!.id;
    while (before) {
      const response = await call(reader, pathForPosts + '25&before=' + before);
      expect(response.statusCode).toBe(200);
      const page = response.json();
      expect(page.posts.length).toBeLessThanOrEqual(12);
      expect(page.posts[0].id).toBeLessThan(before);
      posts.push(...page.posts);
      before = page.next;
    }
    expect(posts.map((item) => item.body)).toEqual(Array.from({ length: 65 }, (_, n) => 'Thought ' + (64 - n)));
    expect((await call(host, pathForPosts + '75')).statusCode).toBe(403);
    expect((await call(guest, pathForPosts + '0')).statusCode).toBe(404);
    for (const invalid of ['', '42', '25&before=0', '25&checkpoint=0']) {
      expect((await call(reader, pathForPosts + invalid)).statusCode).toBe(400);
    }
    expect((await call(host, room + '/transfer', { userId: reader.userId })).statusCode).toBe(204);
    expect((await call(host, room + '/finish', { pickId })).statusCode).toBe(403);
    expect((await view(reader)).current).toMatchObject({ id: pickId, progress: 100 });
    expect((await call(reader, room + '/finish', { pickId })).statusCode).toBe(204);
  });

  it('resolves merged books for nominations and reading clubs without bypassing library or membership checks', async () => {
    const library = await createLibraryWithFolder(ctx, { name: randomUUID() });
    const target = await createEpubFixture(library.folderPath, 'target.epub', { title: 'The Long Road' });
    const source = await createEpubFixture(library.folderPath, 'source.epub', { title: 'The Old Road' });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId: targetBookId } = await locateBookByAbsolutePath(ctx, target);
    const { bookId: sourceBookId } = await locateBookByAbsolutePath(ctx, source);
    const service = ctx.app.get(BookConsolidationService);
    await ctx.db.transaction((tx) => service.consolidate(tx, { targetBookId, sourceBookId, destination: null, mergedByUserId: null }));

    const [host, guest, outsider] = await Promise.all(Array.from({ length: 3 }, () => createUserAndLogin(ctx, { permissions: [] })));
    for (const account of [host, outsider]) await grantLibraryAccess(ctx, account.userId, library.libraryId);
    const room = 'clubs/' + (await send(host, 'clubs', { name: 'Road readers' }, 201)).id;
    await send(guest, 'clubs/join', await send(host, room + '/invite', {}, 201), 201);
    const nomination = { bookId: sourceBookId };
    await send(guest, room + '/nominate', nomination, 404);
    await send(outsider, room + '/nominate', nomination, 404);
    const { id: pickId } = await send(host, room + '/nominate', nomination, 201);
    expect((await send(host, room)).ballot).toMatchObject([{ id: pickId, bookId: targetBookId }]);
    await send(host, room + '/start', { pickId });

    const reading = 'clubs/reading/' + sourceBookId;
    expect(await send(host, reading)).toMatchObject([{ name: 'Road readers', host: true }]);
    expect(await send(outsider, reading)).toEqual([]);
    await send(guest, reading, undefined, 404);
  });

  it('keeps club shelves, meetings, print checkpoints and the archive scoped to members and book access', async () => {
    const library = await createLibraryWithFolder(ctx, { name: randomUUID() });
    const path = await createEpubFixture(library.folderPath, 'maps.epub', { title: 'Night Maps' });
    const second = await createEpubFixture(library.folderPath, 'atlas.epub', { title: 'Night Atlas' });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId } = await locateBookByAbsolutePath(ctx, path);
    const nextBook = await locateBookByAbsolutePath(ctx, second);
    const [host, reader, guest, outsider] = await Promise.all(Array.from({ length: 4 }, () => createUserAndLogin(ctx, { permissions: [] })));
    for (const account of [host, reader, outsider]) await grantLibraryAccess(ctx, account.userId, library.libraryId);
    const room = 'clubs/' + (await send(host, 'clubs', { name: 'Evening crew' }, 201)).id;
    const read = async (account: TestUserSession) => (await send(account, room)).current;
    const shelf = async (account: TestUserSession, operator = 'isClubRead') =>
      (
        await send(
          account,
          'books/query',
          {
            filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'clubPick', operator }] },
            sort: [],
            pagination: { page: 0, size: 10 },
          },
          201,
        )
      ).total;
    for (const account of [reader, guest]) {
      await send(account, 'clubs/join', await send(host, room + '/invite', {}, 201), 201);
    }
    const pickId = (await send(reader, room + '/nominate', { bookId }, 201)).id;
    expect(await shelf(reader)).toBe(0);
    await send(host, room + '/start', { pickId, expectedCurrentPickId: null });
    const nextPick = await send(host, room + '/nominate', { bookId: nextBook.bookId }, 201);
    await send(reader, room + '/vote', { pickId: nextPick.id });
    await send(host, room + '/start', { pickId: nextPick.id, expectedCurrentPickId: 0 }, 400);
    for (const expectedCurrentPickId of [null, nextPick.id]) {
      await send(host, room + '/start', { pickId: nextPick.id, expectedCurrentPickId }, 409);
    }
    expect(await send(reader, room)).toMatchObject({ current: { id: pickId }, ballot: [{ id: nextPick.id, votes: 1, mine: true }] });
    expect((await send(reader, room + '/archive')).picks).toEqual([]);
    expect(await shelf(reader)).toBe(1);
    expect(await shelf(outsider)).toBe(0);
    const plan = { pickId, checkpoint: 75, startsAt: new Date(Date.now() + 86400000).toISOString() };
    await send(reader, room + '/meeting', plan, 403);
    await send(host, room + '/meeting', { ...plan, checkpoint: 12 }, 400);
    await send(host, room + '/meeting', { ...plan, startsAt: '2021-01-01T00:00:00Z' }, 400);
    await send(host, room + '/meeting', plan);
    await send(host, room + '/meeting', plan, 409);
    const meetingId = (await read(reader)).meeting.id;
    expect(await send(reader, 'clubs/agenda')).toMatchObject([{ name: 'Evening crew', bookId, startsAt: plan.startsAt, checkpoint: 75 }]);
    expect((await send(reader, 'enve/hearth')).agenda).toEqual(await send(reader, 'clubs/agenda'));
    for (const account of [guest, outsider]) {
      expect((await send(account, 'enve/hearth')).agenda).toEqual([]);
      expect(await send(account, 'clubs/agenda')).toEqual([]);
      await send(account, room + '/attend', { pickId, meetingId, attending: true }, 404);
      await send(account, room + '/checkpoint', { pickId, checkpoint: 75 }, 404);
    }
    for (const attending of [true, true, false, true]) {
      await send(reader, room + '/attend', { pickId, meetingId, attending });
      expect((await read(host)).meeting).toEqual({
        id: meetingId,
        startsAt: plan.startsAt,
        checkpoint: 75,
        attending: false,
        going: attending ? 1 : 0,
      });
    }
    await send(reader, room + '/cancel', { pickId, meetingId }, 403);
    await send(host, room + '/cancel', { pickId, meetingId });
    await send(host, room + '/meeting', plan);
    await send(reader, room + '/attend', { pickId, meetingId, attending: true }, 409);
    expect((await read(host)).meeting.going).toBe(0);
    await send(reader, room + '/checkpoint', { pickId, checkpoint: 75 });
    expect(await read(reader)).toMatchObject({ offline: 75, progress: 0 });
    await send(reader, room + '/discuss', { pickId, checkpoint: 75, body: 'Private until the third checkpoint' });
    const messageId = (await read(reader)).posts[0].id;
    expect(await read(host)).toMatchObject({ offline: 0, progress: 0, posts: [] });
    await send(host, room + '/remove-post', { pickId, messageId }, 404);
    await send(reader, room + '/finish', { pickId }, 403);
    await send(host, room + '/finish', { pickId });
    await send(host, room + '/start', { pickId: nextPick.id, expectedCurrentPickId: pickId }, 409);
    expect(await shelf(reader)).toBe(0);
    expect(await shelf(reader, 'isPastClubRead')).toBe(1);
    expect(await send(reader, 'clubs/agenda')).toEqual([]);
    await send(reader, room + '/discuss', { pickId, checkpoint: 0, body: 'Closed' }, 404);
    expect((await send(reader, room + '/archive')).picks).toMatchObject([{ id: pickId, bookId }]);
    expect((await send(guest, room + '/archive')).picks).toEqual([]);
    await send(reader, room + '/archive?before=bogus', undefined, 400);
    await send(outsider, room + '/archive', undefined, 404);
    const archive = room + '/archive/' + pickId;
    await send(guest, archive, undefined, 404);
    expect((await send(host, archive)).posts).toEqual([]);
    expect((await send(reader, archive)).posts).toMatchObject([{ mine: true, id: messageId }]);
    const thread = room + '/reads/' + pickId + '/posts?checkpoint=75';
    expect((await send(reader, thread)).posts[0].id).toBe(messageId);
    await send(outsider, thread, undefined, 404);
    await send(reader, room + '/checkpoint', { pickId, checkpoint: 0 });
    await send(reader, thread, undefined, 403);
    expect((await send(reader, archive)).posts).toEqual([]);
    await send(host, room + '/checkpoint', { pickId, checkpoint: 100 });
    await send(host, room + '/remove-post', { pickId, messageId });
    expect((await send(host, archive)).posts).toEqual([]);
    await send(host, room + '/leave', {}, 403);
    await send(reader, room + '/leave', {});
    await send(reader, archive, undefined, 404);
    expect(await shelf(reader, 'isPastClubRead')).toBe(0);
  });

  it('keeps the club when hosting changes and invalidates the outgoing invitation', async () => {
    const [host, reader, outsider] = await Promise.all(Array.from({ length: 3 }, () => createUserAndLogin(ctx)));
    const { id } = await send(host, 'clubs', { name: 'The old library' }, 201);
    const room = 'clubs/' + id;
    const members = room + '/members';
    const transfer = room + '/transfer';
    await send(reader, 'clubs/join', await send(host, room + '/invite', {}, 201), 201);
    const pending = await send(host, room + '/invite', {}, 201);
    const target = { userId: reader.userId };
    await send(outsider, members, undefined, 404);
    await send(outsider, transfer, target, 404);
    await send(reader, members, undefined, 403);
    await send(reader, transfer, target, 403);
    await send(host, members + '?after=0', undefined, 400);
    await send(host, transfer, { ...target, ownerId: host.userId }, 400);
    await send(host, transfer, { userId: host.userId }, 409);
    await send(host, transfer, { userId: outsider.userId }, 409);

    const extras = await ctx.db
      .insert(users)
      .values(
        Array.from({ length: 27 }, (_, i) => ({
          username: randomUUID(),
          name: 'Reader ' + i,
          passwordHash: randomUUID(),
          active: i !== 25,
          provisioningMethod: i === 26 ? 'shared' : 'local',
        })),
      )
      .returning({ id: users.id, name: users.name });
    await ctx.db.insert(clubMembers).values(extras.map(({ id: userId }) => ({ clubId: id, userId })));
    const first: ClubHostCandidates = await send(host, members);
    expect(first.members).toHaveLength(25);
    expect(first.members[0]).toEqual({ id: reader.userId, name: expect.any(String) });
    expect(first.next).toBe(first.members[24].id);
    expect(await send(host, members + '?after=' + first.next)).toEqual({ members: [extras[24]], next: null });
    for (const member of extras.slice(25)) await send(host, transfer, { userId: member.id }, 409);

    expect((await deleteUser(host)).statusCode).toBe(409);
    await send(host, transfer, target);
    expect(await send(host, room)).toMatchObject({ host: false, readers: 29 });
    expect(await send(reader, room)).toMatchObject({ host: true, readers: 29 });
    await send(host, members, undefined, 403);
    await send(host, transfer, target, 403);
    await send(host, room + '/invite', {}, 404);
    await send(outsider, 'clubs/join', pending, 404);
    await send(reader, room + '/leave', {}, 403);
    await send(host, room + '/leave', {});
    await send(reader, transfer, { userId: host.userId }, 409);
    expect((await deleteUser(host)).statusCode).toBe(204);
    expect((await deleteUser(reader)).statusCode).toBe(409);
    expect(await send(reader, room)).toMatchObject({ host: true, readers: 28 });
  });

  it('serializes a host transfer against deleting the recipient and still allows deleting a solo club owner', async () => {
    const [host, reader] = await Promise.all([createUserAndLogin(ctx), createUserAndLogin(ctx)]);
    const { id } = await send(host, 'clubs', { name: 'Quiet hours' }, 201);
    const room = 'clubs/' + id;
    await send(reader, 'clubs/join', await send(host, room + '/invite', {}, 201), 201);
    const [transfer, deletion] = await Promise.all([
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/' + room + '/transfer',
        headers: authHeader(host.accessToken),
        payload: { userId: reader.userId },
      }),
      deleteUser(reader),
    ]);
    expect([transfer.statusCode, deletion.statusCode].sort()).toEqual([204, 409]);
    if (transfer.statusCode === 204) {
      expect(await send(reader, room)).toMatchObject({ host: true, readers: 2 });
      await send(host, room + '/leave', {});
      expect((await deleteUser(reader)).statusCode).toBe(204);
    } else {
      expect(await send(host, room)).toMatchObject({ host: true, readers: 1 });
      expect((await deleteUser(host)).statusCode).toBe(204);
    }
    expect(await ctx.db.select().from(clubs).where(eq(clubs.id, id))).toEqual([]);
  });
});
