import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { books, bookFiles } from '../src/db/schema/books';
import { bookSeries, bookSeriesMemberships } from '../src/db/schema/series';
import { ScannerService } from '../src/modules/scanner/scanner.service';
import { createFixtureTree, file, type FixtureTree } from './e2e/scanner/scanner-fixture-builder';
import {
  assertNoIntegrityViolations,
  closeScannerE2EContext,
  createScannerE2EContext,
  seedLibrary,
  triggerLibraryScan,
  waitForScanCompletion,
  type ScannerE2EContext,
} from './e2e/scanner/scanner-harness';

const BOOK_ONE = 'Ready Player One/Ready Player One.epub';
const BOOK_TWO = 'Ready Player Two/Ready Player Two.epub';

interface BookRow {
  id: number;
  libraryId: number;
  folderPath: string;
  status: string;
  primaryFileId: number | null;
  fileCount: number;
  primaryFileOwnedBy: number | null;
}

describe('issue 1094 - overlapping library paths', () => {
  let ctx: ScannerE2EContext;
  let tree: FixtureTree;
  let globalLibraryId: number;
  let userLibraryId: number;

  const scan = async (libraryId: number) => {
    const jobId = await triggerLibraryScan(ctx, libraryId);
    await waitForScanCompletion(ctx.db, jobId);
  };

  const loadBooks = async (): Promise<BookRow[]> => {
    const rows = await ctx.db
      .select({
        id: books.id,
        libraryId: books.libraryId,
        folderPath: books.folderPath,
        status: books.status,
        primaryFileId: books.primaryFileId,
      })
      .from(books)
      .where(inArray(books.libraryId, [globalLibraryId, userLibraryId]))
      .orderBy(books.libraryId, books.folderPath);

    const fileRows = await ctx.db.select({ id: bookFiles.id, bookId: bookFiles.bookId }).from(bookFiles);
    const ownerOfFile = new Map(fileRows.map((f) => [f.id, f.bookId]));
    const ownFileCount = new Map<number, number>();
    for (const f of fileRows) ownFileCount.set(f.bookId, (ownFileCount.get(f.bookId) ?? 0) + 1);

    return rows.map((row) => ({
      ...row,
      fileCount: ownFileCount.get(row.id) ?? 0,
      primaryFileOwnedBy: row.primaryFileId == null ? null : (ownerOfFile.get(row.primaryFileId) ?? null),
    }));
  };

  beforeAll(async () => {
    ctx = await createScannerE2EContext();
    tree = await createFixtureTree([file(BOOK_ONE), file(BOOK_TWO)], 'issue-1094-');

    ({ libraryId: globalLibraryId } = await seedLibrary(ctx.db, { rootPath: tree.rootPath, mode: 'book_per_folder', name: 'Global' }));
    ({ libraryId: userLibraryId } = await seedLibrary(ctx.db, { rootPath: tree.rootPath, mode: 'book_per_folder', name: 'User1' }));
    await scan(globalLibraryId);
    await scan(userLibraryId);
  }, 120_000);

  afterAll(async () => {
    await tree?.cleanup();
    if (ctx) await closeScannerE2EContext(ctx);
  });

  it('keeps one readable record for each file under the first root', async () => {
    const rows = await loadBooks();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ libraryId: globalLibraryId, fileCount: 1, status: 'present', primaryFileOwnedBy: row.id });
    }
    await assertNoIntegrityViolations(ctx.db);
  });

  it('leaves file ownership and book IDs unchanged through forced rescans of both roots', async () => {
    const scanner = ctx.app.get(ScannerService);
    const before = await loadBooks();
    for (const library of [userLibraryId, globalLibraryId, userLibraryId]) {
      const { jobId } = await scanner.startScan(library, 'manual', true);
      await waitForScanCompletion(ctx.db, jobId);
      expect(await loadBooks()).toEqual(before);
      await assertNoIntegrityViolations(ctx.db);
    }
  }, 120_000);

  it('counts each readable book once in the series view', async () => {
    const rows = await loadBooks();

    const [series] = await ctx.db
      .insert(bookSeries)
      .values({ name: 'Ready Player', normalizedName: 'ready player', expectedBookCount: 2 })
      .returning();

    await ctx.db.insert(bookSeriesMemberships).values(
      rows.map((row) => ({
        bookId: row.id,
        seriesId: series.id,
        seriesIndex: row.folderPath.includes('Two') ? '2' : '1',
      })),
    );

    const listResponse = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/series',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
    });
    expect(listResponse.statusCode).toBe(200);
    const entry = listResponse.json().items.find((item: { id: number }) => item.id === series.id);
    expect(entry).toMatchObject({ bookCount: 2, expectedBookCount: 2 });

    const booksResponse = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/series/${series.id}/books`,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
    });
    expect(booksResponse.statusCode).toBe(200);
    const seriesBooks = booksResponse.json();
    expect(seriesBooks.items).toHaveLength(2);
    expect(seriesBooks.seriesInfo.bookCount).toBe(2);
    expect(seriesBooks.items.map((book: { files: unknown[] }) => book.files.length)).toEqual([1, 1]);
  });

  it('keeps the library query free of duplicates and orphaned records', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/query',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { page: 0, size: 50 },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.total).toBe(2);
    expect(body.items.map((book: { files: unknown[] }) => book.files.length)).toEqual([1, 1]);
  });
});
