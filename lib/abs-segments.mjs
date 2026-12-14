import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, rm, stat, statfs } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { HTTPError } from '../vendor/club/http.mjs'
import { compatibleTrackLimits, stageCompatibleTrack } from './audio-export.mjs'
import { check, digest, integer } from './common.mjs'

const MiB = 1024 * 1024
const GiB = 1024 * MiB
const SEGMENT_MS = 12000
const CAPACITY_BYTES = 8 * GiB
const indexOverhead = 64 * MiB
const DISK_RESERVE_BYTES = 512 * MiB
const MAX_ASSETS = 16
const MAX_PENDING = 32
const RENDERS = 2
const RENDER_QUEUE = 16
const RENDER_WAIT_MS = 20000
const RENDER_MS = 20000
const STAGES = 2
const STAGE_QUEUE = 8
const STAGE_WAIT_MS = 5 * 60000
const STAGE_MS = 30 * 60000
const IDLE_MS = 15 * 60000
const SWEEP_MS = 60000
const KEY = /^stage-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const BUSY = 'The server is busy preparing audio. Try again shortly.'
const UNAVAILABLE = 'Audio segments are unavailable'

const QUIET = ['-nostdin', '-hide_banner', '-loglevel', 'error']
const input = demuxer => [
  '-protocol_whitelist', 'file', '-f', demuxer,
  ...(demuxer === 'mp4' ? ['-enable_drefs', '0', '-ignore_chapters', '1'] : []),
]
const audioOnly = ['-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1']

export function absSegments(directory) {
  check(typeof directory === 'string' && directory, 500, UNAVAILABLE)
  const root = resolve(directory)
  if (existsSync(root)) {
    check(lstatSync(root).isDirectory(), 500, UNAVAILABLE)
    for (const name of readdirSync(root))
      if (KEY.test(name) && lstatSync(join(root, name)).isDirectory()) rmSync(join(root, name), { recursive: true, force: true })
  }

  const entries = new Map()
  const pending = new Map()
  const retiring = new Set()
  const stages = limiter(STAGES, STAGE_QUEUE, STAGE_WAIT_MS)
  const renders = limiter(RENDERS, RENDER_QUEUE, RENDER_WAIT_MS)
  let closed = false
  const timer = setInterval(sweep, SWEEP_MS)
  timer.unref()

  const occupied = () => [...entries.values()].reduce((sum, e) => sum + (e.source ? e.bytes : e.reserved), 0)
  const idle = (entry) => entry.source && !entry.active

  function discard(entry) {
    if (entries.get(entry.key) !== entry) return
    entries.delete(entry.key)
    entry.stop.abort()
    const settled = Promise.allSettled([entry.ready, ...entry.jobs])
      .then(() => rm(entry.dir, { recursive: true, force: true }))
      .catch((error) => console.error('Could not remove audio segment input', error.code ?? error.name))
      .finally(() => retiring.delete(settled))
    retiring.add(settled)
  }

  function sweep() {
    const now = Date.now()
    for (const entry of entries.values()) if (idle(entry) && now - entry.used > IDLE_MS) discard(entry)
  }

  function makeRoom(needed) {
    let bytes = occupied()
    for (const entry of [...entries.values()].filter(idle).sort((a, b) => a.used - b.used)) {
      if (bytes + needed <= CAPACITY_BYTES && entries.size < MAX_ASSETS) break
      bytes -= entry.bytes
      discard(entry)
    }
    check(bytes + needed <= CAPACITY_BYTES && entries.size < MAX_ASSETS, 507, 'The streaming cache is full. Try again shortly.')
  }

  function acquire(key, client, bookId, asset, limits) {
    let entry = entries.get(key)
    if (!entry) {
      // Raw MP3/ADTS are remuxed into MP4 so seeks use a sample index instead of bitrate guesses.
      const reserved = indexed(limits.demuxer) ? limits.sourceLimit : 2 * limits.sourceLimit + indexOverhead
      check(reserved <= CAPACITY_BYTES, 413, 'This track is too large to stream')
      makeRoom(reserved)
      entry = { key, dir: join(root, 'stage-' + randomUUID()), reserved, bytes: 0, active: 0, used: Date.now(), jobs: new Set(), stop: new AbortController() }
      entries.set(key, entry)
      entry.ready = stages(() => stage(entry, client, bookId, asset, limits))
      entry.ready.catch(() => discard(entry))
    }
    entry.active++
    entry.used = Date.now()
    return entry
  }

  async function stage(entry, client, bookId, asset, limits) {
    const deadline = AbortSignal.timeout(STAGE_MS)
    const signal = AbortSignal.any([entry.stop.signal, deadline])
    try {
      signal.throwIfAborted()
      await mkdir(entry.dir, { recursive: true, mode: 0o700 })
      const path = 'audiobooks/' + bookId + '/stream?bookType=AUDIOBOOK' +
        (asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex)
      let source = await stageCompatibleTrack({ client, path, directory: entry.dir, signal, limits })
      let demuxer = limits.demuxer
      if (!indexed(demuxer)) {
        const { size } = await stat(source)
        const space = await statfs(entry.dir)
        check(space.bavail * space.bsize >= size + indexOverhead + DISK_RESERVE_BYTES, 507, 'Not enough space to prepare this track')
        const output = join(entry.dir, 'indexed.mp4')
        const ceiling = size + indexOverhead
        await ffmpeg([
          ...QUIET, ...input(demuxer), '-i', 'file:' + source, ...audioOnly,
          // Low-sample-rate MP3 needs relaxed MP4 compliance for the private seek index.
          '-c:a', 'copy', '-strict', '-1', '-fs', String(ceiling), '-n', '-f', 'mp4', 'file:' + output,
        ], entry.dir, AbortSignal.any([signal, AbortSignal.timeout(60000 + Math.ceil(size / 5000))]))
        check((await stat(output)).size < ceiling, 413, 'This track is too large to stream')
        await rm(source)
        source = output
        demuxer = 'mp4'
      }
      const { size } = await stat(source)
      signal.throwIfAborted()
      Object.assign(entry, { source, demuxer, bytes: size, used: Date.now() })
    } catch (error) {
      throw failure(error, entry.stop.signal, deadline, 'This track could not be prepared for streaming')
    }
  }

  async function encode(entry, startSeconds, durationMs, samples, offset, bitrate) {
    check(!closed && !entry.stop.signal.aborted, 503, UNAVAILABLE)
    const deadline = AbortSignal.timeout(RENDER_MS)
    const limit = durationMs * 36 + 64 * 1024
    // Decode a short lead-in to refill the MP3 bit reservoir before a seek.
    const lead = Math.min(startSeconds, 1)
    try {
      const data = await ffmpeg([
        ...QUIET, ...input(entry.demuxer), '-ss', (startSeconds - lead).toFixed(6), '-i', 'file:' + entry.source,
        ...audioOnly, '-af', `atrim=start=${lead.toFixed(6)},aresample=48000,apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=PTS-STARTPTS`,
        '-c:a', 'aac', '-profile:a', 'aac_low', '-ar', '48000', '-ac', '2', '-b:a', bitrate + 'k',
        // Drop the AAC encoder's priming packet and preserve a continuous transport timestamp.
        '-bsf:a', "noise=drop='eq(n,0)'", '-output_ts_offset', offset.toFixed(6), '-mpegts_copyts', '1', '-muxdelay', '0.4',
        '-fflags', '+bitexact', '-f', 'mpegts', 'pipe:1',
      ], entry.dir, AbortSignal.any([entry.stop.signal, deadline]), limit)
      check(data.length && data.length % 188 === 0, 422, 'This section could not be prepared')
      return data
    } catch (error) {
      const reported = failure(error, entry.stop.signal, deadline, 'This section could not be prepared')
      if (reported.status === 422) await stat(entry.source).catch(() => discard(entry))
      throw reported
    }
  }

  async function produce(key, client, bookId, asset, limits, durationMs, samples, offset, bitrate) {
    const entry = acquire(key, client, bookId, asset, limits)
    try {
      await entry.ready
      const startSeconds = Math.max(0, offset - asset.startMs / 1000)
      const job = renders(() => encode(entry, startSeconds, durationMs, samples, offset, bitrate))
      entry.jobs.add(job)
      try {
        return await job
      } finally {
        entry.jobs.delete(job)
      }
    } finally {
      entry.active--
      entry.used = Date.now()
    }
  }

  async function render(client, bookId, asset, startMs, durationMs, samples, offset, bitrate = 128) {
    check([64, 96, 128].includes(bitrate))
    check(!closed, 503, UNAVAILABLE)
    integer(bookId)
    check(asset && typeof asset === 'object', 400)
    const limits = compatibleTrackLimits(asset)
    integer(startMs, 0, asset.durationMs - 1)
    integer(durationMs, 1, SEGMENT_MS)
    const key = digest(JSON.stringify(['abs-segments-v1', bookId, asset.fileId ?? null, asset.assetId ?? null,
      asset.trackIndex ?? null, asset.format, asset.sizeBytes ?? null, asset.durationMs]))
    const id = key + ':' + asset.startMs + ':' + offset + ':' + samples + ':' + bitrate
    let job = pending.get(id)
    if (!job) {
      check(pending.size < MAX_PENDING, 429, BUSY)
      job = produce(key, client, bookId, asset, limits, durationMs, samples, offset, bitrate).finally(() => pending.delete(id))
      pending.set(id, job)
    }
    return job
  }

  async function close() {
    closed = true
    clearInterval(timer)
    for (const entry of entries.values()) discard(entry)
    await Promise.allSettled([...pending.values()])
    await Promise.all(retiring)
  }

  function limiter(max, waiting, waitMs) {
    const queue = []
    let running = 0

    function release() {
      const next = queue.shift()
      if (next) {
        clearTimeout(next.timer)
        next.resolve()
      } else running--
    }

    return async function run(task) {
      if (running < max) running++
      else {
        check(queue.length < waiting, 429, BUSY)
        await new Promise((resolve, reject) => {
          const ticket = { resolve }
          ticket.timer = setTimeout(() => {
            queue.splice(queue.indexOf(ticket), 1)
            reject(new HTTPError(503, BUSY))
          }, waitMs)
          ticket.timer.unref()
          queue.push(ticket)
        })
      }
      try {
        check(!closed, 503, UNAVAILABLE)
        return await task()
      } finally {
        release()
      }
    }
  }

  return { render, close }
}

const indexed = (demuxer) => demuxer !== 'mp3' && demuxer !== 'aac'

function failure(error, stopped, deadline, message) {
  if (stopped.aborted) return new HTTPError(503, UNAVAILABLE)
  if (deadline.aborted) return new HTTPError(504, 'Preparing audio timed out')
  if (error instanceof HTTPError) return error
  if (error?.code === 'ENOENT' && error.syscall?.startsWith('spawn')) return new HTTPError(503, 'Install FFmpeg to stream this audio')
  return new HTTPError(422, message)
}

function ffmpeg(args, cwd, signal, capture) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      cwd,
      env: { PATH: process.env.PATH ?? '' },
      stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'],
      signal,
      killSignal: 'SIGKILL',
      windowsHide: true,
    })
    const chunks = []
    let bytes = 0
    let error
    child.once('error', (e) => { error ??= e })
    child.stdout?.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes <= capture) chunks.push(chunk)
      else if (!error) {
        error = new HTTPError(502, 'This section exceeded its size limit')
        child.kill('SIGKILL')
      }
    })
    child.once('close', (code) => {
      if (error || code !== 0) reject(error ?? new Error('ffmpeg exited'))
      else resolve(capture ? Buffer.concat(chunks, bytes) : undefined)
    })
  })
}
