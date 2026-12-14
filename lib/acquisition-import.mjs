import { constants, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rename, rm, statfs } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import { MAX_TRACKS, MAX_TRACK_BYTES, MAX_SOURCE_BYTES } from './audio-export.mjs'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, integer } from './common.mjs'
import { scanLibrary } from './management.mjs'
import { extractArchiveBook, maxArchiveBookBytes, withBookArchive } from './acquisition-archive.mjs'
import { audioInfo, discFolder } from './local-audio.mjs'
import { unfinishedTrack } from './local-formats.mjs'
import { taggedTracks } from './tagged-tracks.mjs'

const SAMPLE = 4096
const CHUNK = 256 * 1024
const MIN_BYTES = 64
const MAX_LISTED = 1000
const MAX_ENTRIES = 2000
const MAX_DEPTH = 4
const PAGE_SIZE = 50
const MAX_PAGES = 4
const MAX_VERIFY = 8
// Tolerates clock skew between Enve and Grimmory when bounding the recent-book search.
const SKEW_MS = 10 * 60000
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (constants.O_NOCTTY ?? 0)

const KINDS = {
  ebook: { epub: 'EPUB', pdf: 'PDF', cbz: 'CBX', cbr: 'CBX', cb7: 'CBX', mobi: 'MOBI', azw3: 'AZW3', azw: 'AZW3', fb2: 'FB2' },
  audiobook: { m4b: 'AUDIOBOOK', m4a: 'AUDIOBOOK', mp3: 'AUDIOBOOK', opus: 'AUDIOBOOK' },
}
const AUDIO_TRACKS = new Set([...Object.keys(KINDS.audiobook), 'aac', 'flac', 'ogg', 'wav'])
const TYPES = { ...KINDS.ebook, ...Object.fromEntries([...AUDIO_TRACKS].map(format => [format, 'AUDIOBOOK'])) }
const ASSEMBLY_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const MAX_REVIEW_FILES = 200
const MAX_REVIEW_ZIPS = 8
const ARCHIVES = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz', 'lzma', 'cab', 'iso'])
const UNSAFE = /[\u0000-\u001f\u007f-\u009f"/\\‎‏‪-‮⁦-⁩﻿]/gu
const SIGNATURES = {
  epub: (b) => zip(b),
  cbz: (b) => zip(b),
  cbr: (b) => b.subarray(0, 6).equals(Buffer.from('Rar!\x1a\x07', 'latin1')),
  cb7: (b) => b.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])),
  pdf: (b) => b.includes('%PDF-'),
  mobi: (b) => b.toString('latin1', 60, 68) === 'BOOKMOBI',
  azw: (b) => b.toString('latin1', 60, 68) === 'BOOKMOBI',
  azw3: (b) => b.toString('latin1', 60, 68) === 'BOOKMOBI',
  fb2: (b) => /^(?:﻿)?\s*<(?:\?xml|FictionBook)/.test(b.toString('utf8', 0, 256)),
  m4b: (b) => b.toString('latin1', 4, 8) === 'ftyp',
  m4a: (b) => b.toString('latin1', 4, 8) === 'ftyp',
  mp3: (b) => b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  aac: (b) => b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0),
  flac: (b) => b.toString('latin1', 0, 3) === 'ID3' || b.toString('latin1', 0, 4) === 'fLaC',
  ogg: (b) => b.toString('latin1', 0, 4) === 'OggS',
  opus: (b) => b.toString('latin1', 0, 4) === 'OggS',
  wav: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE',
}
const zip = (b) => b.readUInt32BE(0) === 0x504b0304
const fileStamp = (stat) => JSON.stringify([stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs])

function fail(status, message, code, terminal) {
  return Object.assign(new HTTPError(status, message, code), { terminal })
}
const manual = (message, code) => fail(422, message, code, true)
const unavailable = () => fail(503, 'The completed download is not readable yet', 'source_unavailable', false)
const unsafe = () => manual('The download contains a link or special file', 'unsafe_entry')
const changed = () => fail(409, 'The completed download changed after it was checked', 'source_changed', true)

function absolute(value) {
  if (
    typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value) ||
    (posix.normalize(value) !== value && posix.normalize(value) + '/' !== value)
  )
    throw manual('The downloader reported an invalid location', 'invalid_path')
  return value.length > 1 ? value.replace(/\/$/, '') : value
}

function segments(prefix, path) {
  const relative = prefix === '/' ? path.slice(1) : path.startsWith(prefix + '/') ? path.slice(prefix.length + 1) : ''
  const parts = relative.split('/')
  if (!relative || parts.some((part) => !part || part === '.' || part === '..' || Buffer.byteLength(part) > 255))
    throw manual('The download is outside the mapped folder', 'outside_root')
  return parts
}

async function guard(run) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof HTTPError) throw error
    if (error?.code === 'ELOOP' || error?.code === 'EMLINK') throw unsafe()
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw fail(409, 'The completed download is missing', 'source_missing', false)
    throw unavailable()
  }
}

async function canonicalRoot(localRoot) {
  const configured = absolute(localRoot)
  return guard(async () => {
    const root = await realpath(configured)
    check((await lstat(root)).isDirectory(), 503, 'The completed download folder is unavailable')
    return root
  })
}

async function directories(root, parts) {
  let path = root
  for (const part of parts) {
    path += '/' + part
    const stat = await lstat(path)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw unsafe()
  }
}

// Opens without following links, then proves the validated path still names the opened inode.
async function openConfined(root, parts) {
  return guard(async () => {
    await directories(root, parts.slice(0, -1))
    const path = root + '/' + parts.join('/')
    const handle = await open(path, OPEN_FLAGS)
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw unsafe()
      await directories(root, parts.slice(0, -1))
      const named = await lstat(path)
      if (named.isSymbolicLink() || named.dev !== stat.dev || named.ino !== stat.ino || (await realpath(path)) !== path)
        throw unsafe()
      return { handle, stat, path }
    } catch (error) {
      await handle.close()
      throw error
    }
  })
}

function extension(name) {
  return /\.([^.]+)$/.exec(name)?.[1].toLowerCase()
}

function classify(name, kind) {
  const ext = extension(name)
  if (name.startsWith('.') || !ext) return 'ignore'
  if (/(?:^|[^a-z])sample(?:[^a-z]|$)/i.test(name.slice(0, -ext.length - 1))) return 'ignore'
  if (Object.hasOwn(KINDS[kind], ext) || (kind === 'audiobook' && AUDIO_TRACKS.has(ext))) return 'book'
  if (ARCHIVES.has(ext) || /^r\d\d$/.test(ext)) return 'archive'
  return 'ignore'
}

async function listDirectory(root, parts) {
  return guard(async () => {
    await directories(root, parts.slice(0, -1))
    const top = await lstat(root + '/' + parts.join('/'))
    if (top.isSymbolicLink()) throw unsafe()
    if (top.isFile()) return [{ parts }]
    if (!top.isDirectory()) throw unsafe()
    await directories(root, parts)
    const found = []
    const queue = [{ parts, depth: 0 }]
    let seen = 0
    while (queue.length) {
      const folder = queue.shift()
      await directories(root, folder.parts)
      const dir = await opendir(root + '/' + folder.parts.join('/'))
      try {
        for await (const entry of dir) {
          if (++seen > MAX_ENTRIES) throw manual('The download has too many files to inspect', 'too_many_entries')
          const child = [...folder.parts, entry.name]
          if (entry.isDirectory()) {
            if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue
            if (folder.depth + 1 > MAX_DEPTH) throw manual('The download is nested too deeply to inspect', 'too_many_entries')
            queue.push({ parts: child, depth: folder.depth + 1 })
          } else if (entry.isFile()) found.push({ parts: child })
          else throw unsafe()
        }
      } finally {
        await dir.close().catch(() => {})
      }
    }
    return found
  })
}

function listFiles(prefix, files) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_LISTED)
    throw manual('The downloader reported an unusable file list', 'invalid_status')
  return files.map((file) => {
    if (!file || typeof file !== 'object') throw manual('The downloader reported an unusable file list', 'invalid_status')
    if (file.bytes !== undefined && !(Number.isSafeInteger(file.bytes) && file.bytes >= 0))
      throw manual('The downloader reported an unusable file list', 'invalid_status')
    return { parts: segments(prefix, absolute(file.path)), bytes: file.bytes }
  })
}

function sharedDepth(files) {
  let shared = 0
  while (files.every(({ parts }) => shared < parts.length - 1 && parts[shared] === files[0].parts[shared])) shared++
  return shared
}

async function completedFiles(downloader, status) {
  const prefix = absolute(downloader.pathPrefix)
  const root = await canonicalRoot(downloader.localRoot)
  if (status.files !== undefined) {
    const files = listFiles(prefix, status.files)
    return { root, files, depth: sharedDepth(files) }
  }
  if (status.directory !== undefined) {
    const parts = segments(prefix, absolute(status.directory))
    return { root, files: await listDirectory(root, parts), depth: parts.length }
  }
  throw manual('The downloader reported no files', 'invalid_status')
}

function windows(size) {
  return [...new Set([0, Math.max(0, Math.floor((size - SAMPLE) / 2)), Math.max(0, size - SAMPLE)])].map((start) => ({
    start,
    end: Math.min(start + SAMPLE, size),
  }))
}

function digest(size, samples) {
  const hash = createHash('sha256').update('enve-acquisition-v1\0' + size)
  for (const { start, bytes } of samples) hash.update('\0' + start + ':').update(bytes)
  return 'sha256:' + hash.digest('hex')
}

async function sampleFile(handle, size) {
  const samples = []
  for (const { start, end } of windows(size)) {
    const bytes = Buffer.alloc(end - start)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, start)
    if (bytesRead !== bytes.length) throw changed()
    samples.push({ start, bytes })
  }
  return digest(size, samples)
}

function uploadName(name) {
  const ext = extension(name)
  let stem = name.normalize('NFC').toWellFormed().slice(0, -ext.length - 1).replace(UNSAFE, '_').trim().replace(/^\.+|\.+$/g, '')
  while (Buffer.byteLength(stem) > 230) stem = [...stem].slice(0, -1).join('')
  return (stem.trim() || 'Book') + '.' + ext
}

function validRecord(record) {
  check(record && typeof record === 'object', 400)
  const { path, root, filename, bytes, format, fingerprint } = record
  check(
    typeof root === 'string' && root.startsWith('/') && typeof path === 'string' && path.startsWith(root + '/') &&
      typeof filename === 'string' && Number.isSafeInteger(bytes) && bytes >= MIN_BYTES &&
      Object.hasOwn(TYPES, format) && extension(filename) === format && /^sha256:[0-9a-f]{64}$/.test(fingerprint),
    400,
  )
  return record
}

export function orderedTracks(files) {
  check(files.length <= MAX_TRACKS, 413, 'The audiobook has too many tracks')
  const invalid = (numbered = false) => Object.assign(
    manual('The track order is unclear. Use consecutive track numbers and numbered disc folders', 'audio_order'), { numbered },
  )
  const shared = sharedDepth(files)
  const ordered = files.map((entry) => {
    const parts = entry.parts.slice(shared)
    const name = parts.at(-1)
    const format = extension(name)
    if (!AUDIO_TRACKS.has(format)) throw manual('This audiobook bundle has an unsupported track format', 'audio_track_format')
    const folder = parts.length === 2 ? /^(?:disc|disk|cd|part)[ ._-]*(\d{1,3})$/i.exec(parts[0]) : null
    if (parts.length > 2 || (parts.length === 2 && !folder)) throw invalid()
    const stem = name.slice(0, -format.length - 1).normalize('NFC')
    const inline = !folder && /^(\d{1,3})[-.](\d{1,4})(?:[ ._–-]+(.*)|$)/u.exec(stem)
    const prefix = /^(?:(?:track|chapter|part)[ ._-]*)?(\d{1,4})(?:[ ._–-]+(.*)|$)/iu.exec(stem)
    const suffix = /^(.+?)[ _–-]+(\d{1,4})$/u.exec(stem)
    if (!inline && !prefix && !suffix) throw invalid()
    const disc = Number(folder?.[1] ?? (inline ? inline[1] : 1))
    const track = Number(inline ? inline[2] : prefix?.[1] ?? suffix[2])
    const title = (inline ? inline[3] : prefix?.[2])?.trim() || 'Track ' + track
    return { ...entry, format, disc, track, title, series: !inline && !prefix ? suffix[1].trim().toLowerCase() : undefined }
  }).sort((a, b) => a.disc - b.disc || a.track - b.track)
  const series = new Set(ordered.map((item) => item.series))
  if (series.size > 1) throw invalid()
  if (ordered[0].disc !== 1 || ordered[0].track > 1) throw invalid(true)
  const formats = new Set(ordered.map(({ format }) => format))
  if (formats.has('m4b') && formats.size > 1) throw invalid()
  for (const [i, { disc, track }] of ordered.entries()) {
    if (!i) continue
    const previous = ordered[i - 1]
    if (disc === previous.disc ? track !== previous.track + 1
      : disc !== previous.disc + 1 || (track > 1 && track !== previous.track + 1)) throw invalid(true)
  }
  return ordered
}

async function taggedOrder(root, files, signal, unclear) {
  const shared = sharedDepth(files)
  const discs = files.map(({ parts }) => parts.length - shared === 2 ? discFolder.exec(parts[shared]) : null)
  if (!files.every(({ parts }) => parts.length - shared === 1) && !discs.every(Boolean)) throw unclear
  const formats = new Set(files.map(({ parts }) => extension(parts.at(-1))))
  if (formats.has('m4b') && formats.size > 1) throw unclear
  const tags = []
  for (const [i, { parts, bytes }] of files.entries()) {
    signal?.throwIfAborted()
    const { handle, stat } = await openConfined(root, parts)
    try {
      if (bytes !== undefined && bytes !== stat.size) throw fail(409, 'The download is still being written', 'source_incomplete', false)
      let info
      try {
        info = await audioInfo(handle, signal, false)
      } catch (error) {
        if (error.code === 'incomplete_audio') throw manual(error.message, error.code)
        throw error.status === 422 ? unclear : error
      }
      if (fileStamp(await guard(() => handle.stat())) !== fileStamp(stat)) throw changed()
      const { album, metadata: { authors }, trackNumber, discNumber, trackTotal, discTotal } = info
      if (!album || album.length > 500 || authors.some((name) => name.length > 500)) throw unclear
      tags.push({ album, authors, trackNumber, discNumber, trackTotal, discTotal,
        folderDisc: discs[i] ? Number(discs[i][1]) : undefined, stamp: fileStamp(stat) })
    } finally {
      await handle.close()
    }
  }
  let order
  try {
    order = taggedTracks(tags)
  } catch (error) {
    if (error.code !== 'incomplete_audio') throw error
    throw manual(error.message, error.code)
  }
  if (!order) throw unclear
  return order.map(({ index, disc, track }, position) => {
    const entry = files[index]
    const name = entry.parts.at(-1)
    const format = extension(name)
    const title = name.slice(0, -format.length - 1).normalize('NFC').trim() || 'Track ' + (position + 1)
    return { ...entry, format, disc, track, title, stamp: tags[index].stamp }
  })
}

async function inspectFile(root, parts, reported, review = false) {
  const format = extension(parts.at(-1))
  const { handle, stat, path } = await openConfined(root, parts)
  try {
    if (reported !== undefined && reported !== stat.size)
      throw fail(409, 'The download is still being written', 'source_incomplete', false)
    if (stat.size < MIN_BYTES) throw manual('The downloaded file is too small to be a book', 'invalid_file')
    const head = Buffer.alloc(Math.min(1024, stat.size))
    await guard(() => handle.read(head, 0, head.length, 0))
    if (!(format === 'zip' ? zip : SIGNATURES[format])(head))
      throw manual('The downloaded file does not match its type', 'signature_mismatch')
    const fingerprint = await guard(() => sampleFile(handle, stat.size))
    return { path, root, filename: uploadName(parts.at(-1)), bytes: stat.size, format, fingerprint,
      ...(review && { stamp: fileStamp(stat) }) }
  } finally {
    await handle.close()
  }
}

async function openVerified({ path, root, bytes, fingerprint, stamp }) {
  if ((await canonicalRoot(root)) !== root) throw unavailable()
  const { handle, stat } = await openConfined(root, path.slice(root.length + 1).split('/'))
  try {
    if (stat.size !== bytes || (stamp && fileStamp(stat) !== stamp) ||
        (await guard(() => sampleFile(handle, bytes))) !== fingerprint) throw changed()
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function* verifiedContents(handle, { bytes, fingerprint, stamp }, checksum) {
  const spans = windows(bytes).map((span) => ({ ...span, bytes: Buffer.alloc(span.end - span.start) }))
  let position = 0
  for (;;) {
    const chunk = Buffer.allocUnsafe(CHUNK)
    const { bytesRead } = await guard(() => handle.read(chunk, 0, CHUNK, position))
    if (!bytesRead) break
    if (position + bytesRead > bytes) throw changed()
    for (const span of spans) {
      const from = Math.max(span.start, position)
      const to = Math.min(span.end, position + bytesRead)
      if (from < to) chunk.copy(span.bytes, from - span.start, from - position, to - position)
    }
    position += bytesRead
    const data = chunk.subarray(0, bytesRead)
    checksum?.update(data)
    yield data
  }
  if (position !== bytes || digest(bytes, spans) !== fingerprint || (stamp && fileStamp(await handle.stat()) !== stamp))
    throw changed()
}

function validDestination(destination) {
  check(destination && typeof destination === 'object', 400)
  return { libraryId: integer(destination.libraryId), pathId: integer(destination.pathId) }
}

async function readRange(client, path, start, end, total) {
  const response = await client.request(path, `bytes=${start}-${end - 1}`)
  const length = end - start
  if ([401, 403].includes(response.status)) {
    await response.body?.cancel()
    throw new HTTPError(response.status, 'The library declined the request')
  }
  const declared = response.headers.get('content-length')
  if (
    response.status !== 206 || !response.body ||
    response.headers.get('content-range') !== `bytes ${start}-${end - 1}/${total}` ||
    (declared !== null && Number(declared) !== length)
  ) {
    await response.body?.cancel()
    return null
  }
  const bytes = Buffer.alloc(length)
  let filled = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (filled + value.length > length) {
        await reader.cancel()
        return null
      }
      bytes.set(value, filled)
      filled += value.length
    }
  } finally {
    reader.releaseLock()
  }
  return filled === length ? bytes : null
}

async function sameChecksum(client, path, bytes, checksum) {
  const response = await client.request(path, undefined, AbortSignal.timeout(120000))
  if (response.status === 404) {
    await response.body?.cancel()
    return false
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw new HTTPError(502, 'The library could not verify the uploaded file')
  }
  const hash = createHash('sha256')
  let received = 0
  for await (const chunk of response.body) {
    received += chunk.length
    check(received <= bytes, 502, 'The library returned an incomplete or changed copy of the uploaded file')
    hash.update(chunk)
  }
  check(received === bytes, 502, 'The library returned an incomplete or changed copy of the uploaded file')
  return hash.digest('hex') === checksum
}

export function acquisitionImporter({ getClient, uploads, audioDirectory, reviewDirectory, assemble }) {
  let assemblyRoot
  const stagingRequests = new Set()
  const removals = new Map()
  function workspace() {
    assemblyRoot ??= (async () => {
      const directory = resolve(audioDirectory)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      return canonicalRoot(directory)
    })().catch((error) => { assemblyRoot = undefined; throw error })
    return assemblyRoot
  }

  async function extractMembers(record, selected, signal) {
    const handle = await openVerified(record)
    try {
      await withBookArchive(handle, record.bytes, signal, async (zip, entries) => {
        const members = new Map(entries.map(({ entry }) => [entry.fileName, entry]))
        for (const { member, path } of selected) {
          signal?.throwIfAborted()
          const match = members.get(member.name)
          if (!match || match.uncompressedSize !== member.bytes || match.crc32 !== member.checksum) throw changed()
          await extractArchiveBook(zip, match, path, signal)
        }
        if (fileStamp(await handle.stat()) !== record.stamp) throw changed()
      })
    } finally {
      await handle.close()
    }
  }

  async function prepareAssembly(sourceRoot, books, { requestId, title, signal }, selection) {
    check(ASSEMBLY_ID.test(requestId), 400)
    const root = await workspace()
    const destination = join(root, requestId)
    await removals.get(destination)
    const filename = uploadName((title || 'Audiobook') + '.m4b')
    const outputName = selection ? selection + '.m4b' : 'book.m4b'
    try {
      const saved = await inspectFile(root, [requestId, outputName])
      return { ...saved, filename, assemblyId: requestId }
    } catch (error) {
      if (error.code !== 'source_missing') throw error
    }

    let ordered = books
    if (!selection) {
      try {
        ordered = orderedTracks(books)
      } catch (error) {
        if (error.code !== 'audio_order' || error.numbered) throw error
        ordered = await taggedOrder(sourceRoot, books, signal, error)
      }
    }
    const sourceFiles = []
    let bytes = 0
    for (const entry of ordered) {
      signal?.throwIfAborted()
      const record = selection ? entry.record : await inspectFile(sourceRoot, entry.parts, entry.bytes, Boolean(entry.stamp))
      if (entry.stamp && record.stamp !== entry.stamp) throw changed()
      const sizeBytes = entry.member?.bytes ?? record.bytes
      bytes += sizeBytes
      check(bytes <= MAX_SOURCE_BYTES, 413, 'The audiobook is too large to assemble')
      const label = selection ? entry.name.slice(0, -(entry.format.length + 1)) : entry.title
      sourceFiles.push({ record, title: label, member: entry.member, format: entry.format, sizeBytes })
    }
    const space = await statfs(root)
    check(space.bavail * space.bsize >= bytes + 256 * 1024 ** 2, 507, 'There is not enough space to assemble this audiobook')

    let staging
    stagingRequests.add(requestId)
    try {
      staging = await mkdtemp(join(root, '.' + requestId + '-'))
      const tracks = []
      const archives = new Map()
      for (const [index, entry] of sourceFiles.entries()) {
        signal?.throwIfAborted()
        const { record, member, title, format, sizeBytes } = entry
        const path = join(staging, 'track-' + index + '.' + format)
        tracks.push({ path, title, format, sizeBytes })
        if (member) {
          if (!archives.has(record.path)) archives.set(record.path, { record, selected: [] })
          archives.get(record.path).selected.push({ member, path })
          continue
        }
        const handle = await openVerified(record)
        try {
          const body = Readable.from(verifiedContents(handle, record), { objectMode: false })
          await pipeline(body, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
        } finally {
          await handle.close()
        }
      }
      for (const { record, selected } of archives.values()) await extractMembers(record, selected, signal)
      const output = await assemble({ directory: staging, tracks, title, signal, reviewed: Boolean(selection) })
      check(typeof output === 'string' && posix.dirname(output) === staging &&
        (await lstat(output)).isFile(), 500, 'The assembled audiobook could not be stored')
      signal?.throwIfAborted()
      await removals.get(destination)
      await mkdir(destination, { recursive: true, mode: 0o700 })
      await rename(output, join(destination, outputName))
      const record = await inspectFile(root, [requestId, outputName])
      return { ...record, filename, assemblyId: requestId }
    } finally {
      stagingRequests.delete(requestId)
      if (staging) await rm(staging, { force: true, recursive: true })
    }
  }

  async function prepare(downloader, status, kind, request = {}) {
    check(Object.hasOwn(KINDS, kind), 400)
    check(downloader && typeof downloader === 'object' && status && typeof status === 'object', 400)
    const { root, files: listed } = await completedFiles(downloader, status)
    if (kind === 'audiobook' && listed.some(({ parts }) => unfinishedTrack(parts.at(-1))))
      throw fail(409, 'The download is still being written', 'source_incomplete', false)
    if (kind === 'audiobook' && reviewDirectory && listed.some(({ parts }) => extension(parts.at(-1)) === 'zip'))
      throw manual('Review the downloaded ZIP and select the audiobook or its tracks', 'archive_only')
    const books = listed.filter(({ parts }) => classify(parts.at(-1), kind) === 'book')
    if (books.length > 1) {
      if (kind === 'audiobook' && audioDirectory && assemble)
        return prepareAssembly(root, books, request)
      throw manual('The download has several book files and needs manual review', 'multiple_files')
    }
    if (!books.length) {
      if (listed.some(({ parts }) => classify(parts.at(-1), kind) === 'archive'))
        throw manual('The download is an archive and needs manual review', 'archive_only')
      throw manual('The download has no supported file for this request', 'no_supported_file')
    }
    const [{ parts, bytes }] = books
    if (!Object.hasOwn(KINDS[kind], extension(parts.at(-1))) && !(await getClient()).ingest)
      throw manual('The download has no supported file for this request', 'no_supported_file')
    return inspectFile(root, parts, bytes)
  }

  async function reviewFiles(downloader, status, kind, target, signal) {
    const destination = (await uploads.destinations(await getClient())).find(({ id, paths }) =>
      id === target.libraryId && paths.some(({ id }) => id === target.pathId))
    check(destination, 403, 'The import account cannot access the destination library folder')
    const { root, files: listed, depth } = await completedFiles(downloader, status)
    const choices = []
    const unsupportedArchives = []
    let zips = 0
    const canAssemble = Boolean(kind === 'audiobook' && audioDirectory && assemble && destination.formats.includes('m4b'))
    const limit = canAssemble ? MAX_TRACKS : MAX_REVIEW_FILES
    function eligible(format, bytes) {
      if (bytes < MIN_BYTES) return
      if (Object.hasOwn(TYPES, format) && destination.formats.includes(format) && bytes <= destination.maxBytes)
        return {}
      if (canAssemble && AUDIO_TRACKS.has(format) && bytes <= MAX_TRACK_BYTES) return { trackOnly: true }
    }
    const folderName = (parts) => parts.map(part => part.replace(UNSAFE, '_')).join('/')
    const files = listed.map(file => ({ ...file, type: classify(file.parts.at(-1), kind) }))
      .sort((a, b) => Number(a.type === 'archive') - Number(b.type === 'archive'))

    for (const { parts, bytes, type } of files) {
      signal?.throwIfAborted()
      const name = parts.at(-1)
      const format = extension(name)
      if (type === 'book' && (canAssemble || destination.formats.includes(format))) {
        try {
          const record = await inspectFile(root, parts, bytes, true)
          const mode = eligible(format, record.bytes)
          if (mode) choices.push({ ...mode,
            name: record.filename, folder: folderName(parts.slice(depth, -1)), format, bytes: record.bytes, record,
          })
        } catch (error) {
          if (!['invalid_file', 'signature_mismatch'].includes(error.code)) throw error
        }
      } else if (type === 'archive') {
        const archive = [...parts.slice(depth, -1).map(part => part.replace(UNSAFE, '_')), uploadName(name)].join('/')
        if (format !== 'zip' || !reviewDirectory || ++zips > MAX_REVIEW_ZIPS) {
          if (unsupportedArchives.length < MAX_REVIEW_ZIPS) unsupportedArchives.push({ name: archive, format })
          continue
        }
        try {
          const record = await inspectFile(root, parts, bytes, true)
          const handle = await openVerified(record)
          try {
            const archived = await withBookArchive(handle, record.bytes, signal, (_zip, entries) => {
              const matches = []
              for (const { entry, parts: within } of entries) {
                const filename = within.at(-1)
                const format = extension(filename)
                const bytes = entry.uncompressedSize
                const mode = eligible(format, bytes)
                if (!mode || classify(filename, kind) !== 'book') continue
                matches.push({ ...mode,
                  archive, name: uploadName(filename), folder: folderName(within.slice(0, -1)), bytes, format, record,
                  member: { name: entry.fileName, bytes, checksum: entry.crc32 },
                })
              }
              return matches
            })
            if (!archived.length || choices.length + archived.length > limit) {
              unsupportedArchives.push({ name: archive, format, message: archived.length
                ? 'The ZIP has too many books to review with this download'
                : 'The ZIP has no unencrypted book that fits this destination' })
            } else choices.push(...archived)
          } finally {
            await handle.close()
          }
        } catch (error) {
          if (signal?.aborted || error.status !== 422) throw error
          unsupportedArchives.push({ name: archive, format, message: error.message })
        }
      }
      check(choices.length <= limit, 422, 'This download has too many book files to review')
    }
    const order = new Intl.Collator('en', { numeric: true })
    choices.sort((a, b) => order.compare([a.archive, a.folder, a.name].join('/'), [b.archive, b.folder, b.name].join('/')))
    return { choices, unsupportedArchives, canAssemble }
  }

  async function prepareSelected(choice, { requestId, signal }) {
    const { id, record, member, format, name } = choice
    if (choice.tracks) {
      check(audioDirectory && assemble && /^[a-f0-9]{64}$/.test(id), 409, 'Audiobook assembly is unavailable')
      return prepareAssembly(null, choice.tracks, { requestId, title: choice.title, signal }, id)
    }
    if (!member) {
      const handle = await openVerified(record)
      await handle.close()
      return record
    }
    check(reviewDirectory && ASSEMBLY_ID.test(requestId) && /^[a-f0-9]{64}$/.test(id) &&
      Object.hasOwn(TYPES, format) && member.bytes <= maxArchiveBookBytes, 400)
    const directory = resolve(reviewDirectory)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const root = await canonicalRoot(directory)
    const nameOnDisk = id + '.' + format
    const selected = join(root, requestId)
    const output = join(selected, nameOnDisk)
    const space = await statfs(root)
    check(space.bavail * space.bsize >= member.bytes * 2 + 256 * 1024 ** 2, 507, 'There is not enough space to review this book')
    let staging
    stagingRequests.add(requestId)
    try {
      staging = await mkdtemp(join(root, '.' + requestId + '-'))
      await extractMembers(record, [{ member, path: join(staging, nameOnDisk) }], signal)
      await inspectFile(root, [posix.basename(staging), nameOnDisk], member.bytes)
      signal?.throwIfAborted()
      await removals.get(selected)
      await mkdir(selected, { recursive: true, mode: 0o700 })
      await rename(join(staging, nameOnDisk), output)
      const prepared = await inspectFile(root, [requestId, nameOnDisk], member.bytes)
      return { ...prepared, filename: name }
    } finally {
      stagingRequests.delete(requestId)
      if (staging) await rm(staging, { force: true, recursive: true })
    }
  }

  async function restore(record, rebuild) {
    try {
      const handle = await openVerified(validRecord(record))
      await handle.close()
      return record
    } catch (error) {
      if (error.code !== 'source_missing') throw error
    }
    const rebuilt = await rebuild()
    if (record.fingerprint !== rebuilt.fingerprint) throw changed()
    return { ...rebuilt, filename: record.filename, sha256: record.sha256 }
  }

  async function store(record, destination, { beforeSend } = {}) {
    const { filename, bytes } = validRecord(record)
    const { libraryId, pathId } = validDestination(destination)
    const client = await getClient()
    const handle = await openVerified(record)
    const checksum = beforeSend || record.sha256 ? createHash('sha256') : null
    const req = Object.assign(Readable.from(verifiedContents(handle, record, checksum), { objectMode: false }), {
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes) },
    })
    const query = new URLSearchParams({ libraryId, pathId, filename })
    let sent = false
    try {
      return await uploads.put(client, req, query, { beforeSend() {
        const sha256 = checksum?.digest('hex')
        if (record.sha256 && record.sha256 !== sha256) throw changed()
        beforeSend?.(sha256)
        sent = true
      } })
    } catch (error) {
      if (sent && error.status === 409 && error.code === 'duplicate') return { uploaded: false, recover: 'duplicate' }
      if (sent && [502, 504].includes(error.status)) return { uploaded: false, recover: 'uncertain' }
      throw error
    } finally {
      req.destroy()
      await handle.close()
    }
  }

  async function scan(destination) {
    const { libraryId } = validDestination(destination)
    const client = await getClient()
    if (client.ingest) return { scanned: false }
    await scanLibrary(client, libraryId)
    return { scanned: true }
  }

  async function find(record, destination, startedAt, { reconcile = false } = {}) {
    const { bytes, format, fingerprint } = validRecord(record)
    const { libraryId, pathId } = validDestination(destination)
    const since = startedAt === undefined ? -Infinity : Date.parse(startedAt) - SKEW_MS
    check(!Number.isNaN(since), 400)
    const type = TYPES[format]
    const sizes = new Set([Math.floor(bytes / 1024), Math.ceil(bytes / 1024)])
    const client = await getClient()

    const candidates = []
    pages: for (let n = 0; n < MAX_PAGES && candidates.length < MAX_VERIFY; n++) {
      const params = new URLSearchParams()
      params.append('facet', 'library:' + libraryId)
      params.append('facet', 'file_type:' + type)
      params.set('sort', '-addedOn')
      params.set('size', PAGE_SIZE)
      params.set('page', n)
      const result = await client.get('books/page?' + params)
      check(result?.page?.number === n && Array.isArray(result.content) && result.content.length <= PAGE_SIZE, 502, 'The library returned an unexpected page')
      for (const book of result.content) {
        if (Date.parse(book.addedOn) < since) break pages
        const folder = book.libraryPath?.id
        if (book.libraryId !== libraryId || (folder != null && folder !== pathId)) continue
        const files = [book.primaryFile, ...(book.alternativeFormats ?? [])].filter((file) => file?.bookType === type)
        const [file] = files
        if (
          files.length !== 1 || file.folderBased || !sizes.has(file.fileSizeKb) ||
          extension(file.fileName?.split(/[\\/]/).pop() ?? '') !== format
        )
          continue
        candidates.push({ id: book.id, folder })
        if (candidates.length >= MAX_VERIFY) break pages
      }
      if (result.content.length < PAGE_SIZE) break
    }

    for (const { id, folder } of candidates) {
      if (!Number.isSafeInteger(id) || id < 1) continue
      const path = type === 'AUDIOBOOK' ? `audiobooks/${id}/stream?bookType=AUDIOBOOK` : `books/${id}/content?bookType=${type}`
      const samples = []
      for (const { start, end } of windows(bytes)) {
        const sample = await readRange(client, path, start, end, bytes)
        if (!sample) break
        samples.push({ start, bytes: sample })
      }
      if (samples.length !== windows(bytes).length || digest(bytes, samples) !== fingerprint) continue
      if (reconcile && folder == null) {
        const details = await client.get(`books/${id}`)
        check(details?.id === id && details.libraryId === libraryId && Number.isSafeInteger(details.libraryPath?.id),
          502, 'The library could not verify the uploaded file’s destination folder')
        if (details.libraryPath.id !== pathId) continue
      }
      if (!reconcile || !record.sha256 || await sameChecksum(client, path, bytes, record.sha256)) return id
    }
    return null
  }

  async function tidy(keep = () => false) {
    for (const location of [audioDirectory, reviewDirectory].filter(Boolean)) {
      await mkdir(location, { recursive: true, mode: 0o700 })
      const root = await canonicalRoot(resolve(location))
      const directory = await opendir(root)
      for await (const entry of directory) {
        const { name } = entry
        const partial = /^\.([0-9a-f-]{36})-[\w-]+$/.exec(name)?.[1]
        if (!partial && !ASSEMBLY_ID.test(name)) continue
        const active = partial ? stagingRequests.has(partial) : stagingRequests.has(name) || keep(name)
        if (!active) {
          const path = join(root, name)
          const removal = removals.get(path) ?? rm(path, { recursive: true, force: true }).finally(() => removals.delete(path))
          removals.set(path, removal)
          await removal
        }
      }
    }
  }

  return { prepare, reviewFiles, prepareSelected, restore, store, scan, find, tidy }
}
