import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { AudiobookManifest, AudiobookPlaybackState } from '@bookorbit/types';
import { eq, inArray } from 'drizzle-orm';

import { audiobookProgress, bookFiles, bookMetadata, books } from '../src/db/schema';
import { BookConsolidationService } from '../src/modules/book-consolidation/book-consolidation.service';
import { ScannerRepository } from '../src/modules/scanner/scanner.repository';
import { writeFixtureFile } from './e2e/authorization-matrix/authorization-matrix-fixture-builder';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

describe('Audiobook progress during duplicate repair', { timeout: 90_000 }, () => {
  const bytes = Buffer.from('Enve Library audio range fixture');
  let ctx: AuthorizationMatrixE2EContext;
  let library: CreatedLibrary;
  let listener: TestUserSession;
  let other: TestUserSession;
  let service: BookConsolidationService;

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    service = ctx.app.get(BookConsolidationService);
    library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    listener = await createUserAndLogin(ctx);
    other = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, listener.userId, library.libraryId);
    await grantLibraryAccess(ctx, other.userId, library.libraryId);
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  async function copies() {
    const { libraryId, libraryFolderId, folderPath } = library;
    const name = randomUUID();
    const fileHash = name.replaceAll('-', '');
    const [kept, duplicate] = await ctx.db
      .insert(books)
      .values([
        { libraryId, libraryFolderId, folderPath: `${folderPath}/old-${name}`, status: 'missing' },
        { libraryId, libraryFolderId, folderPath: `${folderPath}/new-${name}`, status: 'present' },
      ])
      .returning();
    await ctx.db.insert(bookMetadata).values([kept, duplicate].map(({ id }) => ({ bookId: id, title: 'Atlas', durationSeconds: 100 })));
    const absolutePath = await writeFixtureFile(duplicate.folderPath, 'Atlas.m4b', bytes);
    const track = { libraryFolderId, format: 'm4b', fileHash, sizeBytes: bytes.length, durationSeconds: 100, relPath: 'Atlas.m4b' };
    const [incoming, replaced] = await ctx.db
      .insert(bookFiles)
      .values([
        { ...track, bookId: kept.id, absolutePath: `${kept.folderPath}/Atlas.m4b`, ino: 1n },
        { ...track, bookId: duplicate.id, absolutePath, ino: 2n },
      ])
      .returning();
    const input = {
      targetBookId: kept.id,
      duplicateBookId: duplicate.id,
      incomingFiles: [{ fileId: incoming.id, absolutePath }],
      mergedByUserId: null,
    };
    const playback = {
      userId: listener.userId,
      bookId: duplicate.id,
      currentFileId: replaced.id,
      positionSeconds: 38,
      percentage: 38,
      revision: 4,
      operationId: randomUUID(),
      manifestRevision: 'a'.repeat(64),
      capturedAt: new Date('2025-01-01'),
    };
    await ctx.db.insert(audiobookProgress).values(playback);
    return { input, incoming, replaced, playback };
  }

  it.each(['source', 'duplicate'])('refuses a single-file repair when the %s also has an ebook', async (side) => {
    const { input, incoming, replaced, playback } = await copies();
    const { targetBookId, duplicateBookId } = input;
    const bookId = side === 'source' ? targetBookId : duplicateBookId;
    await ctx.db.insert(bookFiles).values({
      bookId,
      libraryFolderId: library.libraryFolderId,
      absolutePath: library.folderPath + '/' + randomUUID() + '.epub',
      format: 'epub',
      ino: 3n,
    });
    const result = await ctx.app.get(ScannerRepository).replaceDuplicateBookWithMovedBook({
      sourceBookId: targetBookId,
      sourceFileId: incoming.id,
      duplicateBookId,
      duplicateFileId: replaced.id,
      absorbDuplicate: (tx) => service.absorbDuplicate(tx, input),
    });
    expect(result).toBeNull();
    expect(
      await ctx.db
        .select()
        .from(bookFiles)
        .where(inArray(bookFiles.bookId, [targetBookId, duplicateBookId])),
    ).toHaveLength(3);
    expect(await ctx.db.select().from(audiobookProgress).where(eq(audiobookProgress.bookId, duplicateBookId))).toMatchObject([playback]);
  });

  it('keeps a new listener’s position on the surviving asset, serves its bytes, and rejects stale revisions', async () => {
    const { input, incoming, replaced, playback } = await copies();
    const { targetBookId, duplicateBookId } = input;
    const result = await ctx.app.get(ScannerRepository).replaceDuplicateBookWithMovedBook({
      sourceBookId: targetBookId,
      sourceFileId: incoming.id,
      duplicateBookId,
      duplicateFileId: replaced.id,
      absorbDuplicate: (tx) => service.absorbDuplicate(tx, input),
    });
    expect(result?.bookId).toBe(targetBookId);
    const headers = authHeader(listener.accessToken);
    const url = `/api/v1/audiobooks/${targetBookId}`;
    const manifest = await ctx.app.inject({ method: 'GET', url: `${url}/manifest`, headers });
    expect(manifest.statusCode).toBe(200);
    const { assets, revision } = manifest.json<AudiobookManifest>();
    const assetId = `aud_${incoming.publicId}`;
    expect(assets).toMatchObject([{ assetId, fileId: incoming.id }]);
    const stream = await ctx.app.inject({ method: 'GET', url: `${url}/assets/${assetId}/content`, headers: { ...headers, range: 'bytes=4-12' } });
    expect(stream.statusCode).toBe(206);
    expect(stream.rawPayload).toEqual(bytes.subarray(4, 13));
    const state = await ctx.app.inject({ method: 'GET', url: `${url}/playback-state`, headers });
    expect(state.statusCode).toBe(200);
    const current = state.json<AudiobookPlaybackState>();
    expect(current).toMatchObject({ assetId, positionMs: 38_000, percentage: 38, revision: 5, manifestRevision: revision });
    const payload = {
      assetId,
      positionMs: 42_000,
      operationId: playback.operationId,
      manifestRevision: revision,
      capturedAt: new Date().toISOString(),
    };
    const write = (baseRevision: number) =>
      ctx.app.inject({ method: 'PUT', url: `${url}/playback-state`, headers, payload: { ...payload, baseRevision } });
    expect((await write(playback.revision)).statusCode).toBe(409);
    const saved = await write(current.revision);
    expect(saved.statusCode).toBe(200);
    expect(saved.json<AudiobookPlaybackState>()).toMatchObject({ assetId, positionMs: 42_000, revision: 6 });
  });

  it('chooses the most recent capture per listener, even when the older position is further ahead', async () => {
    const { input, incoming, playback } = await copies();
    const kept = { ...playback, bookId: input.targetBookId, currentFileId: incoming.id, revision: 8, percentage: 80, positionSeconds: 80 };
    const newer = { ...kept, userId: other.userId, capturedAt: new Date('2025-02-01') };
    await ctx.db.insert(audiobookProgress).values([{ ...kept, capturedAt: new Date('2024-12-01') }, { ...playback, userId: other.userId }, newer]);
    await ctx.db.transaction((tx) => service.absorbDuplicate(tx, input));
    const positions = await ctx.db
      .select()
      .from(audiobookProgress)
      .where(inArray(audiobookProgress.bookId, [input.targetBookId, input.duplicateBookId]));
    expect(positions).toHaveLength(2);
    expect(positions.find((row) => row.userId === listener.userId)).toMatchObject({
      ...playback,
      bookId: input.targetBookId,
      currentFileId: incoming.id,
      revision: 9,
      operationId: null,
      manifestRevision: null,
    });
    expect(positions.find((row) => row.userId === other.userId)).toMatchObject(newer);
  });

  it.each(['different hash', 'missing hash', 'another path', 'multiple tracks'])('rolls back a repair with %s', async (scenario) => {
    const { input, incoming, replaced, playback } = await copies();
    if (scenario === 'multiple tracks') {
      await ctx.db.insert(bookFiles).values({
        bookId: replaced.bookId,
        libraryFolderId: library.libraryFolderId,
        absolutePath: `${replaced.absolutePath}.part2.m4b`,
        ino: 3n,
        format: 'm4b',
      });
    } else if (scenario === 'another path') {
      input.incomingFiles[0].absolutePath = incoming.absolutePath;
    } else {
      await ctx.db
        .update(bookFiles)
        .set({ fileHash: scenario === 'missing hash' ? null : 'b'.repeat(32) })
        .where(eq(bookFiles.id, incoming.id));
    }
    await expect(ctx.db.transaction((tx) => service.absorbDuplicate(tx, input))).rejects.toThrow(ConflictException);
    expect(await ctx.db.select().from(audiobookProgress).where(eq(audiobookProgress.bookId, input.duplicateBookId))).toMatchObject([playback]);
    expect(await ctx.db.select().from(bookFiles).where(eq(bookFiles.id, replaced.id))).toEqual([replaced]);
  });
});
