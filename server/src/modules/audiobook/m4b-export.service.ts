import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { lstat, mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  type OnModuleDestroy,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { M4bExport } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { storageConfig } from '../../config/config';
import { BookService } from '../book/book.service';
import { AudiobookService } from './audiobook.service';
import { M4bEncoder, type M4bSource } from './m4b-encoder';

const EXPIRE_MS = 15 * 60_000;
const TIMEOUT_MS = 4 * 60 * 60_000;
const MAX_JOBS = 4;
const MAX_TRACKS = 2000;
const WORKSPACE = /^job-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
interface Job {
  userId: number;
  bookId: number;
  dir: string;
  revision: string;
  state: M4bExport;
  abort: AbortController;
  expiry?: NodeJS.Timeout;
  task?: Promise<void>;
  size?: number;
}

function downloadName(title: string) {
  const base = Array.from(title.replace(/[/\\:*?"<>|\r\n\0]/g, '_').trim())
    .slice(0, 60)
    .join('');
  return `${base || 'audiobook'}.m4b`;
}

@Injectable()
export class M4bExportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(M4bExportService.name);
  private readonly jobs = new Map<string, Job>();
  private readonly transfers = new Set<ReadStream>();
  private readonly directory: string;

  constructor(
    @Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>,
    private readonly audiobooks: AudiobookService,
    private readonly books: BookService,
    private readonly encoder: M4bEncoder,
  ) {
    this.directory = join(storage.appDataPath, 'm4b-exports');
  }

  async onModuleInit() {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT')
        this.logger.warn(
          '[audiobook.export_cleanup] [fail] errorClass=StorageError error="Cannot inspect temporary export storage" - cleanup delayed',
        );
      return [];
    });
    for (const entry of entries) {
      if (entry.isDirectory() && WORKSPACE.test(entry.name)) await this.cleanup(join(this.directory, entry.name));
    }
  }

  async onModuleDestroy() {
    for (const stream of this.transfers) stream.destroy();
    await Promise.all([...this.jobs.values()].map((job) => this.discard(job)));
  }

  async start(bookId: number, user: RequestUser): Promise<M4bExport> {
    const source = await this.audiobooks.getExportSource(bookId, user);
    if (source.tracks.length > MAX_TRACKS) throw new PayloadTooLargeException('Too many tracks for an M4B export.');
    const existing = [...this.jobs.values()].find((job) => job.userId === user.id && job.bookId === bookId && !job.abort.signal.aborted);
    if (existing && existing.state.status !== 'failed') {
      if (existing.revision !== source.manifest.revision)
        throw new ConflictException('Cancel the previous export before exporting a changed recording.');
      return this.snapshot(existing);
    }
    if (existing) {
      clearTimeout(existing.expiry);
      this.jobs.delete(existing.state.id);
    }
    if (this.jobs.size + this.transfers.size >= MAX_JOBS || [...this.jobs.values()].some((job) => job.state.status === 'preparing')) {
      throw new HttpException('Another export is running. Try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const id = randomUUID();
    const job: Job = {
      userId: user.id,
      bookId,
      dir: join(this.directory, 'job-' + id),
      revision: source.manifest.revision,
      state: { id, status: 'preparing', progress: 0, filename: downloadName(source.manifest.book.title) },
      abort: new AbortController(),
    };
    this.jobs.set(id, job);
    job.task = this.prepare(job, source);
    return this.snapshot(job);
  }

  async status(bookId: number, id: string, user: RequestUser): Promise<M4bExport> {
    return this.snapshot(await this.owned(bookId, id, user));
  }

  async cancel(bookId: number, id: string, user: RequestUser) {
    await this.discard(await this.owned(bookId, id, user));
  }

  async download(bookId: number, id: string, user: RequestUser) {
    const job = await this.owned(bookId, id, user);
    if (job.state.status !== 'ready' || !job.size) throw new ConflictException('Audiobook is not ready for download.');
    const manifest = await this.audiobooks.getManifest(bookId, user);
    if (this.jobs.get(id) !== job) throw new NotFoundException('Export expired.');
    if (job.revision !== manifest.revision) {
      await this.discard(job);
      throw new ConflictException('Recording changed. Export it again.');
    }
    this.jobs.delete(id);
    clearTimeout(job.expiry);
    const stream = createReadStream(join(job.dir, 'book.m4b'));
    this.transfers.add(stream);
    const deadline = setTimeout(() => stream.destroy(), TIMEOUT_MS).unref();
    stream.once('close', () => {
      clearTimeout(deadline);
      this.transfers.delete(stream);
      void this.cleanup(job.dir);
    });
    return { stream, filename: job.state.filename, size: job.size };
  }

  private async owned(bookId: number, id: string, user: RequestUser) {
    await this.books.verifyBookAccess(bookId, user);
    const job = this.jobs.get(id);
    if (!job || job.userId !== user.id || job.bookId !== bookId || job.abort.signal.aborted) throw new NotFoundException('Export not found.');
    return job;
  }

  private snapshot(job: Job) {
    if (!job.expiry || job.state.status === 'preparing') {
      clearTimeout(job.expiry);
      job.expiry = setTimeout(() => {
        void this.discard(job);
      }, EXPIRE_MS).unref();
    }
    return { ...job.state };
  }

  private async prepare(job: Job, source: M4bSource) {
    const start = Date.now();
    const ids = `bookId=${job.bookId} userId=${job.userId}`;
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    this.logger.log(`[audiobook.export] [start] ${ids} tracks=${source.tracks.length} - preparing M4B`);
    let created = false;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await mkdir(job.dir, { mode: 0o700 });
      created = true;
      await this.encoder.encode(source, job.dir, signal, (value) => {
        job.state.progress = value;
      });
      job.size = (await stat(join(job.dir, 'book.m4b'))).size;
      signal.throwIfAborted();
      job.state.status = 'ready';
      job.state.progress = 100;
      this.logger.log(`[audiobook.export] [end] ${ids} durationMs=${Date.now() - start} bytes=${job.size} - M4B ready`);
    } catch (error) {
      const message = signal.aborted ? 'Cancelled or timed out' : error instanceof HttpException ? error.message : 'Unable to prepare M4B';
      this.logger.warn(
        `[audiobook.export] [fail] ${ids} durationMs=${Date.now() - start} errorClass=${sanitizeLogValue(error instanceof Error ? error.name : 'Error')} error="${sanitizeLogValue(message)}" - stopped M4B export`,
      );
      if (created) await this.cleanup(job.dir);
      job.state.status = 'failed';
    }
    clearTimeout(job.expiry);
    job.expiry = undefined;
    if (!job.abort.signal.aborted) this.snapshot(job);
  }

  private async discard(job: Job) {
    clearTimeout(job.expiry);
    job.abort.abort();
    await job.task;
    this.jobs.delete(job.state.id);
    if (job.state.status === 'ready') await this.cleanup(job.dir);
  }

  private async cleanup(dir: string) {
    try {
      if (!(await lstat(dir)).isDirectory()) return;
      for (const file of ['audio.m4a', 'metadata.txt', 'cover.jpg', 'book.m4b']) await rm(join(dir, file), { force: true });
      await rmdir(dir);
    } catch {
      this.logger.warn('[audiobook.export_cleanup] [fail] errorClass=StorageError error="Could not remove temporary export" - retrying on restart');
    }
  }
}
