import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { BookRepository } from '../src/modules/book/book.repository';
import type { EnveHearth, EnveListening, EnvePositionBatch } from '@bookorbit/types';
import {
  audiobookProgress,
  bookFiles,
  bookMetadata,
  books,
  koreaderProgressResets,
  readingProgress,
  readingSessions,
  userBookStatus,
} from '../src/db/schema';
import { createEpubFixture, writeFixtureFile } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

describe('Enve Library resume positions', { timeout: 90000 }, () => {
  let ctx: ReaderStateIsolationE2EContext;
  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
  });
  afterAll(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
  });

  async function currentlyReading(reader: TestUserSession) {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/enve/hearth', headers: authHeader(reader.accessToken) });
    expect(res.statusCode).toBe(200);
    return res.json<EnveHearth>().currentlyReading;
  }

  async function positions(reader: TestUserSession, bookIds: number[]) {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/enve/positions',
      headers: authHeader(reader.accessToken),
      payload: { bookIds },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    return response.json<EnvePositionBatch>().books;
  }

  async function home(reader: TestUserSession) {
    return (await currentlyReading(reader))?.books;
  }

  it('preserves separate positions for a mixed book without exposing another account or a filesystem path', async () => {
    const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const path = await createEpubFixture(library.folderPath, 'Atlas/Atlas.epub', { title: 'Atlas' });
    const audio = await writeFixtureFile(library.folderPath, 'Atlas/Track 2.m4b', Buffer.alloc(512));
    const second = await writeFixtureFile(library.folderPath, 'Atlas/Track 10.m4b', Buffer.alloc(513));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, path);
    const firstTrack = await locateBookByAbsolutePath(ctx, audio);
    const secondTrack = await locateBookByAbsolutePath(ctx, second);
    expect(secondTrack.bookId).toBe(bookId);
    const owner = await createUserAndLogin(ctx);
    const peer = await createUserAndLogin(ctx);
    for (const reader of [owner, peer]) {
      await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
      await ctx.db.insert(userBookStatus).values({ bookId, userId: reader.userId, status: 'reading' });
    }
    await ctx.db.update(bookFiles).set({ durationSeconds: 123 }).where(eq(bookFiles.id, firstTrack.bookFileId));
    await ctx.db.update(bookFiles).set({ durationSeconds: 60 }).where(eq(bookFiles.id, secondTrack.bookFileId));
    const operationId = randomUUID();
    const manifestRevision = '7'.repeat(64);
    const cfi = 'epubcfi(/6/4!/4/2:1)';
    await ctx.db.insert(readingProgress).values({ userId: owner.userId, bookFileId, percentage: 24, cfi });
    await ctx.db.insert(audiobookProgress).values({
      userId: owner.userId,
      bookId,
      currentFileId: secondTrack.bookFileId,
      percentage: 72,
      positionSeconds: 8.25,
      operationId,
      manifestRevision,
    });
    const rows = await home(owner);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({
      bookId,
      readFileId: bookFileId,
      positions: [{ fileId: bookFileId, percentage: 24, cfi }],
      audioPosition: {
        currentFileId: secondTrack.bookFileId,
        positionSeconds: 8.25,
        globalPositionMs: 131250,
        totalDurationMs: 183000,
        percentage: 72,
        assetId: expect.stringMatching(/^aud_/),
      },
    });
    expect(JSON.stringify(rows)).not.toContain(library.folderPath);
    const batch = await positions(owner, [bookId]);
    expect(batch).toMatchObject([
      {
        bookId,
        canonicalBookId: bookId,
        status: 'available',
        positions: rows?.[0]?.positions,
        resets: [],
        audioPosition: { ...rows?.[0]?.audioPosition, operationId, manifestRevision },
      },
    ]);
    expect(JSON.stringify(batch)).not.toContain(library.folderPath);
    expect(await positions(peer, [bookId])).toMatchObject([{ bookId, positions: [], audioPosition: null, resets: [] }]);
    expect(await home(peer)).toMatchObject([{ bookId, positions: [], audioPosition: null, audioFile: { id: firstTrack.bookFileId, format: 'm4b' } }]);
    expect(await home(await createUserAndLogin(ctx))).toEqual([]);
    await ctx.db.update(bookFiles).set({ durationSeconds: null }).where(eq(bookFiles.id, firstTrack.bookFileId));
    expect((await home(owner))?.[0]?.audioPosition).toMatchObject({ globalPositionMs: null, totalDurationMs: null });
  });

  it('resumes the exact track and counts only authorized listening time across local midnight', async () => {
    const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const first = await writeFixtureFile(library.folderPath, 'Letters/Part 2.mp3', Buffer.alloc(512));
    const last = await writeFixtureFile(library.folderPath, 'Letters/Part 10.mp3', Buffer.alloc(513));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, first);
    const track = await locateBookByAbsolutePath(ctx, last);
    expect(track.bookId).toBe(bookId);
    const owner = await createUserAndLogin(ctx);
    const peer = await createUserAndLogin(ctx);
    const userId = owner.userId;
    for (const reader of [owner, peer]) await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
    await ctx.db.update(bookFiles).set({ durationSeconds: 120 }).where(eq(bookFiles.bookId, bookId));
    await ctx.db
      .update(bookMetadata)
      .set({
        chapters: [
          { title: 'Opening', startMs: 0 },
          { title: 'Second letter', startMs: 98000 },
        ],
      })
      .where(eq(bookMetadata.bookId, bookId));
    await ctx.db.insert(audiobookProgress).values({ userId, bookId, currentFileId: track.bookFileId, percentage: 55, positionSeconds: 12 });
    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    midnight.setUTCDate(midnight.getUTCDate() - 1);
    const session = {
      userId,
      bookId,
      bookFileId,
      startedAt: new Date(+midnight - 120000),
      endedAt: new Date(+midnight + 60000),
      durationSeconds: 90,
    };
    await ctx.db.insert(readingSessions).values([
      { ...session, sessionId: randomUUID(), sessionType: 'listen' },
      { ...session, sessionId: randomUUID(), sessionType: 'tts' },
      { ...session, sessionId: randomUUID(), sessionType: 'read', durationSeconds: 30 },
      { ...session, sessionId: randomUUID(), sessionType: 'read', bookFileId: null },
    ]);
    const listen = async (reader: TestUserSession) => {
      const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/enve/listening', headers: authHeader(reader.accessToken) });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.body).not.toContain(library.folderPath);
      return res.json<EnveListening>();
    };
    const page = await listen(owner);
    expect(page.listening).toMatchObject([
      {
        bookId,
        fileId: bookFileId,
        tracks: 2,
        durationMs: 240000,
        progress: { positionMs: 132000, chapter: 'Second letter', chapterStartMs: 98000, chapterEndMs: 240000 },
      },
    ]);
    expect(page.days.map((day) => day.seconds)).toEqual([0, 0, 0, 0, 80, 40, 0]);
    const other = await listen(peer);
    expect(other.listening).toEqual([]);
    expect(other.recent).toMatchObject([{ bookId, progress: null }]);
    expect(other.days.every((day) => day.seconds === 0)).toBe(true);
    const hidden = await listen(await createUserAndLogin(ctx));
    expect(hidden.recent).toEqual([]);
    await ctx.db.update(bookFiles).set({ durationSeconds: null }).where(eq(bookFiles.id, bookFileId));
    expect((await listen(owner)).listening[0]).toMatchObject({ durationMs: null, progress: { positionMs: null, chapter: null } });
    await ctx.db.insert(userBookStatus).values({ userId, bookId, status: 'want_to_read', source: 'manual' });
    const saved = await listen(owner);
    expect(saved.listening).toEqual([]);
    expect(saved.saved).toMatchObject([{ bookId }]);
  });

  it('keeps the companion available after an automatic finish or rewind but respects manual status', async () => {
    const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const epub = await createEpubFixture(library.folderPath, 'North/North.epub', { title: 'North' });
    const audio = await writeFixtureFile(library.folderPath, 'North/North.m4b', Buffer.alloc(512));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, epub);
    const track = await locateBookByAbsolutePath(ctx, audio);
    const reader = await createUserAndLogin(ctx);
    const userId = reader.userId;
    await grantLibraryAccess(ctx, userId, library.libraryId, 'viewer');
    const status = and(eq(userBookStatus.bookId, bookId), eq(userBookStatus.userId, userId));
    const textRow = and(eq(readingProgress.bookFileId, bookFileId), eq(readingProgress.userId, userId));
    const audioRow = and(eq(audiobookProgress.bookId, bookId), eq(audiobookProgress.userId, userId));
    await ctx.db.insert(userBookStatus).values({ bookId, userId, status: 'read', source: 'auto' });
    await ctx.db.insert(readingProgress).values({ userId, bookFileId, percentage: 60 });
    await ctx.db.insert(audiobookProgress).values({ userId, bookId, currentFileId: track.bookFileId, percentage: 100, positionSeconds: 18 });
    expect(await home(reader)).toMatchObject([{ bookId, progress: 60, positions: [{ percentage: 60 }], audioPosition: { percentage: 100 } }]);
    await ctx.db.update(userBookStatus).set({ source: 'manual' }).where(status);
    expect(await home(reader)).toEqual([]);
    await ctx.db.update(userBookStatus).set({ source: 'auto' }).where(status);
    await ctx.db.update(readingProgress).set({ percentage: 100 }).where(textRow);
    expect(await home(reader)).toEqual([]);
    await ctx.db.update(audiobookProgress).set({ percentage: 40, positionSeconds: 7.2 }).where(audioRow);
    expect(await home(reader)).toMatchObject([{ progress: 40, positions: [{ percentage: 100 }], audioPosition: { percentage: 40 } }]);
    await ctx.db.update(userBookStatus).set({ status: 'unread' }).where(status);
    await ctx.db.update(readingProgress).set({ percentage: 0 }).where(textRow);
    expect(await home(reader)).toMatchObject([{ progress: 40, positions: [{ percentage: 0 }], audioPosition: { percentage: 40 } }]);
    await ctx.db.update(userBookStatus).set({ source: 'manual' }).where(status);
    expect(await home(reader)).toEqual([]);
  });

  it('only reports a playback reset covering all current tracks for the requesting listener', async () => {
    const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const epub = await createEpubFixture(library.folderPath, 'South/South.epub', { title: 'South' });
    const first = await writeFixtureFile(library.folderPath, 'South/Track 1.m4b', Buffer.alloc(512));
    const second = await writeFixtureFile(library.folderPath, 'South/Track 2.m4b', Buffer.alloc(513));
    const moved = await writeFixtureFile(library.folderPath, 'West/Track 3.m4b', Buffer.alloc(514));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const track = await locateBookByAbsolutePath(ctx, first);
    const other = await locateBookByAbsolutePath(ctx, second);
    const text = await locateBookByAbsolutePath(ctx, epub);
    expect(other.bookId).toBe(track.bookId);
    expect(text.bookId).toBe(track.bookId);
    const reader = await createUserAndLogin(ctx);
    const peer = await createUserAndLogin(ctx);
    for (const listener of [reader, peer]) await grantLibraryAccess(ctx, listener.userId, library.libraryId, 'viewer');
    const url = '/api/v1/audiobooks/' + track.bookId + '/playback-state';
    const readReset = async (listener: TestUserSession) => {
      const res = await ctx.app.inject({ method: 'GET', url, headers: authHeader(listener.accessToken) });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
      expect(res.headers['cache-control']).toBe('private, no-store');
      return res.headers['x-enve-playback-reset-at'];
    };

    await ctx.db.insert(userBookStatus).values({
      bookId: text.bookId,
      userId: reader.userId,
      status: 'reading',
      updatedAt: new Date('2025-12-29'),
    });
    expect(await home(reader)).toHaveLength(1);
    const textReset = { bookId: text.bookId, fileIds: [text.bookFileId], kind: 'text', resetAt: '2026-01-01T00:00:00.123Z' };
    await ctx.db.insert(koreaderProgressResets).values({ userId: reader.userId, bookFileId: text.bookFileId, resetAt: new Date(textReset.resetAt) });
    await ctx.db.insert(koreaderProgressResets).values({ userId: reader.userId, bookFileId: track.bookFileId, resetAt: new Date('2026-01-01') });
    expect(await readReset(reader)).toBeUndefined();
    expect(await currentlyReading(reader)).toEqual({ books: [], resets: [textReset] });
    await ctx.db.insert(koreaderProgressResets).values({ userId: reader.userId, bookFileId: other.bookFileId, resetAt: new Date('2026-01-02') });
    expect(await readReset(reader)).toBeUndefined();
    expect((await currentlyReading(reader))?.resets).toEqual([textReset]);
    const reset = await ctx.app.inject({ method: 'DELETE', url, headers: authHeader(reader.accessToken) });
    expect(reset.statusCode).toBe(204);
    const resetAt = await readReset(reader);
    expect(resetAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const fileIds = [track.bookFileId, other.bookFileId].sort((a, b) => a - b);
    const resets = [{ bookId: track.bookId, fileIds, kind: 'audio', resetAt }, textReset];
    expect((await currentlyReading(reader))?.resets).toEqual(resets);
    expect(await positions(reader, [track.bookId])).toMatchObject([{ audioPosition: null, resets }]);
    expect(await readReset(peer)).toBeUndefined();
    expect((await currentlyReading(peer))?.resets).toEqual([]);

    const movedTrack = await locateBookByAbsolutePath(ctx, moved);
    expect(movedTrack.bookId).not.toBe(track.bookId);
    await ctx.db.insert(audiobookProgress).values({ userId: reader.userId, bookId: track.bookId, currentFileId: movedTrack.bookFileId });
    expect(await readReset(reader)).toBeUndefined();
    expect((await currentlyReading(reader))?.resets).toEqual([textReset]);
    await ctx.db.insert(readingProgress).values({ userId: reader.userId, bookFileId: text.bookFileId, percentage: 0 });
    expect((await currentlyReading(reader))?.resets).toEqual([]);
  });

  it('limits resets after excluding inaccessible books, missing books and resumed editions', async () => {
    const visible = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const hidden = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, visible.libraryId, 'viewer');
    const [book, missing, privateBook] = await ctx.db
      .insert(books)
      .values([
        { libraryId: visible.libraryId, libraryFolderId: visible.libraryFolderId, folderPath: visible.folderPath + '/editions' },
        { libraryId: visible.libraryId, libraryFolderId: visible.libraryFolderId, folderPath: visible.folderPath + '/missing', status: 'missing' },
        { libraryId: hidden.libraryId, libraryFolderId: hidden.libraryFolderId, folderPath: hidden.folderPath + '/private' },
      ])
      .returning();
    await ctx.db.insert(bookMetadata).values([book!, missing!, privateBook!].map(({ id }) => ({ bookId: id, title: 'Archive' })));
    const editions = [...Array.from({ length: 102 }, () => book!), missing!, privateBook!];
    const files = await ctx.db
      .insert(bookFiles)
      .values(
        editions.map(({ id, libraryFolderId, folderPath }, index) => ({
          bookId: id,
          libraryFolderId,
          absolutePath: folderPath + '/' + index + '.epub',
          ino: BigInt(index + 1),
          format: 'epub',
        })),
      )
      .returning({ id: bookFiles.id });
    const resets = files.map(({ id }, index) => ({ bookFileId: id, userId: reader.userId, resetAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) }));
    await ctx.db.insert(koreaderProgressResets).values(resets);
    await ctx.db.insert(readingProgress).values({ userId: reader.userId, bookFileId: files[101]!.id, percentage: 12 });

    const expected = resets
      .slice(1, 101)
      .reverse()
      .map(({ bookFileId, resetAt }) => ({ bookId: book!.id, fileIds: [bookFileId], kind: 'text', resetAt: resetAt.toISOString() }));
    expect(await currentlyReading(reader)).toEqual({ books: [], resets: expected });
    const batch = await positions(reader, [missing!.id, book!.id, privateBook!.id]);
    expect(batch[0]).toEqual({ bookId: missing!.id, status: 'unavailable' });
    expect(batch[2]).toEqual({ bookId: privateBook!.id, status: 'unavailable' });
    expect(batch[1]).toMatchObject({
      bookId: book!.id,
      status: 'available',
      positions: [{ fileId: files[101]!.id, percentage: 12 }],
      resets: [...expected, { bookId: book!.id, fileIds: [files[0]!.id], kind: 'text', resetAt: resets[0]!.resetAt.toISOString() }],
    });
  });

  it('orders edits by device time across devices, including rewinds and equal percentages', async () => {
    const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const path = await createEpubFixture(library.folderPath, 'North/North.epub', { title: 'North' });
    const audio = await writeFixtureFile(library.folderPath, 'North/North.m4b', Buffer.alloc(1024));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId, bookFileId: fileId } = await locateBookByAbsolutePath(ctx, path);
    const track = await locateBookByAbsolutePath(ctx, audio);
    await ctx.db.update(bookFiles).set({ durationSeconds: 100 }).where(eq(bookFiles.id, track.bookFileId));
    const reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
    const headers = authHeader(reader.accessToken);
    const time = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 10, minutes)).toISOString();
    const put = async (minute: number, percentage: number, offset: number) => {
      const payload = { writes: [{ fileId, percentage, kind: 'text', editedAt: time(minute), text: { cfi: 'epubcfi(/6/4!/4/2:' + offset + ')' } }] };
      const response = await ctx.app.inject({ method: 'PUT', url: '/api/v1/reading-progress', headers, payload });
      expect(response.statusCode).toBe(200);
      return response.json().results[0];
    };
    expect(await put(2, 18, 3)).toMatchObject({ status: 'saved' });
    expect(await put(1, 8, 0)).toMatchObject({ status: 'superseded', progress: { percentage: 18 } });
    expect(await put(3, 18, 7)).toMatchObject({ status: 'saved', progress: { text: { cfi: 'epubcfi(/6/4!/4/2:7)' } } });
    await Promise.all([put(4, 24, 8), put(5, 12, 2)]);
    const page = await ctx.app.inject({ method: 'GET', url: '/api/v1/reading-progress?fileId=' + fileId, headers });
    expect(page.json().items[0]).toMatchObject({ fileId, percentage: 12, text: { cfi: 'epubcfi(/6/4!/4/2:2)', updatedAt: time(5) } });
    const base = '/api/v1/audiobooks/' + bookId;
    const url = base + '/playback-state';
    const empty = await ctx.app.inject({ method: 'GET', url, headers });
    expect(empty.statusCode).toBe(204);
    expect(empty.headers['x-enve-playback-reset-at']).toBeUndefined();
    const manifest = (await ctx.app.inject({ method: 'GET', url: base + '/manifest', headers })).json();
    const play = (minute: number, positionMs: number, baseRevision: number, operationId = randomUUID(), capturedAt = time(minute)) =>
      ctx.app.inject({
        method: 'PUT',
        url,
        headers,
        payload: {
          assetId: manifest.assets[0].assetId,
          positionMs,
          baseRevision,
          capturedAt,
          operationId,
          manifestRevision: manifest.revision,
        },
      });
    const operationId = randomUUID();
    expect((await play(8, 35000, 0, operationId)).json()).toMatchObject({ revision: 1 });
    expect((await play(8, 35000, 0, operationId)).json()).toMatchObject({ revision: 1 });
    expect((await play(6, 5000, 1)).statusCode).toBe(409);
    expect((await play(9, 5000, 0)).statusCode).toBe(409);
    expect((await play(9, 5000, 1)).json()).toMatchObject({ revision: 2, positionMs: 5000 });
    const resume = (await home(reader))?.find((item) => item.bookId === bookId);
    expect(resume?.audioPosition).toMatchObject({ updatedAt: time(9), globalPositionMs: 5000 });
    expect(resume?.positions[0]).toMatchObject({ fileId, percentage: 12, cfi: 'epubcfi(/6/4!/4/2:2)' });

    expect((await ctx.app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204);
    const cleared = await ctx.app.inject({ method: 'GET', url, headers });
    expect(cleared.statusCode).toBe(204);
    expect(cleared.body).toBe('');
    for (const revision of [0, 2]) {
      const stale = await play(8, 35000, revision, operationId);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ errorCode: 'PLAYBACK_RESET', errorMeta: { resetAt: expect.any(String) } });
      expect(cleared.headers['x-enve-playback-reset-at']).toBe(stale.json().errorMeta.resetAt);
      expect(Date.parse(stale.json().errorMeta.resetAt)).toBeGreaterThan(Date.parse(time(9)));
    }
    const repo = ctx.app.get(BookRepository);
    expect(await repo.upsertAudioProgress(reader.userId, bookId, track.bookFileId, 32, 32, new Date(time(8)))).toBeFalsy();
    expect((await ctx.app.inject({ method: 'GET', url, headers })).statusCode).toBe(204);
    const afterReset = await ctx.app.inject({ method: 'GET', url: '/api/v1/reading-progress?fileId=' + fileId, headers });
    expect(afterReset.json().items[0]).toMatchObject({ fileId, percentage: 12, text: { cfi: 'epubcfi(/6/4!/4/2:2)' } });
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const fresh = await play(10, 3100, 0, randomUUID(), future);
    expect(fresh.json()).toMatchObject({ revision: 1, positionMs: 3100 });
    const resumed = await ctx.app.inject({ method: 'GET', url, headers });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.headers['x-enve-playback-reset-at']).toBeUndefined();
    expect((await currentlyReading(reader))?.resets).toEqual([]);
    expect(Date.parse(fresh.json().capturedAt)).toBeLessThanOrEqual(Date.now());
    const obsolete = await play(8, 35000, 0, operationId);
    expect(obsolete.statusCode).toBe(409);
    expect(obsolete.json()).not.toHaveProperty('errorCode');
    const correctClock = await play(11, 1500, 1, randomUUID(), new Date().toISOString());
    expect(correctClock.json()).toMatchObject({ revision: 2, positionMs: 1500 });

    for (const field of ['textUpdatedAt', 'narrationUpdatedAt']) {
      await ctx.db
        .update(readingProgress)
        .set({ textUpdatedAt: null, narrationUpdatedAt: null, [field]: new Date(time(9)) })
        .where(eq(readingProgress.bookFileId, fileId));
      expect(
        await repo.upsertSyncedEpubProgressIfNewer({
          userId: reader.userId,
          fileId,
          cfi: 'epubcfi(/6/4!/4/2:8)',
          percentage: 30,
          positionSeconds: 30,
          mediaOverlayFragment: null,
          mediaOverlaySectionIndex: null,
          koreaderProgress: null,
          sourceUpdatedAt: new Date(time(8)),
        }),
      ).toBe(false);
    }
  });
});
