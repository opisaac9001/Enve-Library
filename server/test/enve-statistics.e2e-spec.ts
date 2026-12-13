import { randomUUID } from 'node:crypto';
import type { UserDailyReadingStat, UserFavoriteDayStat, UserPeakHourStat } from '@bookorbit/types';

import { addDateKeyDays } from '../src/common/utils/reading-daily-stats.utils';
import * as schema from '../src/db/schema';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  type CreatedLibrary,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

describe('Enve player statistics', { timeout: 60_000 }, () => {
  let ctx: ReaderStateIsolationE2EContext;
  let owner: TestUserSession;
  let peer: TestUserSession;
  let accessible: CreatedLibrary;
  let inaccessible: CreatedLibrary;
  const genre = randomUUID();
  const yesterday = addDateKeyDays(new Date().toISOString().slice(0, 10), -1);
  const midnight = Date.parse(yesterday);

  async function book(library: CreatedLibrary, name: string) {
    const { libraryId, libraryFolderId, folderPath } = library;
    const [item] = await ctx.db
      .insert(schema.books)
      .values({ libraryId, libraryFolderId, folderPath: `${folderPath}/${name}` })
      .returning();
    const [category] = await ctx.db.insert(schema.genres).values({ name }).returning();
    await ctx.db.insert(schema.bookGenres).values({ bookId: item.id, genreId: category.id });
    return { bookId: item.id, genreId: category.id };
  }

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    owner = await createUserAndLogin(ctx);
    peer = await createUserAndLogin(ctx);
    accessible = await createLibraryWithFolder(ctx);
    inaccessible = await createLibraryWithFolder(ctx);
    for (const reader of [owner, peer]) await grantLibraryAccess(ctx, reader.userId, accessible.libraryId, 'viewer');
    const { bookId } = await book(accessible, genre);
    const excluded = await book(accessible, randomUUID());
    const revoked = await book(inaccessible, randomUUID());
    const userId = owner.userId;
    await ctx.db.insert(schema.userContentFilterGenres).values({ userId, filterType: 'exclude', genreId: excluded.genreId });
    const session = {
      bookId,
      userId,
      source: 'android',
      sessionType: 'listen',
      fileFormatSnapshot: 'm4b',
      startedAt: new Date(midnight - 60_000),
      endedAt: new Date(midnight + 60_000),
      durationSeconds: 120,
      endProgress: 75,
      progressDelta: 8,
    } as const;
    const prior = midnight - 3 * 86_400_000;
    await ctx.db.insert(schema.readingSessions).values([
      { ...session, sessionId: randomUUID() },
      { ...session, sessionId: randomUUID(), source: 'ios', startedAt: new Date(prior), endedAt: new Date(prior + 120_000), endProgress: 25 },
      { ...session, sessionId: randomUUID(), source: 'ios', userId: peer.userId },
      { ...session, sessionId: randomUUID(), source: 'web', bookId: revoked.bookId },
      { ...session, sessionId: randomUUID(), source: 'web', bookId: excluded.bookId },
    ]);
    const completion = { userId, bookId, origin: 'manual', outcome: 'completed', endedOn: yesterday, startedOn: yesterday } as const;
    await ctx.db
      .insert(schema.readingAttempts)
      .values([
        completion,
        { ...completion, startedOn: addDateKeyDays(yesterday, -10) },
        { ...completion, startedOn: null },
        { ...completion, deletedAt: new Date() },
        { ...completion, userId: peer.userId },
        { ...completion, bookId: revoked.bookId },
        { ...completion, bookId: excluded.bookId },
      ]);
  });

  afterAll(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
  });

  async function get<T>(path: string, query = 'days=3', reader = owner) {
    const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/user-statistics/${path}?${query}`, headers: authHeader(reader.accessToken) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    return res.json<T>();
  }

  it('splits listening time and progress across midnight, with source totals isolated by reader and visible books', async () => {
    const [daily, heatmap, sources, hours, weekdays] = await Promise.all([
      get<UserDailyReadingStat[]>('daily-reading'),
      get<UserDailyReadingStat[]>('reading-heatmap'),
      get('reading-source-distribution'),
      get<UserPeakHourStat[]>('peak-hours'),
      get<UserFavoriteDayStat[]>('favorite-days'),
    ]);
    expect(daily).toMatchObject([
      { day: addDateKeyDays(yesterday, -1), readingSeconds: 60, progressDelta: 4, eventsCount: 1 },
      { day: yesterday, readingSeconds: 60, progressDelta: 4, eventsCount: 1 },
      { readingSeconds: 0, eventsCount: 0 },
    ]);
    expect(heatmap[1].bySource).toMatchObject({ android: 60, ios: 0 });
    expect(sources).toEqual({ totalSeconds: 120, slices: [{ bucket: 'android', readingSeconds: 120 }] });
    expect(hours).toHaveLength(24);
    expect(hours[23]).toMatchObject({ hour: 23, readingSeconds: 120, eventsCount: 1, bySource: { android: 120 }, byFormat: { M4B: 120 } });
    expect(weekdays).toHaveLength(7);
    expect(weekdays[new Date(midnight).getUTCDay()]).toMatchObject({ readingSeconds: 60, bySource: { android: 60 } });
    expect(await get('reading-source-distribution', 'days=3', peer)).toEqual({ totalSeconds: 120, slices: [{ bucket: 'ios', readingSeconds: 120 }] });
  });

  it('accepts repeated libraryIds and restricts genre time and progress comparisons to accessible books', async () => {
    const query = `days=3&libraryIds=${accessible.libraryId}&libraryIds=${inaccessible.libraryId}`;
    expect(await get('genre-reading-time', query)).toMatchObject([{ genre, readingSeconds: 120, bySource: { android: 120 } }]);
    expect(await get('progress-funnel', `${query}&comparePrevious=true`)).toEqual({
      days: 3,
      current: { started: 1, reached25: 1, reached50: 1, reached75: 1, completed: 0 },
      previous: { started: 1, reached25: 1, reached50: 0, reached75: 0, completed: 0 },
    });
    expect(await get('progress-funnel', 'days=3&comparePrevious=false')).toMatchObject({ previous: null });
    const denied = `days=3&libraryIds=${inaccessible.libraryId}`;
    expect(await get('reading-source-distribution', denied)).toEqual({ totalSeconds: 0, slices: [] });
    expect(await get('completion-timeline', denied)).toEqual([]);
    expect(await get('completion-latency', denied)).toMatchObject({ totalCompletions: 0, medianDays: null });
  });

  it('counts completed rereads and excludes unknown start dates only from duration statistics', async () => {
    expect(await get('completion-timeline')).toEqual([{ year: Number(yesterday.slice(0, 4)), month: Number(yesterday.slice(5, 7)), count: 3 }]);
    expect(await get('completion-latency')).toMatchObject({
      totalCompletions: 2,
      medianDays: 5,
      percentile75Days: 7.5,
      percentile90Days: 9,
      buckets: expect.arrayContaining([
        expect.objectContaining({ minDays: 0, maxDays: 7, count: 1 }),
        expect.objectContaining({ minDays: 8, maxDays: 30, count: 1 }),
      ]),
    });
    expect(await get('completion-timeline', 'days=1')).toEqual([]);
  });

  it('blocks anonymous activity reads and rejects malformed ranges, user overrides and unsupported parameters', async () => {
    const url = '/api/v1/user-statistics/progress-funnel';
    expect((await ctx.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    for (const query of ['days=0', 'days=3651', 'days=1.5', 'comparePrevious=no', 'libraryIds=0', 'libraryIds=1.5', 'userId=1']) {
      const res = await ctx.app.inject({ method: 'GET', url: `${url}?${query}`, headers: authHeader(owner.accessToken) });
      expect(res.statusCode, query).toBe(400);
    }
  });
});
