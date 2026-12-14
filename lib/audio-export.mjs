import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, open, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { constants, createWriteStream } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { HTTPError } from '../vendor/club/http.mjs'
import { check } from './common.mjs'
import { packetDurationMs } from './local-audio.mjs'

const MINUTE = 60000
const HOUR = 60 * MINUTE
const MiB = 1024 * 1024
const GiB = 1024 * MiB

const MAX_DURATION_MS = 50 * HOUR
export const MAX_TRACKS = 500
const MAX_CHAPTERS = 2000
export const MAX_TRACK_BYTES = 3 * GiB
export const MAX_SOURCE_BYTES = 6 * GiB
const DISK_RESERVE_BYTES = 512 * MiB
const DEADLINE_MS = 2 * HOUR
const IDLE_MS = 10 * MINUTE
const READY_MS = 30 * MINUTE
const STREAM_MS = 3 * HOUR

const SAMPLE_RATE = 44100
const BITRATE = { 1: 64000, 2: 96000 }
const DEMUXERS = {
  mp3: 'mp3',
  aac: 'aac',
  m4a: 'mp4',
  m4b: 'mp4',
  mp4: 'mp4',
  flac: 'flac',
  ogg: 'ogg',
  oga: 'ogg',
  opus: 'ogg',
  wav: 'wav',
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const FAILED = 'Audio could not be converted'

export async function audioExports(directory, options = {}) {
  const enabled = Boolean(directory)
  const root = enabled ? resolve(directory) : undefined
  const ffmpeg = options.ffmpeg ?? 'ffmpeg'
  const ffprobe = options.ffprobe ?? 'ffprobe'
  const deadlineMs = options.deadlineMs ?? DEADLINE_MS
  const idleMs = options.idleMs ?? IDLE_MS
  const readyMs = options.readyMs ?? READY_MS
  const streamMs = options.streamMs ?? STREAM_MS
  const maxSourceBytes = options.maxSourceBytes ?? MAX_SOURCE_BYTES
  const retiring = new Set()
  let slot
  let closed = false
  let timer

  if (enabled) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const name of await readdir(root)) if (UUID.test(name)) await rm(join(root, name), { recursive: true, force: true })
    timer = setInterval(sweep, options.sweepMs ?? 15000)
    timer.unref()
  }

  function retire(promise) {
    const settled = promise.catch(() => {}).finally(() => retiring.delete(settled))
    retiring.add(settled)
  }

  function discard(job) {
    if (slot === job) slot = undefined
    job.state = 'gone'
    job.stop.abort()
    job.stream?.destroy()
    const settled = job.finished ?? job.setup
    retire(settled.catch(() => {}).then(() => rm(job.dir, { recursive: true, force: true })))
  }

  function fail(job, error) {
    job.state = 'failed'
    job.error = error instanceof HTTPError ? error.message : FAILED
    job.seen = Date.now()
    job.stop.abort()
  }

  function sweep() {
    const job = slot
    if (!job) return
    const now = Date.now()
    if (job.state === 'taken') {
      if (now > job.takenAt + streamMs) job.stream?.destroy()
    } else if (now - job.seen > idleMs || (job.state === 'ready' && now > job.readyAt + readyMs)) {
      discard(job)
    } else if (job.state === 'preparing' && now > job.deadline) {
      fail(job, new HTTPError(504, 'Export took too long'))
    }
  }

  function owner(client, book, media) {
    check(Number.isSafeInteger(client?.user) && Number.isSafeInteger(book?.id), 400)
    check(typeof media?.revision === 'string' && media.revision, 400)
    return { user: client.user, book: book.id, revision: media.chapterRevision ?? media.revision }
  }

  const same = (job, who) => job.user === who.user && job.book === who.book && job.revision === who.revision

  function find(client, book, media, id) {
    enable()
    sweep()
    const who = owner(client, book, media)
    const job = slot
    check(
      typeof id === 'string' && job?.id === id && same(job, who) && ['preparing', 'ready', 'failed'].includes(job.state),
      404,
      'Export not found',
    )
    return job
  }

  function enable() {
    check(enabled && !closed, 503, 'Audio export is unavailable')
  }

  const view = (job) => ({
    id: job.id,
    status: job.state,
    progress: job.progress,
    filename: job.filename,
    ...(job.state === 'failed' && { error: job.error }),
  })

  function plan(book, media) {
    const assets = media.assets
    check(Array.isArray(assets) && assets.length, 422, 'No audio tracks')
    check(assets.length <= MAX_TRACKS, 413, 'Audiobook has too many tracks to export')
    let totalMs = 0
    let knownBytes = 0
    let largest = 0
    const tracks = assets.map((asset) => {
      const demuxer = Object.hasOwn(DEMUXERS, asset.format) ? DEMUXERS[asset.format] : undefined
      check(demuxer, 415, 'Audio format cannot be exported')
      check(Number.isSafeInteger(asset.durationMs) && asset.durationMs > 0, 422, 'Audio durations unavailable')
      check(asset.trackIndex == null || (Number.isSafeInteger(asset.trackIndex) && asset.trackIndex >= 0), 422)
      if (asset.sizeBytes != null) {
        check(Number.isSafeInteger(asset.sizeBytes) && asset.sizeBytes >= 0, 422)
        check(asset.sizeBytes <= MAX_TRACK_BYTES, 413, 'Audiobook is too large to export')
        knownBytes += asset.sizeBytes
      }
      // Grimmory reports single-file sizes rounded down to whole KiB.
      const rounding = asset.trackIndex == null && asset.sizeBytes % 1024 === 0 ? 1023 : 0
      const maxBytes = Math.min(MAX_TRACK_BYTES, maxSourceBytes, asset.sizeBytes ? asset.sizeBytes + rounding : Infinity)
      largest = Math.max(largest, maxBytes)
      const track = {
        demuxer,
        maxBytes,
        startMs: totalMs,
        durationMs: asset.durationMs,
        path:
          'audiobooks/' +
          book.id +
          '/stream?bookType=AUDIOBOOK' +
          (asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex),
      }
      totalMs += asset.durationMs
      return track
    })
    check(totalMs <= MAX_DURATION_MS, 413, 'Audiobook is too long to export')
    check(knownBytes <= maxSourceBytes, 413, 'Audiobook is too large to export')
    const chapters = (Array.isArray(media.chapters) ? media.chapters : [])
      .filter((c) => Number.isFinite(c?.startMs) && c.startMs >= 0 && c.startMs < totalMs)
      .slice(0, MAX_CHAPTERS)
      .map((c, i) => ({ title: typeof c.title === 'string' && c.title ? c.title : 'Chapter ' + (i + 1), startMs: c.startMs }))
      .sort((a, b) => a.startMs - b.startMs)
    const outputLimit = Math.ceil((totalMs / 1000) * (BITRATE[2] / 8) * 1.1) + 16 * MiB
    return { tracks, chapters, totalMs, outputLimit, needBytes: largest + 2 * outputLimit + DISK_RESERVE_BYTES }
  }

  async function start(client, book, media) {
    enable()
    sweep()
    const who = owner(client, book, media)
    if (slot && same(slot, who) && ['preparing', 'ready'].includes(slot.state)) {
      slot.seen = Date.now()
      return view(slot)
    }
    const superseded = slot && slot.user === who.user && slot.book === who.book && slot.state !== 'taken'
    check(!slot || slot.state === 'failed' || superseded, 429, 'Another audiobook export is in progress')
    const work = plan(book, media)
    if (slot) discard(slot)
    const id = randomUUID()
    const job = {
      ...who,
      id,
      dir: join(root, id),
      state: 'preparing',
      progress: 0,
      filename: filename(book.title),
      seen: Date.now(),
      deadline: Date.now() + deadlineMs,
      stop: new AbortController(),
    }
    const cleaning = Promise.all(retiring)
    job.setup = (async () => {
      await cleaning
      check(job.state === 'preparing', 503, 'Audio export is unavailable')
      await mkdir(job.dir, { mode: 0o700 })
      const space = await statfs(root)
      check(space.bavail * space.bsize >= work.needBytes, 507, 'Not enough space to export this audiobook')
      check(job.state === 'preparing', 503, 'Audio export is unavailable')
    })()
    slot = job
    try {
      await job.setup
      check(job.state === 'preparing', 503, 'Audio export is unavailable')
    } catch (error) {
      if (job.state !== 'gone') discard(job)
      throw error instanceof HTTPError ? error : new HTTPError(503, 'Audio export is unavailable')
    }
    job.finished = run(job, client, book, work)
    return view(job)
  }

  async function run(job, client, book, work) {
    const children = new Set()
    try {
      await prepare(job, client, book, work, children)
      if (job.state === 'preparing') {
        job.state = 'ready'
        job.progress = 100
        job.readyAt = Date.now()
      }
    } catch (error) {
      if (job.state === 'preparing') fail(job, error)
    } finally {
      if (job.state !== 'ready') {
        job.stop.abort()
        await Promise.allSettled([...children])
        await rm(job.dir, { recursive: true, force: true }).catch((error) => {
          console.error('Could not remove audiobook export', error.code ?? error.name)
        })
      }
    }
  }

  async function prepare(job, client, book, work, children) {
    const { signal } = job.stop
    const source = join(job.dir, 'source')
    let received = 0

    async function* download() {
      for (const [index, track] of work.tracks.entries()) {
        const response = await client.request(track.path, undefined, signal)
        if (response.status !== 200) {
          await response.body?.cancel()
          throw new HTTPError(response.status === 404 ? 404 : 502, 'Media unavailable')
        }
        const length = Number(response.headers.get('content-length'))
        if (length > track.maxBytes || received + length > maxSourceBytes) {
          await response.body?.cancel()
          throw new HTTPError(413, 'Audiobook is too large to export')
        }
        let trackBytes = 0
        const meter = new Transform({
          transform(chunk, _, next) {
            trackBytes += chunk.length
            received += chunk.length
            if (trackBytes > track.maxBytes || received > maxSourceBytes)
              next(new HTTPError(413, 'Audiobook is too large to export'))
            else next(null, chunk)
          },
        })
        check(response.body, 502, 'Media unavailable')
        await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(source, { flags: 'wx', mode: 0o600 }), {
          signal,
        })
        const channels = index === 0 ? channelCount(await probe(ffprobe, track.demuxer, source, job.dir, signal, children)) : undefined
        yield { demuxer: track.demuxer, path: source, durationMs: track.durationMs, channels }
        await rm(source)
      }
    }

    const output = join(job.dir, 'export.m4b')
    await assemble({
      ffmpeg,
      dir: job.dir,
      output,
      signal,
      children,
      sources: download(),
      outputLimit: work.outputLimit,
      progress: (ms) => {
        job.progress = Math.min(95, Math.floor((95 * ms) / work.totalMs))
      },
      metadata: (starts, totalMs) => ffmetadata(exportTags(book, work, starts, totalMs)),
    })
    job.output = output
  }

  function exportTags(book, work, starts, totalMs) {
    const ends = starts.map((start, i) => starts[i + 1] ?? totalMs)
    const actual = (ms) => {
      let i = work.tracks.length - 1
      while (i > 0 && work.tracks[i].startMs > ms) i--
      return Math.min(starts[i] + ms - work.tracks[i].startMs, ends[i])
    }
    const chapters = work.chapters.length
      ? work.chapters.map((c) => ({ title: c.title, start: actual(c.startMs) }))
      : work.tracks.length > 1
        ? starts.map((start, i) => ({ title: 'Part ' + (i + 1), start }))
        : []
    const authors = (Array.isArray(book.authors) ? book.authors : []).filter((a) => typeof a === 'string').join(', ')
    return { title: clean(book.title) || 'Audiobook', artist: clean(authors), chapters, totalMs }
  }

  async function status(client, book, media, id) {
    const job = find(client, book, media, id)
    job.seen = Date.now()
    return view(job)
  }

  async function cancel(client, book, media, id) {
    discard(find(client, book, media, id))
  }

  async function take(client, book, media, id) {
    const job = find(client, book, media, id)
    check(job.state === 'ready', 409, 'Export is not ready')
    job.state = 'taken'
    job.takenAt = Date.now()
    let handle
    try {
      handle = await open(job.output, 'r')
      const { size } = await handle.stat()
      await rm(job.dir, { recursive: true, force: true })
      check(slot === job && job.state === 'taken', 404, 'Export not found')
      const stream = handle.createReadStream()
      job.stream = stream
      stream.once('close', () => {
        if (slot === job) slot = undefined
        job.state = 'gone'
      })
      return { filename: job.filename, size, stream }
    } catch (error) {
      await handle?.close()
      if (job.state !== 'gone') discard(job)
      throw error instanceof HTTPError ? error : new HTTPError(404, 'Export not found')
    }
  }

  async function close() {
    closed = true
    clearInterval(timer)
    if (slot) discard(slot)
    await Promise.all(retiring)
  }

  return {
    get enabled() {
      return enabled && !closed
    },
    start,
    status,
    cancel,
    take,
    close,
  }
}

const clean = (value) =>
  typeof value === 'string'
    ? value
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 256)
    : ''

const escape = (value) => clean(value).replace(/[\\=;#]/g, '\\$&')

function filename(title) {
  const base = clean(title)
    .replace(/[^\p{L}\p{N} .,'()&!_-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
    .slice(0, 120)
    .trim()
  return (base || 'Audiobook') + '.m4b'
}

const QUIET = ['-nostdin', '-hide_banner', '-loglevel', 'error']
const PROBE_BYTES = MiB
const ACQUIRED = new Set(['mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav', 'm4b'])
const id3 = (b) => b.toString('latin1', 0, 3) === 'ID3'
const ftyp = (b) => b.toString('latin1', 4, 8) === 'ftyp'
const oggs = (b) => b.toString('latin1', 0, 4) === 'OggS'
const HEADERS = {
  mp3: (b) => id3(b) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  aac: (b) => id3(b) || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0),
  m4a: ftyp,
  m4b: ftyp,
  flac: (b) => id3(b) || b.toString('latin1', 0, 4) === 'fLaC',
  ogg: oggs,
  opus: oggs,
  wav: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE',
}

const input = (demuxer, path) => [
  '-protocol_whitelist',
  'file',
  '-f',
  demuxer,
  ...(demuxer === 'mp4' ? ['-enable_drefs', '0'] : []),
  '-i',
  'file:' + path,
]

function tool(command, args, cwd, signal, stdio, children) {
  const child = spawn(command, args, {
    cwd,
    env: { PATH: process.env.PATH ?? '' },
    stdio,
    signal,
    killSignal: 'SIGKILL',
    windowsHide: true,
  })
  const done = new Promise((resolve, reject) => {
    let failure
    child.once('error', (error) => { failure = error })
    child.once('close', (code) => {
      if (code === 0 && !failure) resolve()
      else reject(failure ?? new Error('Tool exited'))
    })
  })
  done.catch(() => {})
  children?.add(done)
  child.stdin?.on('error', () => {})
  return { child, done }
}

async function probe(ffprobe, demuxer, path, cwd, signal, children) {
  const tags = 'album,artist,album_artist'
  const { child, done } = tool(
    ffprobe,
    [
      '-v',
      'error',
      ...input(demuxer, path),
      '-select_streams',
      'a:0',
      '-show_entries',
      `format=duration:format_tags=${tags}:stream=channels:stream_tags=${tags}:chapter=start_time:chapter_tags=title`,
      '-of',
      'json',
    ],
    cwd,
    signal,
    ['ignore', 'pipe', 'ignore'],
    children,
  )
  child.stdout.setEncoding('utf8')
  let text = ''
  for await (const chunk of child.stdout) {
    text += chunk
    if (text.length > PROBE_BYTES) break
  }
  if (text.length > PROBE_BYTES) child.kill('SIGKILL')
  await done
  return JSON.parse(text)
}

export function compatibleTrackLimits(asset) {
  const demuxer = Object.hasOwn(DEMUXERS, asset.format) && DEMUXERS[asset.format]
  check(demuxer, 415, 'This audio format cannot be converted for the browser')
  check(Number.isSafeInteger(asset.durationMs) && asset.durationMs > 0 && asset.durationMs <= MAX_DURATION_MS,
    413, 'This track is too long to convert for the browser')
  const rounding = asset.trackIndex == null && asset.sizeBytes % 1024 === 0 ? 1023 : 0
  const sourceLimit = asset.sizeBytes ? asset.sizeBytes + rounding : MAX_TRACK_BYTES
  check(Number.isSafeInteger(sourceLimit) && sourceLimit > 0 && sourceLimit <= MAX_TRACK_BYTES,
    413, 'This track is too large to convert for the browser')
  const outputLimit = Math.ceil(asset.durationMs / 1000 * (BITRATE[2] / 8)) + MiB
  return { demuxer, sourceLimit, outputLimit }
}

export async function stageCompatibleTrack({ client, path, directory, signal, limits }) {
  const { sourceLimit, outputLimit } = limits
  const source = join(directory, 'input')
  const space = await statfs(directory)
  check(space.bavail * space.bsize >= sourceLimit + outputLimit + DISK_RESERVE_BYTES, 507,
    'Not enough space to prepare this track')
  const response = await client.request(path, undefined, signal)
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    check(false, [401, 403, 404].includes(response.status) ? response.status : 502, 'Media unavailable')
  }
  const declared = Number(response.headers.get('content-length'))
  if (declared > sourceLimit) {
    await response.body.cancel()
    check(false, 413, 'This track is too large to convert for the browser')
  }
  let bytes = 0
  const meter = new Transform({
    transform(chunk, _, done) {
      bytes += chunk.length
      done(bytes > sourceLimit ? new HTTPError(413, 'This track is too large to convert for the browser') : null, chunk)
    },
  })
  await pipeline(response.body, meter, createWriteStream(source, { flags: 'wx', mode: 0o600 }), { signal })
  check(bytes && (!declared || declared === bytes), 502, 'Incomplete audiobook track')
  return source
}

export async function encodeCompatibleMp3({ directory, source, demuxer, signal, durationMs, outputLimit, startMs }) {
  const partial = startMs !== undefined
  const output = join(directory, partial ? 'window.mp3' : 'audio.mp3')
  const children = new Set()
  const stop = new AbortController()
  const workSignal = AbortSignal.any([stop.signal, signal])
  // Raw streams can approximate input seeks from bitrate, so seek by decoded time there.
  const seek = startMs ? ['-ss', String(startMs / 1000)] : []
  const indexed = demuxer !== 'aac' && demuxer !== 'mp3'
  try {
    const conversion = tool('ffmpeg', [
      ...QUIET, '-xerror', ...(indexed ? seek : []), ...input(demuxer, source),
      ...(!indexed ? seek : []), ...(partial ? ['-t', String(durationMs / 1000)] : []),
      '-map', '0:a:0', '-map_metadata', '-1',
      '-map_chapters', '-1', '-c:a', 'libmp3lame', '-ar', String(SAMPLE_RATE), '-ac', '2',
      '-b:a', String(BITRATE[2]), '-write_xing', '1', '-fs', String(outputLimit), '-f', 'mp3', output,
    ], directory, workSignal, ['ignore', 'ignore', 'ignore'], children)
    await conversion.done
    const { size } = await stat(output)
    const encoded = await probe('ffprobe', 'mp3', output, directory, workSignal, children)
    const actual = Math.round(Number(encoded.format?.duration) * 1000)
    const tolerance = partial ? 100 : Math.max(750, Math.min(3000, durationMs * 0.005))
    check(size > 0 && size < outputLimit && Math.abs(actual - durationMs) <= tolerance, 422,
      'The converted track did not preserve the original duration')
    return { output, size }
  } finally {
    stop.abort()
    await Promise.allSettled(children)
  }
}

const channelCount = (info) => (Number(info?.streams?.[0]?.channels) >= 2 ? 2 : 1)

async function assemble({ ffmpeg, dir, output, signal, children, sources, outputLimit, progress, metadata }) {
  const audio = join(dir, 'audio.mp4')
  const metadataPath = join(dir, 'metadata.txt')
  let pcmBytes = 0
  let bytesPerMs
  let channels
  let encoder
  let encoderExit
  let finishing = false
  const starts = []

  for await (const source of sources) {
    if (!encoder) {
      bytesPerMs = (SAMPLE_RATE * source.channels * 2) / 1000
      encoder = tool(
        ffmpeg,
        [
          ...QUIET,
          '-f',
          's16le',
          '-ar',
          String(SAMPLE_RATE),
          '-ac',
          String(source.channels),
          '-i',
          'pipe:0',
          '-c:a',
          'aac',
          '-b:a',
          String(BITRATE[source.channels]),
          '-fs',
          String(outputLimit),
          '-n',
          '-f',
          'mp4',
          'file:' + audio,
        ],
        dir,
        signal,
        ['pipe', 'ignore', 'ignore'],
        children,
      )
      encoderExit = encoder.done.then(() => {
        if (!finishing) throw new Error('Encoder exited')
      })
      encoderExit.catch(() => {})
      channels = source.channels
    }

    starts.push(pcmBytes / bytesPerMs)
    const before = pcmBytes
    const limitMs = Math.min(source.durationMs * 1.1 + MINUTE, MAX_DURATION_MS)
    const decoder = tool(
      ffmpeg,
      [
        ...QUIET,
        ...input(source.demuxer, source.path),
        '-map',
        '0:a:0',
        '-vn',
        '-sn',
        '-dn',
        '-ac',
        String(channels),
        '-ar',
        String(SAMPLE_RATE),
        '-t',
        (limitMs / 1000).toFixed(3),
        '-f',
        's16le',
        'pipe:1',
      ],
      dir,
      signal,
      ['ignore', 'pipe', 'ignore'],
      children,
    )
    for await (const chunk of decoder.child.stdout) {
      pcmBytes += chunk.length
      check(pcmBytes / bytesPerMs <= MAX_DURATION_MS * 1.05, 413, 'Audiobook is too long to export')
      progress?.(pcmBytes / bytesPerMs)
      if (!encoder.child.stdin.write(chunk)) await Promise.race([once(encoder.child.stdin, 'drain'), encoderExit])
    }
    await decoder.done
    check(pcmBytes > before, 422, FAILED)
  }

  finishing = true
  encoder.child.stdin.end()
  await encoder.done
  const totalMs = pcmBytes / bytesPerMs
  await writeFile(metadataPath, metadata(starts, totalMs), { flag: 'wx', mode: 0o600 })
  const finalize = tool(
    ffmpeg,
    [
      ...QUIET,
      ...input('mp4', audio),
      ...input('ffmetadata', metadataPath),
      '-map',
      '0:a',
      '-map_metadata',
      '1',
      '-map_chapters',
      '1',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      '-fs',
      String(outputLimit),
      '-n',
      '-f',
      'ipod',
      'file:' + output,
    ],
    dir,
    signal,
    ['ignore', 'ignore', 'ignore'],
    children,
  )
  await finalize.done
  await rm(audio)
  const { size } = await stat(output)
  check(size > 0 && size < outputLimit, 413, 'Audiobook is too large to export')
}

function ffmetadata({ title, artist, chapters, totalMs }) {
  const lines = [';FFMETADATA1']
  const field = (key, value) => lines.push(key + '=' + escape(value))
  field('title', title)
  field('album', title)
  if (artist) {
    field('artist', artist)
    field('album_artist', artist)
  }
  field('genre', 'Audiobook')
  const end = Math.floor(totalMs)
  const kept = []
  for (const c of chapters) {
    const start = Math.round(c.start)
    if (kept.length < MAX_CHAPTERS && start < end && start > (kept.at(-1)?.start ?? -1)) kept.push({ title: c.title, start })
  }
  kept.forEach((c, i) => {
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', 'START=' + c.start, 'END=' + (kept[i + 1]?.start ?? end))
    field('title', c.title)
  })
  return lines.join('\n') + '\n'
}

let assembling = Promise.resolve()

export function assembleDownloadedAudiobook(options) {
  const previous = assembling
  const run = (async () => {
    const signal = options?.signal
    signal?.throwIfAborted()
    await new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal?.addEventListener('abort', abort, { once: true })
      previous.then(() => {
        signal?.removeEventListener('abort', abort)
        resolve()
      })
    })
    return assembleDownloaded(options)
  })()
  assembling = Promise.all([previous, run.catch(() => {})])
  return run
}

async function assembleDownloaded({ directory, tracks, title, reviewed = false, signal: external }) {
  check(typeof directory === 'string' && isAbsolute(directory), 400, 'Invalid assembly directory')
  const root = resolve(directory)
  check((await stat(root).catch(() => undefined))?.isDirectory(), 400, 'Invalid assembly directory')
  check(Array.isArray(tracks) && tracks.length, 422, 'No audio tracks')
  check(tracks.length <= MAX_TRACKS, 413, 'Audiobook has too many tracks to export')
  const output = join(root, 'export.m4b')
  const existing = await lstat(output).catch((error) => (error.code === 'ENOENT' ? undefined : Promise.reject(error)))
  check(!existing, 409, 'Assembly output already exists')

  const stop = new AbortController()
  const deadline = AbortSignal.timeout(DEADLINE_MS)
  const signal = AbortSignal.any([stop.signal, deadline, ...(external ? [external] : [])])
  const children = new Set()
  let work
  try {
    let sourceBytes = 0
    for (const track of tracks) {
      check(track && typeof track === 'object' && ACQUIRED.has(track.format), 415, 'Audio format cannot be exported')
      check(typeof track.path === 'string' && isAbsolute(track.path) && !track.path.includes('\0'), 400)
      check(track.title == null || typeof track.title === 'string', 400)
      check(Number.isSafeInteger(track.sizeBytes) && track.sizeBytes > 0, 400)
      check(track.sizeBytes <= MAX_TRACK_BYTES, 413, 'Audiobook is too large to export')
      sourceBytes += track.sizeBytes
    }
    check(sourceBytes <= MAX_SOURCE_BYTES, 413, 'Audiobook is too large to export')

    const staged = []
    let declaredMs = 0
    for (const [index, track] of tracks.entries()) {
      const handle = await open(track.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const info = await handle.stat()
        check(info.isFile() && info.size === track.sizeBytes, 422, FAILED)
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0)
        check(bytesRead === 12 && HEADERS[track.format](buffer), 422, FAILED)
      } finally {
        await handle.close()
      }
      const demuxer = DEMUXERS[track.format]
      const info = await probe('ffprobe', demuxer, track.path, root, signal, children)
      let durationMs = Math.round(Number(info.format?.duration) * 1000)
      if (demuxer === 'aac' || (!durationMs && demuxer === 'flac')) durationMs = await packetDurationMs(track.path, demuxer, signal)
      check(Number.isSafeInteger(durationMs) && durationMs > 0, 422, 'Audio durations unavailable')
      declaredMs += durationMs
      check(declaredMs <= MAX_DURATION_MS, 413, 'Audiobook is too long to export')
      const name = clean(track.title) || 'Part ' + (index + 1)
      const embedded = (Array.isArray(info.chapters) ? info.chapters : [])
        .map((c) => ({ offset: Number(c.start_time) * 1000, title: clean(c.tags?.title) || name }))
        .filter((c) => Number.isFinite(c.offset) && c.offset >= 0 && c.offset < durationMs)
        .sort((a, b) => a.offset - b.offset)
      staged.push({
        demuxer,
        path: track.path,
        durationMs,
        channels: channelCount(info),
        tags: tagsOf(info),
        chapters: embedded.length > 1 ? embedded : [{ offset: 0, title: name }],
      })
    }

    const outputLimit = Math.ceil((declaredMs / 1000) * (BITRATE[2] / 8) * 1.1) + 16 * MiB
    const space = await statfs(root)
    check(space.bavail * space.bsize >= 2 * outputLimit + DISK_RESERVE_BYTES, 507, 'Not enough space to export this audiobook')
    const channels = Math.max(...staged.map((s) => s.channels))
    const agreed = (key) => {
      const values = new Set(staged.map((s) => s.tags[key]).filter(Boolean))
      const [value] = values
      return values.size === 1 ? value : undefined
    }

    work = await mkdtemp(join(root, '.assemble-'))
    await assemble({
      ffmpeg: 'ffmpeg',
      dir: work,
      output,
      signal,
      children,
      sources: staged.map((s) => ({ ...s, channels })),
      outputLimit,
      metadata: (starts, totalMs) =>
        ffmetadata({
          title: (!reviewed && agreed('album')) || clean(title) || 'Audiobook',
          artist: agreed('album_artist') || agreed('artist'),
          totalMs,
          chapters: staged.flatMap((s, i) => {
            const length = (starts[i + 1] ?? totalMs) - starts[i]
            return s.chapters.map((c) => ({ title: c.title, start: starts[i] + Math.min(c.offset, length) }))
          }),
        }),
    })
    return output
  } catch (error) {
    await rm(output, { force: true })
    if (external?.aborted) throw external.reason
    if (deadline.aborted) throw new HTTPError(504, 'Export took too long')
    throw error instanceof HTTPError ? error : new HTTPError(422, FAILED)
  } finally {
    stop.abort()
    await Promise.allSettled([...children])
    if (work) await rm(work, { recursive: true, force: true })
  }
}

function tagsOf(info) {
  const tags = {}
  for (const source of [info.streams?.[0]?.tags, info.format?.tags])
    for (const [key, value] of Object.entries(source ?? {})) {
      const name = key.toLowerCase()
      if (!tags[name]) tags[name] = clean(value) || undefined
    }
  return tags
}

export async function embedMp4Chapters(track, directory, index, chapters, durationMs, signal) {
  const lines = [';FFMETADATA1']
  for (const [i, chapter] of chapters.entries()) {
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', 'START=' + chapter.startMs,
      'END=' + (chapters[i + 1]?.startMs ?? durationMs), 'title=' + chapter.title.replace(/[\\=;#]/g, '\\$&'))
  }
  const legacy = chapters.length <= 255 && chapters.every(c => Buffer.byteLength(c.title) <= 255)
  const deadline = AbortSignal.timeout(Math.min(1800000, 60000 + Math.ceil(track.bytes / 5000)))
  const { child, done } = tool('ffmpeg', [
    ...QUIET, '-xerror', ...input('mp4', track.path),
    '-protocol_whitelist', 'pipe', '-f', 'ffmetadata', '-i', 'pipe:0',
    '-map', '0:a:0', '-map_metadata:g', '1:g', '-map_chapters', '1', '-c:a', 'copy',
    '-movflags', legacy ? '+faststart' : '+faststart+disable_chpl', '-n', '-f', 'mp4', 'file:edition-' + index,
  ], directory, AbortSignal.any([signal, deadline]), ['pipe', 'ignore', 'ignore'])
  child.stdin.end(lines.join('\n') + '\n')
  try {
    await done
  } catch (error) {
    signal.throwIfAborted()
    check(!deadline.aborted, 504, 'Writing chapters timed out. Check available space and storage speed.')
    check(error.code !== 'ENOENT', 503, 'Install FFmpeg to write audiobook chapters')
    check(false, 422, 'Could not write the chapter track. No files were changed.')
  }
}
