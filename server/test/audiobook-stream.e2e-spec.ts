import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Permission, type AudiobookManifest, type M4bExport } from '@bookorbit/types';

import { bundledFfmpegPaths, createM4bFixture } from './e2e/metadata-write/metadata-write-fixture-builder';
import { writeFixtureFile } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';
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
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

describe('Audiobook streaming (e2e)', { timeout: 60_000 }, () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  let ctx: ReaderStateIsolationE2EContext;
  let url: string;
  let exportUrl: string;
  let libraryId: number;
  let parts: string[];
  let headers: Record<string, string>;

  beforeAll(async () => {
    vi.stubEnv('FFMPEG_PATH', bundledFfmpegPaths().ffmpeg);
    ctx = await createReaderStateIsolationE2EContext();
    const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    const path = await writeFixtureFile(library.folderPath, 'Atlas/Atlas.m4b', bytes);
    libraryId = library.libraryId;
    parts = await Promise.all(['01', '02'].map((n) => createM4bFixture(library.folderPath, 'Sand/Part ' + n + '.m4b', { title: 'Sand' })));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const first = await locateBookByAbsolutePath(ctx, parts[0]!);
    const second = await locateBookByAbsolutePath(ctx, parts[1]!);
    expect(first.bookId).toBe(second.bookId);
    exportUrl = `/api/v1/audiobooks/${first.bookId}/export-m4b`;
    const { bookId } = await locateBookByAbsolutePath(ctx, path);
    const listener = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, listener.userId, library.libraryId, 'viewer');
    headers = authHeader(listener.accessToken);
    const manifest = await ctx.app.inject({ method: 'GET', url: `/api/v1/audiobooks/${bookId}/manifest`, headers });
    expect(manifest.statusCode).toBe(200);
    const { assetId } = manifest.json<AudiobookManifest>().assets[0]!;
    url = `/api/v1/audiobooks/${bookId}/assets/${assetId}/content`;
  });

  afterAll(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
    vi.unstubAllEnvs();
  });

  it.each([
    ['bytes=0-1', 0, 1],
    ['bytes=253-', 253, 255],
    ['bytes=250-1023', 250, 255],
    ['bytes=-7', 249, 255],
    ['bytes=-512', 0, 255],
  ] as const)('streams exactly the requested audio bytes for %s', async (range, start, end) => {
    const response = await ctx.app.inject({ method: 'GET', url, headers: { ...headers, range, 'accept-encoding': 'gzip' } });
    expect(response.statusCode).toBe(206);
    expect(response.headers['accept-ranges']).toBe('bytes');
    expect(response.headers['content-type']).toBe('audio/mp4');
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers['content-range']).toBe(`bytes ${start}-${end}/${bytes.length}`);
    expect(Number(response.headers['content-length'])).toBe(end - start + 1);
    expect(response.rawPayload).toEqual(bytes.subarray(start, end + 1));
  });

  it.each(['bytes=256-', 'bytes=-0'])('returns the full size without streaming bytes for %s', async (range) => {
    const response = await ctx.app.inject({ method: 'GET', url, headers: { ...headers, range } });
    expect(response.statusCode).toBe(416);
    expect(response.headers['content-range']).toBe(`bytes */${bytes.length}`);
    expect(response.rawPayload).toHaveLength(0);
  });

  it('serves the whole asset for a player that sends no range or requests unsupported multiple ranges', async () => {
    for (const requestHeaders of [headers, { ...headers, range: 'bytes=0-1,5-6' }]) {
      const response = await ctx.app.inject({ method: 'GET', url, headers: requestHeaders });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-range']).toBeUndefined();
      expect(response.rawPayload).toEqual(bytes);
    }
  });

  it('checks the session and library grant before revealing the asset length', async () => {
    const outsider = await createUserAndLogin(ctx);
    const range = 'bytes=256-';
    const anonymous = await ctx.app.inject({ method: 'GET', url, headers: { range } });
    const denied = await ctx.app.inject({ method: 'GET', url, headers: { ...authHeader(outsider.accessToken), range } });
    expect(anonymous.statusCode).toBe(401);
    expect(denied.statusCode).toBe(404);
    expect(denied.headers['content-range']).toBeUndefined();
  });

  it('requires both download permission and library access for M4B jobs', async () => {
    expect((await ctx.app.inject({ method: 'POST', url: exportUrl })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'POST', url: exportUrl, headers })).statusCode).toBe(403);
    const outsider = await createUserAndLogin(ctx, { permissions: [Permission.LibraryDownload] });
    expect((await ctx.app.inject({ method: 'POST', url: exportUrl, headers: authHeader(outsider.accessToken) })).statusCode).toBe(404);
    const demo = await createUserAndLogin(ctx, { permissions: [Permission.LibraryDownload, Permission.DemoRestricted] });
    await grantLibraryAccess(ctx, demo.userId, libraryId, 'viewer');
    expect((await ctx.app.inject({ method: 'POST', url: exportUrl, headers: authHeader(demo.accessToken) })).statusCode).toBe(403);
  });

  it('exports a private chaptered M4B once without changing either source', async () => {
    const originals = await Promise.all(parts.map((path) => readFile(path)));
    const owner = await createUserAndLogin(ctx, { permissions: [Permission.LibraryDownload] });
    await grantLibraryAccess(ctx, owner.userId, libraryId, 'viewer');
    const auth = authHeader(owner.accessToken);
    const started = await ctx.app.inject({ method: 'POST', url: exportUrl, headers: auth });
    expect(started.statusCode).toBe(202);
    const job = started.json<M4bExport>();
    const poll = exportUrl + '/' + job.id;
    expect(job.status).toBe('preparing');
    expect((await ctx.app.inject({ method: 'POST', url: exportUrl, headers: auth })).json<M4bExport>().id).toBe(job.id);
    for (const [method, target] of [
      ['GET', poll],
      ['DELETE', poll],
      ['GET', poll + '/download'],
    ] as const) {
      expect((await ctx.app.inject({ method, url: target, headers: authHeader(ctx.adminToken) })).statusCode).toBe(404);
    }
    await vi.waitFor(
      async () => {
        const state = await ctx.app.inject({ method: 'GET', url: poll, headers: auth });
        expect(state.json()).toMatchObject({ status: 'ready', progress: 100 });
      },
      { timeout: 15000 },
    );
    const download = await ctx.app.inject({ method: 'GET', url: poll + '/download', headers: auth });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toMatch(/^attachment;.*\.m4b/);
    expect(download.headers['content-type']).toBe('audio/mp4');
    expect(download.headers['cache-control']).toBe('private, no-store');
    expect(Number(download.headers['content-length'])).toBe(download.rawPayload.length);
    const saved = await writeFixtureFile(ctx.fixture.rootPath, 'result.m4b', download.rawPayload);
    const { stdout } = await promisify(execFile)(bundledFfmpegPaths().ffprobe, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_chapters',
      '-show_streams',
      saved,
    ]);
    const probe = JSON.parse(stdout);
    expect(probe.chapters.map((chapter) => chapter.tags.title)).toEqual(['Part 01', 'Part 02']);
    expect(Number(probe.format.duration)).toBeGreaterThan(1.9);
    expect(probe.streams[0].codec_name).toBe('aac');
    expect((await ctx.app.inject({ method: 'GET', url: poll, headers: auth })).statusCode).toBe(404);
    expect(await Promise.all(parts.map((path) => readFile(path)))).toEqual(originals);
  });
});
