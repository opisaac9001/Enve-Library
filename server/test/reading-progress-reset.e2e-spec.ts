import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { ReadingProgressListResponse, ReadingProgressWrite, ReadingProgressWriteResponse } from '@bookorbit/types';
import { bookFiles, bookMetadata, books, koreaderProgressResets, readingProgress } from '../src/db/schema';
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

describe('Queued reading positions after reset (e2e)', { timeout: 60_000 }, () => {
  let ctx: ReaderStateIsolationE2EContext;
  let library: CreatedLibrary;
  let reader: TestUserSession;
  let bookId: number;
  let pdfId: number;
  let epubId: number;
  let ino = 0n;
  const oldEdit = new Date(Date.now() - 60_000).toISOString();

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
  }, 60_000);

  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
  });

  beforeEach(async () => {
    const folder = randomUUID();
    const { libraryId, libraryFolderId, folderPath } = library;
    const [book] = await ctx.db
      .insert(books)
      .values({ libraryId, libraryFolderId, folderPath: `${folderPath}/${folder}`, status: 'present' })
      .returning({ id: books.id });
    bookId = book!.id;
    await ctx.db.insert(bookMetadata).values({ bookId, title: 'Reading progress reset' });
    const files = await ctx.db
      .insert(bookFiles)
      .values(
        ['pdf', 'epub'].map((format) => ({
          bookId,
          libraryFolderId,
          absolutePath: `${folderPath}/${folder}/book.${format}`,
          relPath: `${folder}/book.${format}`,
          format,
          role: 'content' as const,
          ino: ++ino,
        })),
      )
      .returning({ id: bookFiles.id, format: bookFiles.format });
    pdfId = files.find((file) => file.format === 'pdf')!.id;
    epubId = files.find((file) => file.format === 'epub')!.id;
    await ctx.db.update(books).set({ primaryFileId: pdfId }).where(eq(books.id, bookId));
  });

  async function put(writes: ReadingProgressWrite[], token = reader.accessToken) {
    const response = await ctx.app.inject({ method: 'PUT', url: '/api/v1/reading-progress', headers: authHeader(token), payload: { writes } });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<ReadingProgressWriteResponse>().results;
  }

  async function resets(fileId: number) {
    return ctx.db
      .select({ resetAt: koreaderProgressResets.resetAt })
      .from(koreaderProgressResets)
      .where(and(eq(koreaderProgressResets.userId, reader.userId), eq(koreaderProgressResets.bookFileId, fileId)));
  }

  async function get(query: string, token = reader.accessToken) {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/reading-progress?${query}`, headers: authHeader(token) });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    return response.json<ReadingProgressListResponse>().items;
  }

  it('reports a cleared EPUB only to its reader until a new position is saved', async () => {
    const query = `fileId=${epubId}`;
    expect((await get(query))[0]?.resetAt).toBeUndefined();
    const queued: ReadingProgressWrite = { fileId: epubId, kind: 'text', percentage: 47, text: { cfi: 'epubcfi(/6/2!/4/2:1)' }, editedAt: oldEdit };
    expect((await put([queued]))[0]?.status).toBe('saved');
    const clear = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/reading-progress/${epubId}`, headers: authHeader(reader.accessToken) });
    expect(clear.statusCode, clear.body).toBe(204);
    const [marker] = await resets(epubId);
    const cleared = { fileId: epubId, resetAt: marker!.resetAt.toISOString(), percentage: 0, updatedAt: null, text: { cfi: null } };
    expect((await get(query))[0]).toMatchObject(cleared);
    const items = await get(`bookId=${bookId}`);
    expect(items.find((item) => item.fileId === epubId)).toMatchObject(cleared);
    expect(items.find((item) => item.fileId === pdfId)?.resetAt).toBeUndefined();
    expect((await get(query, ctx.adminToken))[0]?.resetAt).toBeUndefined();
    expect((await put([queued]))[0]).toMatchObject({ status: 'superseded', progress: cleared });
    expect((await put([{ ...queued, editedAt: new Date().toISOString() }]))[0]?.status).toBe('saved');
    expect((await get(query))[0]?.resetAt).toBeUndefined();
  });

  it('rejects a pre-reset page in a batch without blocking its sibling, another reader, or a later edit', async () => {
    const queued: ReadingProgressWrite = { fileId: pdfId, kind: 'text', percentage: 47, text: { page: 47 }, editedAt: oldEdit };
    expect((await put([queued]))[0]?.status).toBe('saved');
    const clear = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/reading-progress/${pdfId}`, headers: authHeader(reader.accessToken) });
    expect(clear.statusCode, clear.body).toBe(204);
    const [marker] = await resets(pdfId);
    expect(marker).toBeDefined();

    const results = await put([queued, { fileId: epubId, kind: 'text', percentage: 25, text: { cfi: 'epubcfi(/6/2!/4/2:1)' }, editedAt: oldEdit }]);
    expect(results[0]).toMatchObject({ fileId: pdfId, status: 'superseded', progress: { percentage: 0, updatedAt: null, text: { page: null } } });
    expect(results[1]).toMatchObject({ fileId: epubId, status: 'saved', progress: { percentage: 25 } });
    expect((await put([queued], ctx.adminToken))[0]?.status).toBe('saved');
    expect((await put([{ ...queued, editedAt: marker!.resetAt.toISOString() }]))[0]?.status).toBe('superseded');
    expect(await resets(pdfId)).toEqual([marker]);
    const rows = await ctx.db
      .select()
      .from(readingProgress)
      .where(and(eq(readingProgress.userId, reader.userId), eq(readingProgress.bookFileId, pdfId)));
    expect(rows).toHaveLength(0);

    const [fresh] = await put([{ ...queued, percentage: 3, text: { page: 3 }, editedAt: new Date().toISOString() }]);
    expect(fresh).toMatchObject({ status: 'saved', progress: { percentage: 3, text: { page: 3 } } });
    expect(await resets(pdfId)).toHaveLength(0);
    expect((await put([queued]))[0]).toMatchObject({ status: 'superseded', progress: { text: { page: 3 } } });
  });

  it.each(['reading-attempts/start-reread', 'reset-reading-state'])('protects every file after %s and still accepts legacy saves', async (route) => {
    const clear = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/${route}`,
      headers: authHeader(reader.accessToken),
      payload: {},
    });
    expect(clear.statusCode, clear.body).toBe(201);
    const results = await put([pdfId, epubId].map((fileId) => ({ fileId, kind: 'text', percentage: 64, editedAt: oldEdit })));
    expect(results.map((item) => item.status)).toEqual(['superseded', 'superseded']);
    const legacy = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/files/${pdfId}/progress`,
      headers: authHeader(reader.accessToken),
      payload: { percentage: 8, pageNumber: 8 },
    });
    expect(legacy.statusCode, legacy.body).toBe(201);
    expect(await resets(pdfId)).toHaveLength(0);
    expect(await resets(epubId)).toHaveLength(1);
  });
});
