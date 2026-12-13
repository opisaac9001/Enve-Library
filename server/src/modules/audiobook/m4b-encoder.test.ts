import { ConflictException, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execFile } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';

import { audioToolsConfig, storageConfig } from '../../config/config';
import { PathPolicyService } from '../path/path-policy.service';
import { M4bEncoder, type M4bSource, buildM4bTags } from './m4b-encoder';

const run = promisify(execFile);
const installer = createRequire(__filename);
const ffmpegPath = (installer('@ffmpeg-installer/ffmpeg') as { path: string }).path;
const ffprobePath = (installer('@ffprobe-installer/ffprobe') as { path: string }).path;

describe('M4B encoding', () => {
  let root: string;
  let dest: string;
  let source: M4bSource;
  let encoder: M4bEncoder;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'enve-encode-'));
    dest = join(root, 'output');
    await mkdir(dest);
    const mod = await Test.createTestingModule({
      providers: [
        M4bEncoder,
        PathPolicyService,
        { provide: audioToolsConfig.KEY, useValue: { ffmpegPath } },
        { provide: storageConfig.KEY, useValue: { libraryBrowseRoot: root } },
      ],
    }).compile();
    encoder = mod.get(M4bEncoder);
    source = {
      root,
      cover: null,
      tracks: [],
      manifest: {
        book: { title: 'Moon;\n[CHAPTER] #1', authors: ['Lea Bell'], narrators: ['Mo'], id: 5, hasCover: true },
        chapters: [],
        assets: [],
        totalDurationMs: 2000,
      },
    } as M4bSource;
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function track(file: string, rate: number) {
    const path = join(root, file);
    await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${rate}:duration=1`, path]);
    const info = await lstat(path, { bigint: true });
    source.tracks.push({
      absolutePath: path,
      format: file.split('.')[1]!,
      ino: info.ino,
      mtime: info.mtime,
      sizeBytes: Number(info.size),
    } as M4bSource['tracks'][number]);
    return path;
  }

  it('combines different sample rates and formats, preserving title, chapter order and artwork', async () => {
    await track('Two #2.flac', 44100);
    await track('One.mp3', 22050);
    source.cover = join(root, 'cover.png');
    await sharp({ create: { width: 50, height: 50, channels: 3, background: '#F5921A' } })
      .png()
      .toFile(source.cover);
    const progress = vi.fn();
    await encoder.encode(source, dest, new AbortController().signal, progress);
    expect(progress).toHaveBeenLastCalledWith(98);
    const { stdout } = await run(ffprobePath, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_chapters',
      '-show_streams',
      join(dest, 'book.m4b'),
    ]);
    const probe = JSON.parse(stdout);
    expect(probe.format.tags).toMatchObject({ title: 'Moon; [CHAPTER] #1', artist: 'Lea Bell', composer: 'Mo' });
    expect(probe.streams.some((stream) => stream.disposition.attached_pic === 1)).toBe(true);
    expect(probe.chapters.map((chapter) => chapter.tags.title)).toEqual(['Two #2', 'One']);
    expect(Number(probe.chapters[1].start_time)).toBeCloseTo(1, 1);
  });

  it('keeps edited chapters instead of deriving a chapter for each audio file', () => {
    const manifest = {
      ...source.manifest,
      chapters: [
        { title: 'Opening', startMs: 0 },
        { title: 'Part = 2', startMs: 1460 },
      ],
    } as M4bSource['manifest'];
    const tags = buildM4bTags(manifest, [{ title: 'Track', startMs: 0 }], 2000);
    expect(tags).toContain('START=1460\nEND=2000\ntitle=Part \\= 2');
    expect(tags).not.toContain('title=Track');
  });

  it('rejects a stale track modified through a hard link', async () => {
    const path = await track('Office.flac', 44100);
    const alias = join(root, 'copy.flac');
    await link(path, alias);
    await writeFile(alias, 'changed');
    await expect(encoder.encode(source, dest, new AbortController().signal, vi.fn())).rejects.toThrow(ConflictException);
  });

  it('refuses oversized manifests and non-file protocols', async () => {
    source.manifest.totalDurationMs = 97 * 3600000;
    await expect(encoder.encode(source, dest, new AbortController().signal, vi.fn())).rejects.toThrow(PayloadTooLargeException);
    source.manifest.totalDurationMs = 0;
    source.tracks.push({ absolutePath: 'https://example.invalid/a.mp3', format: 'mp3' } as M4bSource['tracks'][number]);
    await expect(encoder.encode(source, dest, new AbortController().signal, vi.fn())).rejects.toThrow(UnprocessableEntityException);
  });
});
