import { constants, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { HTTPError } from '../vendor/club/http.mjs'
import { compatibleTrackLimits, encodeCompatibleMp3, stageCompatibleTrack } from './audio-export.mjs'
import { check, digest, integer } from './common.mjs'

const cacheBytes = 2 * 1024 ** 3
const cacheTracks = 24
const windowMs = 120000
const windowBytes = 2 * 1024 ** 2
const idleMs = 60000
const deadlineMs = 30 * 60000
const filenamePattern = /^[a-f0-9]{64}\.mp3$/

function trackKey(bookId, asset) {
  return digest(JSON.stringify(['mp3-v1', bookId, asset.fileId, asset.assetId])) + '.mp3'
}

export function compatibleAudio(directory, { capacity = cacheBytes, abandonAfter = idleMs } = {}) {
  const root = resolve(directory)
  const scratch = join(root, '.preparing')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  rmSync(scratch, { recursive: true, force: true })
  const cache = new Map()
  for (const name of readdirSync(root)) {
    if (!filenamePattern.test(name)) continue
    const info = lstatSync(join(root, name))
    if (info.isFile() && info.size > 0)
      cache.set(name, { bytes: info.size, used: info.mtimeMs, readers: 0 })
  }

  function makeRoom(needed, pending) {
    let bytes = [...cache.values()].reduce((sum, file) => sum + file.bytes, 0)
    for (const [name, entry] of [...cache].sort((a, b) => a[1].used - b[1].used)) {
      if (bytes + needed <= capacity && cache.size + pending <= cacheTracks) break
      if (entry.readers) continue
      rmSync(join(root, name), { force: true })
      bytes -= entry.bytes
      cache.delete(name)
    }
    check(bytes + needed <= capacity && cache.size + pending <= cacheTracks, 507,
      'The compatible audio cache is full')
  }
  makeRoom(0, 0)

  let job
  let failed
  let closed = false

  function keepActive(current) {
    clearTimeout(current.idle)
    current.idle = setTimeout(() => current.stop.abort(), abandonAfter)
    current.idle.unref()
  }

  async function prepare(current, client, bookId, asset, limits) {
    const deadline = AbortSignal.timeout(deadlineMs)
    const signal = AbortSignal.any([current.stop.signal, deadline])
    try {
      await mkdir(scratch, { mode: 0o700 })
      const path = 'audiobooks/' + bookId + '/stream?bookType=AUDIOBOOK' +
        (asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex)
      const source = await stageCompatibleTrack({ client, path, directory: scratch, signal, limits })
      current.source = { directory: scratch, source, demuxer: limits.demuxer, signal }
      const { output, size } = await encodeCompatibleMp3({
        ...current.source, durationMs: asset.durationMs, outputLimit: limits.outputLimit,
      })
      signal.throwIfAborted()
      makeRoom(size, 1)
      renameSync(output, join(root, current.key))
      cache.set(current.key, { bytes: size, used: Date.now(), readers: 0 })
    } catch (error) {
      if (!current.stop.signal.aborted) failed = {
        key: current.key,
        time: Date.now(),
        error: deadline.aborted ? new HTTPError(504, 'Preparing this track timed out')
          : error instanceof HTTPError ? error : new HTTPError(422, 'This audio track could not be converted'),
      }
    } finally {
      clearTimeout(current.idle)
      current.stop.abort()
      await current.pending?.catch(() => {})
      try {
        await rm(scratch, { recursive: true, force: true })
      } finally {
        job = undefined
      }
    }
  }

  function status(client, bookId, asset, start) {
    check(!closed, 503)
    const key = trackKey(bookId, asset)
    const preparing = asset.durationMs > windowMs ? { state: 'preparing', windowMs } : { state: 'preparing' }
    const ready = cache.get(key)
    if (ready) {
      ready.used = Date.now()
      return { state: 'ready' }
    }
    if (job?.key === key) {
      check(!job.stop.signal.aborted, 429, 'Preparing this track was interrupted. Try playing it again.')
      keepActive(job)
      return preparing
    }
    if (!start) {
      if (failed?.key === key && Date.now() - failed.time < idleMs) throw failed.error
      check(false, 404, 'This track has no conversion in progress')
    }
    check(!job, 429, 'The server is preparing another track. Try playing this track again shortly.')
    const limits = compatibleTrackLimits(asset)
    check(limits.outputLimit <= capacity, 413, 'This track is too large for the compatible audio cache')
    if (failed?.key === key) failed = undefined
    job = { key, stop: new AbortController() }
    keepActive(job)
    job.finished = prepare(job, client, bookId, asset, limits)
    job.finished.catch((error) => console.error('Could not clean up compatible audio', error.code ?? error.name))
    return preparing
  }

  async function renderWindow(current, startMs, durationMs) {
    const signal = AbortSignal.any([current.source.signal, AbortSignal.timeout(15000)])
    const { output } = await encodeCompatibleMp3({ ...current.source, startMs, durationMs, outputLimit: windowBytes, signal })
    const data = await readFile(output, { signal })
    current.recent = { startMs, data }
    return data
  }

  async function playbackWindow(bookId, asset, startMs) {
    integer(startMs, 0, asset.durationMs - 1)
    check(startMs % 60000 === 0 && asset.durationMs > windowMs)
    const key = trackKey(bookId, asset)
    check(!closed, 503)
    if (cache.has(key)) return { state: 'ready' }
    const current = job
    check(current?.key === key && !current.stop.signal.aborted, 404, 'No active conversion')
    keepActive(current)
    if (!current.source) return { state: 'preparing' }
    if (current.recent?.startMs === startMs) return { data: current.recent.data }
    if (current.pending) check(current.startMs === startMs, 429, 'Preparing another section')
    else {
      current.startMs = startMs
      const durationMs = Math.min(windowMs, asset.durationMs - startMs)
      current.pending = renderWindow(current, startMs, durationMs)
        .finally(() => rm(join(scratch, 'window.mp3'), { force: true }))
        .finally(() => { current.pending = null })
    }
    try {
      const data = await current.pending
      check(!current.stop.signal.aborted || cache.has(key), 422)
      return { data }
    } catch {
      if (cache.has(key)) return { state: 'ready' }
      throw new HTTPError(422, 'This section could not be prepared')
    }
  }

  async function serve(req, res, bookId, asset) {
    const key = trackKey(bookId, asset)
    const cached = cache.get(key)
    check(cached, 404, 'This track has no compatible audio prepared')
    cached.readers++
    cached.used = Date.now()
    let handle
    try {
      handle = await open(join(root, key), constants.O_RDONLY | constants.O_NOFOLLOW).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!handle || (await handle.stat()).size !== cached.bytes) {
        cache.delete(key)
        check(false, 404, 'This track has no compatible audio prepared')
      }
      const { bytes } = cached
      const range = req.headers.range
      let start = 0
      let end = bytes - 1
      if (range) {
        const match = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/.exec(range)
        if (match) {
          const [, from, to, suffix] = match
          if (from) {
            start = Number(from)
            if (to) end = Math.min(end, Number(to))
          } else start = Math.max(0, bytes - Number(suffix))
        }
        if (!match || start > end) return res.writeHead(416, { 'Content-Range': 'bytes */' + bytes }).end()
        res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes}`)
      }
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
      res.setHeader('Content-Type', 'audio/mpeg')
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Length', end - start + 1)
      res.writeHead(range ? 206 : 200)
      if (req.method === 'HEAD') res.end()
      else await pipeline(handle.createReadStream({ start, end, autoClose: false }), res)
    } finally {
      cached.readers--
      await handle?.close()
    }
  }

  async function close() {
    closed = true
    job?.stop.abort()
    await job?.finished
  }

  return { status, playbackWindow, serve, close }
}
