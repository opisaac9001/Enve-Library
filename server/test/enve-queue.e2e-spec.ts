import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { ENVE_QUEUE_LIMIT, type EnveQueue } from '@bookorbit/types';
import {
  audiobookProgress,
  bookFiles,
  bookMetadata,
  books,
  bookTags,
  readingProgress,
  readingQueue,
  tags,
  userContentFilterTags,
  userLibraryAccess,
} from '../src/db/schema';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

import { BookConsolidationService } from '../src/modules/book-consolidation/book-consolidation.service';

const base = '/api/v1/enve/queue';

describe('Up next', { timeout: 90000 }, () => {
  let ctx: ReaderStateIsolationE2EContext;
  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
  });
  afterAll(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
  });

  async function shelf(count: number) {
    const reader = await createUserAndLogin(ctx);
    const library = await createLibraryWithFolder(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
    const rows = await ctx.db
      .insert(books)
      .values(
        Array.from({ length: count }, (_, i) => ({
          ...library,
          folderPath: library.folderPath + '/book-' + i,
        })),
      )
      .returning({ id: books.id, folderPath: books.folderPath });
    await ctx.db.insert(bookMetadata).values(rows.map(({ id }) => ({ bookId: id, title: 'Title ' + id })));
    const files = await ctx.db
      .insert(bookFiles)
      .values(
        rows.map(({ id, folderPath }, i) => ({
          bookId: id,
          libraryFolderId: library.libraryFolderId,
          absolutePath: folderPath + '/book.epub',
          format: 'epub',
          ino: BigInt(i + 1),
        })),
      )
      .returning({ id: bookFiles.id });
    return { reader, library, ids: rows.map(({ id }) => id), files };
  }

  function client(reader: TestUserSession) {
    const headers = authHeader(reader.accessToken);
    const list = async () => {
      const response = await ctx.app.inject({ method: 'GET', url: base, headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('private, no-store');
      return response.json<EnveQueue>().books;
    };
    const put = async (suffix: string, payload: object) => (await ctx.app.inject({ method: 'PUT', url: base + suffix, headers, payload })).statusCode;
    return {
      list,
      put,
      ids: async () => (await list()).map((book) => book.id),
      add: (id: number) => put('/' + id, {}),
      move: (id: number, beforeBookId: number | null) => put('/' + id + '/order', { beforeBookId }),
      remove: async (id: number) => (await ctx.app.inject({ method: 'DELETE', url: base + '/' + id, headers })).statusCode,
    };
  }

  it('preserves independent order and progress in text, audio and synchronized editions', async () => {
    const {
      reader,
      library,
      ids: [a, b, c],
      files,
    } = await shelf(3);
    const second = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, second.userId, library.libraryId);
    const mine = client(reader);
    const theirs = client(second);
    const source = { bookId: a, libraryFolderId: library.libraryFolderId };
    const [overlay, first, last] = await ctx.db
      .insert(bookFiles)
      .values([
        { ...source, absolutePath: library.folderPath + '/read.epub', format: 'epub', mediaOverlayAvailable: true, ino: 4n },
        { ...source, absolutePath: library.folderPath + '/Part 2.mp3', format: 'mp3', durationSeconds: 75, ino: 5n },
        { ...source, absolutePath: library.folderPath + '/Part 10.mp3', format: 'mp3', durationSeconds: 125, ino: 6n },
      ])
      .returning({ id: bookFiles.id });
    await ctx.db.insert(readingProgress).values({ userId: reader.userId, bookFileId: files[0].id, percentage: 30 });
    await ctx.db.insert(audiobookProgress).values({ userId: reader.userId, bookId: a, currentFileId: last.id, percentage: 78 });
    expect(await Promise.all([mine.add(a), mine.add(a), theirs.add(a)])).toEqual([204, 204, 204]);
    expect(await mine.add(b)).toBe(204);
    expect(await mine.add(c)).toBe(204);
    expect(await mine.add(a)).toBe(204);
    expect(await mine.ids()).toEqual([a, b, c]);

    const entries = await mine.list();
    expect(entries[0]).toMatchObject({
      id: a,
      readFileId: files[0].id,
      readFileFormat: 'epub',
      readAlongFileId: overlay.id,
      audioFile: { id: last.id, format: 'mp3' },
      durationSeconds: 200,
      readPercentage: 30,
      audioPercentage: 78,
    });
    expect(JSON.stringify(entries)).not.toContain(library.folderPath);
    expect(await theirs.list()).toMatchObject([{ id: a, audioFile: { id: first.id, format: 'mp3' }, readPercentage: null, audioPercentage: null }]);

    expect(await mine.move(c, a)).toBe(204);
    expect(await mine.ids()).toEqual([c, a, b]);
    expect(await mine.move(a, null)).toBe(204);
    expect(await mine.ids()).toEqual([c, b, a]);
    expect(await theirs.move(c, a)).toBe(404);
    expect(await theirs.remove(c)).toBe(204);
    expect(await mine.ids()).toEqual([c, b, a]);
    expect(await mine.remove(a)).toBe(204);
    expect(await mine.remove(a)).toBe(204);
    expect(await mine.ids()).toEqual([c, b]);
    expect(await theirs.ids()).toEqual([a]);
  });

  it('never surfaces missing, filtered or revoked entries, including as reorder anchors', async () => {
    const {
      reader,
      ids: [allowed, blocked, missing],
    } = await shelf(3);
    const api = client(reader);
    const [tag] = await ctx.db.insert(tags).values({ name: randomUUID() }).returning();
    await ctx.db.insert(userContentFilterTags).values({ userId: reader.userId, tagId: tag.id, filterType: 'exclude' });
    for (const id of [allowed, blocked, missing]) expect(await api.add(id)).toBe(204);
    await ctx.db.insert(bookTags).values({ bookId: blocked, tagId: tag.id });
    await ctx.db.update(books).set({ status: 'missing' }).where(eq(books.id, missing));
    expect(await api.ids()).toEqual([allowed]);
    for (const id of [blocked, missing]) {
      expect(await api.add(id)).toBe(404);
      expect(await api.move(allowed, id)).toBe(404);
      expect(await api.move(id, null)).toBe(404);
    }
    await ctx.db.delete(userLibraryAccess).where(eq(userLibraryAccess.userId, reader.userId));
    expect(await api.list()).toEqual([]);
    expect(await api.add(allowed)).toBe(404);
    expect(await api.move(allowed, null)).toBe(404);
  });

  it('serializes competing changes without losing other placements or resurrecting removed items', async () => {
    const {
      reader,
      ids: [a, b, c, d, e],
    } = await shelf(5);
    const api = client(reader);
    for (const id of [a, b, c, d]) expect(await api.add(id)).toBe(204);
    expect(await Promise.all([api.move(d, c), api.move(b, a), api.add(e)])).toEqual([204, 204, 204]);
    expect(await api.ids()).toEqual([b, a, d, c, e]);
    const [removed, moved] = await Promise.all([api.remove(a), api.move(a, null)]);
    expect(removed).toBe(204);
    expect([204, 404]).toContain(moved);
    expect(await api.ids()).toEqual([b, d, c, e]);
  });

  it('enforces capacity under concurrent adds and reuses only the first unavailable slot when full', async () => {
    const { reader, ids } = await shelf(ENVE_QUEUE_LIMIT + 2);
    const api = client(reader);
    const initial = ids.slice(0, ENVE_QUEUE_LIMIT - 1);
    const [a, b, c] = ids.slice(initial.length);
    await ctx.db.insert(readingQueue).values(initial.map((bookId, i) => ({ bookId, userId: reader.userId, position: i + 1 })));
    const results = await Promise.all([api.add(a), api.add(b)]);
    expect([...results].sort()).toEqual([204, 409]);
    const winner = results[0] === 204 ? a : b;
    expect(await api.add(winner)).toBe(204);
    expect(await api.ids()).toEqual([...initial, winner]);
    const missing = initial.slice(0, 2);
    await ctx.db.update(books).set({ status: 'missing' }).where(inArray(books.id, missing));
    expect(await api.add(c)).toBe(204);
    await ctx.db.update(books).set({ status: 'present' }).where(inArray(books.id, missing));
    expect(await api.ids()).toEqual([...initial.slice(1), winner, c]);
  });

  it('preserves each reader’s earliest position when a duplicate holds only queue data', async () => {
    const {
      reader,
      library,
      ids: [targetBookId, duplicateBookId, other],
    } = await shelf(3);
    const peer = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, peer.userId, library.libraryId);
    const mine = client(reader);
    const theirs = client(peer);
    for (const id of [duplicateBookId, other, targetBookId]) expect(await mine.add(id)).toBe(204);
    for (const id of [other, duplicateBookId]) expect(await theirs.add(id)).toBe(204);

    const service = ctx.app.get(BookConsolidationService);
    const absorbed = await ctx.db.transaction((tx) =>
      service.absorbDuplicate(tx, { targetBookId, duplicateBookId, incomingFiles: [], mergedByUserId: null }),
    );
    expect(absorbed).toBe(true);
    expect(await mine.ids()).toEqual([targetBookId, other]);
    expect(await theirs.ids()).toEqual([other, targetBookId]);
  });

  it('replays queue edits by merged book and anchor IDs only for readers who can see the surviving book', async () => {
    const {
      reader,
      library,
      ids: [targetBookId, sourceBookId, other],
    } = await shelf(3);
    const peer = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, peer.userId, library.libraryId);
    const mine = client(reader);
    const theirs = client(peer);
    for (const api of [mine, theirs]) {
      expect(await api.add(sourceBookId)).toBe(204);
      expect(await api.add(other)).toBe(204);
    }
    const service = ctx.app.get(BookConsolidationService);
    await ctx.db.transaction((tx) => service.consolidate(tx, { targetBookId, sourceBookId, destination: null, mergedByUserId: null }));

    expect(await mine.move(sourceBookId, null)).toBe(204);
    expect(await mine.ids()).toEqual([other, targetBookId]);
    expect(await mine.move(sourceBookId, other)).toBe(204);
    expect(await mine.ids()).toEqual([targetBookId, other]);
    expect(await mine.move(other, sourceBookId)).toBe(204);
    expect(await mine.ids()).toEqual([other, targetBookId]);
    expect(await mine.remove(sourceBookId)).toBe(204);
    expect(await mine.ids()).toEqual([other]);
    expect(await theirs.ids()).toEqual([targetBookId, other]);
    expect(await mine.add(sourceBookId)).toBe(204);
    expect(await mine.add(targetBookId)).toBe(204);
    expect(await mine.ids()).toEqual([other, targetBookId]);

    const [tag] = await ctx.db.insert(tags).values({ name: randomUUID() }).returning();
    await ctx.db.insert(userContentFilterTags).values({ userId: peer.userId, tagId: tag.id, filterType: 'exclude' });
    await ctx.db.insert(bookTags).values({ bookId: targetBookId, tagId: tag.id });
    expect(await theirs.ids()).toEqual([other]);
    expect(await theirs.add(sourceBookId)).toBe(404);
    expect(await theirs.move(other, sourceBookId)).toBe(404);
    expect(await theirs.remove(sourceBookId)).toBe(204);
    await ctx.db.delete(bookTags).where(eq(bookTags.tagId, tag.id));
    expect(await theirs.ids()).toEqual([targetBookId, other]);
  });

  it('requires a signed-in reader and rejects malformed IDs and unrecognized fields', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: base })).statusCode).toBe(401);
    const {
      reader,
      ids: [a],
    } = await shelf(1);
    const api = client(reader);
    for (const id of ['0', '-3', '1e2', '2147483648']) expect(await api.put('/' + id, {})).toBe(400);
    expect(await api.put('/' + a, { userId: reader.userId })).toBe(400);
    expect(await api.add(a)).toBe(204);
    for (const payload of [{}, { beforeBookId: '1' }, { beforeBookId: 0 }, { beforeBookId: null, extra: true }]) {
      expect(await api.put('/' + a + '/order', payload)).toBe(400);
    }
    expect(await api.ids()).toEqual([a]);
  });
});
