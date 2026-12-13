import { randomUUID } from 'node:crypto';
import { ENVE_POSITION_BATCH_LIMIT, type ENVE_PLAYER_API } from '@bookorbit/types';

import { bookMetadata, books, bookTags, tags, userContentFilterTags } from '../src/db/schema';
import { BookConsolidationService } from '../src/modules/book-consolidation/book-consolidation.service';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  type ReaderStateIsolationE2EContext,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

describe('Enve player API', { timeout: 90000 }, () => {
  let ctx: ReaderStateIsolationE2EContext;
  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
  });
  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
  });

  it('publishes relative paths with matching HTTP handlers for every advertised operation', async () => {
    const probe = await ctx.app.inject({ method: 'GET', url: '/api/v1/enve' });
    expect(probe.json().features).toEqual(
      expect.arrayContaining(['player-api-v1', 'position-batch-v1', 'player-statistics-v1', 'bookmark-notes-v1', 'tag-search-v1']),
    );
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/enve/endpoints' });
    expect(response.statusCode).toBe(200);
    const { apiVersion, basePath, limits, routes } = response.json<typeof ENVE_PLAYER_API>();
    expect(apiVersion).toBe(1);
    expect(basePath).toBe('api/v1/');
    expect(limits).toEqual({ discoveryTags: 10, positionBatch: ENVE_POSITION_BATCH_LIMIT, readingProgressWrites: 25, catalogOffset: 1_000_000 });
    const router = ctx.app.getHttpAdapter().getInstance();
    const missing: string[] = [];
    for (const method of Object.keys(routes) as (keyof typeof routes)[]) {
      const paths: readonly string[] = routes[method];
      expect([...new Set(paths)].sort()).toEqual(paths);
      for (const path of paths) {
        expect(path).toMatch(/^[a-z][a-zA-Z0-9/{}-]*$/);
        const url = '/' + basePath + path.replace(/\{(\w+)\}/g, ':$1');
        if (!router.hasRoute({ method, url })) missing.push(method + ' ' + path);
      }
    }
    expect(missing).toEqual([]);
    expect(routes.GET).toEqual(
      expect.arrayContaining([
        ...[
          'daily-reading',
          'reading-heatmap',
          'reading-source-distribution',
          'peak-hours',
          'favorite-days',
          'completion-timeline',
          'progress-funnel',
          'completion-latency',
          'genre-reading-time',
        ].map((name) => 'user-statistics/' + name),
        'audiobooks/{bookId}/assets/{assetId}/content',
        'clubs/{id}/reads/{pickId}/posts',
        'enve/discover/tags',
        'books/files/{fileId}/download',
      ]),
    );
    expect(routes.POST).toEqual(
      expect.arrayContaining(['auth/login', 'auth/refresh', 'enve/positions', 'books/{bookId}/bookmarks', 'clubs/{id}/discuss']),
    );
    expect(routes.PUT).toEqual(expect.arrayContaining(['audiobooks/{bookId}/playback-state', 'reading-progress', 'enve/queue/{bookId}/order']));
    expect(routes.PATCH).toContain('books/{bookId}/personal-rating');
    expect(routes.DELETE).toEqual(expect.arrayContaining(['audiobooks/{bookId}/playback-state', 'reading-progress/{fileId}']));
  });

  const url = '/api/v1/enve/positions';
  it('requires a session and a bounded list of distinct integer IDs', async () => {
    const anonymous = await ctx.app.inject({ method: 'POST', url, payload: { bookIds: [1] } });
    expect(anonymous.statusCode).toBe(401);
    const reader = await createUserAndLogin(ctx);
    const headers = authHeader(reader.accessToken);
    const ids = Array.from({ length: ENVE_POSITION_BATCH_LIMIT }, (_, i) => i + 1);
    for (const payload of [
      {},
      { bookIds: [1], userId: reader.userId },
      ...[[], null, '1', ['1'], [1.5], [0], [-1], [1, 1], [2147483648], [...ids, 999]].map((bookIds) => ({ bookIds })),
    ]) {
      expect((await ctx.app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(400);
    }
    const response = await ctx.app.inject({ method: 'POST', url, headers, payload: { bookIds: ids } });
    expect(response.statusCode).toBe(200);
    expect(response.json().books).toEqual(ids.map((bookId) => ({ bookId, status: 'unavailable' })));
  });

  it('returns ordered results for merged IDs without exposing a hidden target', async () => {
    const library = await createLibraryWithFolder(ctx);
    const reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
    const [target, source] = await ctx.db
      .insert(books)
      .values([library, { ...library, folderPath: library.folderPath + '/other' }])
      .returning();
    await ctx.db.insert(bookMetadata).values([target, source].map(({ id }) => ({ bookId: id, title: 'Voyage' })));
    const service = ctx.app.get(BookConsolidationService);
    await ctx.db.transaction((tx) =>
      service.consolidate(tx, { targetBookId: target.id, sourceBookId: source.id, destination: null, mergedByUserId: null }),
    );
    const bookIds = [source.id, 2147483647, target.id];
    const request = async () =>
      (await ctx.app.inject({ method: 'POST', url, headers: authHeader(reader.accessToken), payload: { bookIds } })).json().books;
    const available = { canonicalBookId: target.id, status: 'available', positions: [], resets: [], audioFile: null, audioPosition: null };
    expect(await request()).toEqual([
      { ...available, bookId: source.id },
      { bookId: 2147483647, status: 'unavailable' },
      { ...available, bookId: target.id },
    ]);
    const [tag] = await ctx.db.insert(tags).values({ name: randomUUID() }).returning();
    await ctx.db.insert(userContentFilterTags).values({ userId: reader.userId, tagId: tag.id, filterType: 'exclude' });
    await ctx.db.insert(bookTags).values({ bookId: target.id, tagId: tag.id });
    expect(await request()).toEqual(bookIds.map((bookId) => ({ bookId, status: 'unavailable' })));
  });
});
