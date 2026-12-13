import { spawn } from 'node:child_process';
import { lstat, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  ConflictException,
  Injectable,
  Inject,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { AudiobookChapter, AudiobookManifest } from '@bookorbit/types';
import sharp from 'sharp';

import { normalizeAudiobookChapters } from '../../common/utils/audiobook-chapters.utils';
import type { AudiobookService } from './audiobook.service';
import { PathPolicyService } from '../path/path-policy.service';
import { audioToolsConfig } from '../../config/config';

const HOUR_MS = 3_600_000;
const PCM_BYTES_PER_MS = (44_100 * 2 * 2) / 1000;
const PCM = ['-f', 's16le', '-ar', '44100', '-ac', '2'];
const INPUT_FORMATS = new Map([
  ['m4a', 'mov'],
  ['m4b', 'mov'],
  ['flac', 'flac'],
  ['mp3', 'mp3'],
  ['opus', 'ogg'],
  ['ogg', 'ogg'],
]);
const MAX_DURATION_MS = 96 * HOUR_MS;

export type M4bSource = Awaited<ReturnType<AudiobookService['getExportSource']>>;

async function checkTrack(track: M4bSource['tracks'][number]) {
  const snapshot = await lstat(track.absolutePath, { bigint: true });
  if (
    !snapshot.isFile() ||
    (track.ino !== 0n && snapshot.ino !== track.ino) ||
    (track.sizeBytes !== null && Number(snapshot.size) !== track.sizeBytes) ||
    (track.mtime && Number(snapshot.mtimeMs) !== track.mtime.getTime())
  ) {
    throw new ConflictException('Audio track changed. Rescan this book and export it again.');
  }
  return snapshot;
}

function launch(binary: string, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(binary, ['-nostdin', '-v', 'error', '-xerror', '-n', ...args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  signal.addEventListener('abort', stop, { once: true });
  let failed = false;
  child.on('error', () => {
    failed = true;
  });
  const closed = new Promise<boolean>((resolve) => {
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      resolve(!failed && code === 0);
    });
  });
  return { child, closed, stop };
}

async function checkSpace(dir: string, durationMs: number) {
  if (durationMs > MAX_DURATION_MS) throw new PayloadTooLargeException('The recording exceeds 96 hours.');
  const { bavail, bsize } = await statfs(dir);
  // Keep room for the AAC track and a second copy while muxing chapters.
  if (bavail * bsize < durationMs * 28 + 128 * 1024 * 1024) throw new ServiceUnavailableException('Not enough temporary disk space.');
}

function escapeTag(text: string) {
  return text.replace(/[\r\n\0]+/g, ' ').replace(/[\\=;#]/g, '\\$&');
}

export function buildM4bTags(manifest: AudiobookManifest, boundaries: AudiobookChapter[], durationMs: number) {
  const { book } = manifest;
  const lines = [
    ';FFMETADATA1',
    `title=${escapeTag(book.title)}`,
    `album=${escapeTag(book.title)}`,
    `artist=${escapeTag(book.authors.join(', '))}`,
    `composer=${escapeTag(book.narrators.join(', '))}`,
    'genre=Audiobook',
    'media_type=2',
  ];
  // Derived track starts in the manifest may accumulate rounding error across many files.
  const fromTracks =
    manifest.chapters.length === boundaries.length &&
    manifest.chapters.every((ch, i) => ch.assetOffsetMs === 0 && ch.assetId === manifest.assets[i]?.assetId);
  const starts = fromTracks ? boundaries.map((ch, i) => ({ ...ch, title: manifest.chapters[i]!.title })) : manifest.chapters;
  const stored = normalizeAudiobookChapters(starts).filter((ch) => ch.startMs < durationMs);
  const chapters = stored.length ? stored : normalizeAudiobookChapters(boundaries);
  for (const [i, chapter] of chapters.entries()) {
    lines.push(
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      `START=${chapter.startMs}`,
      `END=${chapters[i + 1]?.startMs ?? durationMs}`,
      `title=${escapeTag(chapter.title)}`,
    );
  }
  return lines.join('\n') + '\n';
}

@Injectable()
export class M4bEncoder {
  constructor(
    @Inject(audioToolsConfig.KEY) private readonly tools: ConfigType<typeof audioToolsConfig>,
    private readonly paths: PathPolicyService,
  ) {}

  async encode(source: M4bSource, dir: string, signal: AbortSignal, progress: (value: number) => void) {
    const { manifest } = source;
    await checkSpace(dir, manifest.totalDurationMs);
    const audio = join(dir, 'audio.m4a');
    const metadata = join(dir, 'metadata.txt');
    const encoder = launch(
      this.tools.ffmpegPath,
      [...PCM, '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '96k', '-threads', '1', audio],
      signal,
    );
    const boundaries: AudiobookChapter[] = [];
    const pcm = { bytes: 0, boundaries };
    try {
      await pipeline(this.decode(source, dir, pcm, signal, progress), encoder.child.stdin, { signal });
      if (!(await encoder.closed)) throw new ServiceUnavailableException('Could not encode audiobook.');
    } finally {
      encoder.stop();
      await encoder.closed;
    }
    signal.throwIfAborted();
    await checkSpace(dir, pcm.bytes / PCM_BYTES_PER_MS / 2);
    progress(98);
    await writeFile(metadata, buildM4bTags(manifest, boundaries, Math.round(pcm.bytes / PCM_BYTES_PER_MS)));
    const cover = source.cover ? await this.prepareCover(source.cover, dir) : null;
    const muxer = launch(
      this.tools.ffmpegPath,
      [
        '-protocol_whitelist',
        'file',
        '-i',
        audio,
        '-f',
        'ffmetadata',
        '-i',
        metadata,
        ...(cover ? ['-f', 'image2', '-pattern_type', 'none', '-i', cover] : []),
        '-map',
        '0:a:0',
        ...(cover ? ['-map', '2:v:0', '-disposition:v:0', 'attached_pic'] : []),
        '-map_metadata',
        '1',
        '-map_chapters',
        '1',
        '-c',
        'copy',
        '-f',
        'mp4',
        join(dir, 'book.m4b'),
      ],
      signal,
    );
    if (!(await muxer.closed)) throw new ServiceUnavailableException('Could not add audiobook metadata.');
    await unlink(audio);
  }

  private async prepareCover(path: string, dir: string) {
    const cover = join(dir, 'cover.jpg');
    try {
      await sharp(path, { limitInputPixels: 40_000_000 })
        .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 90 })
        .toFile(cover);
      return cover;
    } catch {
      return null;
    }
  }

  private async *decode(
    source: M4bSource,
    dir: string,
    pcm: { bytes: number; boundaries: AudiobookChapter[] },
    signal: AbortSignal,
    progress: (value: number) => void,
  ) {
    const { manifest } = source;
    let nextSpaceCheck = 5 * 60_000;
    for (const [index, track] of source.tracks.entries()) {
      const format = INPUT_FORMATS.get(track.format?.toLowerCase() ?? '');
      const path = track.absolutePath;
      if (!format || !isAbsolute(path)) throw new UnprocessableEntityException('Invalid audio track.');
      await this.paths.assertWithinRoot(path, source.root);
      const snapshot = await checkTrack(track);
      const before = pcm.bytes;
      const startMs = Math.round(before / PCM_BYTES_PER_MS);
      pcm.boundaries.push({ title: basename(path, extname(path)), startMs });
      const decoder = launch(
        this.tools.ffmpegPath,
        ['-protocol_whitelist', 'file', '-f', format, '-threads', '1', '-i', path, '-map', '0:a:0', ...PCM, 'pipe:1'],
        signal,
      );
      try {
        for await (const chunk of decoder.child.stdout) {
          pcm.bytes += (chunk as Buffer).length;
          const elapsed = pcm.bytes / PCM_BYTES_PER_MS;
          if (elapsed > MAX_DURATION_MS) throw new PayloadTooLargeException('The recording exceeds 96 hours.');
          if (elapsed >= nextSpaceCheck) {
            await checkSpace(dir, elapsed / 2);
            nextSpaceCheck = elapsed + 5 * 60_000;
          }
          const fraction = manifest.totalDurationMs > 0 ? elapsed / manifest.totalDurationMs : index / source.tracks.length;
          progress(Math.min(97, Math.floor(97 * fraction)));
          yield chunk as Buffer;
        }
        if (!(await decoder.closed) || pcm.bytes === before) throw new UnprocessableEntityException('Could not decode audio track.');
        const current = await checkTrack(track);
        if (snapshot.ino !== current.ino || snapshot.dev !== current.dev || snapshot.ctimeNs !== current.ctimeNs)
          throw new ConflictException('Audio track changed during export.');
      } finally {
        decoder.stop();
        await decoder.closed;
      }
    }
  }
}
