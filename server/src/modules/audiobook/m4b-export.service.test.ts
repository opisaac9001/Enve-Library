import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestUser } from '../../common/types/request-user';
import { storageConfig } from '../../config/config';
import { BookService } from '../book/book.service';
import { AudiobookService } from './audiobook.service';
import { M4bEncoder, type M4bSource } from './m4b-encoder';
import { M4bExportService } from './m4b-export.service';

describe('M4B jobs', () => {
  const owner = { id: 5 } as RequestUser;
  const source = {
    tracks: [{ absolutePath: '/library/a.mp3', format: 'mp3' }],
    manifest: { book: { title: 'Dawn/Sea' }, revision: 'current' },
  } as M4bSource;
  const getManifest = vi.fn();
  const verifyBookAccess = vi.fn();
  const encode = vi.fn<M4bEncoder['encode']>();
  let temp: string;
  let output: string;
  let exports: M4bExportService;

  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'enve-export-'));
    output = join(temp, 'm4b-exports');
    getManifest.mockResolvedValue(source.manifest);
    encode.mockImplementation(async (_source, dir) => writeFile(join(dir, 'book.m4b'), 'audio'));
    const module = await Test.createTestingModule({
      providers: [
        M4bExportService,
        { provide: storageConfig.KEY, useValue: { appDataPath: temp } },
        { provide: M4bEncoder, useValue: { encode } },
        { provide: AudiobookService, useValue: { getManifest, getExportSource: vi.fn().mockResolvedValue(source) } },
        { provide: BookService, useValue: { verifyBookAccess } },
      ],
    }).compile();
    exports = module.get(M4bExportService);
    await exports.onModuleInit();
  });

  afterEach(async () => {
    await exports.onModuleDestroy();
    await rm(temp, { recursive: true, force: true });
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('limits parallel work, coalesces retries and cancels the running encoder', async () => {
    encode.mockImplementationOnce(async (_source, dir, signal, progress) => {
      await writeFile(join(dir, 'audio.m4a'), 'draft');
      progress(45);
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      signal.throwIfAborted();
    });
    const job = await exports.start(7, owner);
    expect(job.filename).toBe('Dawn_Sea.m4b');
    await vi.waitFor(async () => expect((await exports.status(7, job.id, owner)).progress).toBe(45));
    expect((await exports.start(7, owner)).id).toBe(job.id);
    expect(encode).toHaveBeenCalledTimes(1);
    await expect(exports.start(8, owner)).rejects.toMatchObject({ status: 429 });
    await expect(exports.download(7, job.id, owner)).rejects.toThrow(ConflictException);
    await expect(exports.cancel(8, job.id, owner)).rejects.toThrow(NotFoundException);
    await expect(exports.cancel(7, job.id, { id: 6 } as RequestUser)).rejects.toThrow(NotFoundException);
    await exports.cancel(7, job.id, owner);
    await expect(exports.status(7, job.id, owner)).rejects.toThrow(NotFoundException);
    expect(await readdir(output)).toEqual([]);
  });

  it('checks current book access and revision before a download', async () => {
    const job = await exports.start(7, owner);
    await vi.waitFor(async () => expect((await exports.status(7, job.id, owner)).status).toBe('ready'));
    verifyBookAccess.mockRejectedValueOnce(new NotFoundException());
    await expect(exports.download(7, job.id, owner)).rejects.toThrow(NotFoundException);
    getManifest.mockResolvedValueOnce({ revision: 'new' });
    await expect(exports.download(7, job.id, owner)).rejects.toThrow(ConflictException);
    expect(await readdir(output)).toEqual([]);
  });

  it('discards partial output after encoding fails and allows a fresh retry', async () => {
    encode.mockImplementationOnce(async (_source, dir) => {
      await writeFile(join(dir, 'cover.jpg'), 'draft');
      throw new Error('private diagnostic');
    });
    const job = await exports.start(7, owner);
    await vi.waitFor(async () => expect(await exports.status(7, job.id, owner)).toEqual({ ...job, status: 'failed' }));
    expect(await readdir(output)).toEqual([]);
    const retry = await exports.start(7, owner);
    expect(retry.id).not.toBe(job.id);
    await vi.waitFor(async () => expect((await exports.status(7, retry.id, owner)).status).toBe('ready'));
    const { stream } = await exports.download(7, retry.id, owner);
    stream.destroy();
    await vi.waitFor(async () => expect(await readdir(output)).toEqual([]));
  });

  it('expires unclaimed exports after fifteen minutes even if polled', async () => {
    vi.useFakeTimers();
    const job = await exports.start(7, owner);
    await vi.waitFor(async () => expect((await exports.status(7, job.id, owner)).status).toBe('ready'));
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect((await exports.status(7, job.id, owner)).status).toBe('ready');
    await vi.advanceTimersByTimeAsync(61_000);
    await expect(exports.status(7, job.id, owner)).rejects.toThrow(NotFoundException);
    await vi.waitFor(async () => expect(await readdir(output)).toEqual([]));
  });

  it('only cleans up named files in generated workspaces on restart', async () => {
    const dir = join(output, 'job-' + randomUUID());
    const unrelated = join(output, 'reference');
    await mkdir(dir, { recursive: true });
    await mkdir(unrelated);
    await writeFile(join(dir, 'audio.m4a'), 'leftover');
    await writeFile(join(unrelated, 'audio.m4a'), 'source');
    await exports.onModuleInit();
    expect(await readdir(output)).toEqual(['reference']);
    expect(await readFile(join(unrelated, 'audio.m4a'), 'utf8')).toBe('source');
  });
});
