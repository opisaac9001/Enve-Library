import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { maxComicPage } from './local-comic.mjs'
import { check, digest } from './common.mjs'

export const coverKeys = ['cover', 'audiobookCover']
export const maxCoverBytes = 4 * 1024 * 1024
const jpegLimit = 320 * 1024
const transferShape = /^[A-Za-z0-9+/]+={0,2}$/
const keyPaths = { cover: 'cover', audiobookCover: 'audiobook-cover' }
const scale = size => `scale=w='min(${size},iw)':h='min(${size},ih)':force_original_aspect_ratio=decrease`
const square = "crop='min(iw,ih)':'min(iw,ih)',"

function decoder(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'mjpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return null
}

export function coverValue(key, value) {
  if (!coverKeys.includes(key) || typeof value !== 'string' ||
      value.length > Math.ceil(jpegLimit / 3) * 4 || !transferShape.test(value)) return null
  const bytes = Buffer.from(value, 'base64')
  return bytes.length <= jpegLimit && decoder(bytes) === 'mjpeg' && bytes.toString('base64') === value ?
    { key, action: 'set', value } : null
}

export async function coverResponse(response, strict = false) {
  if (response.status !== 200) {
    await response.body?.cancel()
    check(![401, 403].includes(response.status), response.status, 'Cover access changed')
    if (response.status === 404) return null
    check(false, 502, 'The cover source is unavailable')
  }
  let length = 0
  const pieces = []
  for await (const part of response.body) {
    length += part.length
    if (length > maxCoverBytes) {
      check(!strict, 413, 'The existing cover is too large to review')
      return null
    }
    pieces.push(part)
  }
  return Buffer.concat(pieces, length)
}

function runDecoder(ffmpeg, bytes, format, output, limit, signal) {
  if (signal?.aborted) return Promise.resolve(null)
  const timeout = AbortSignal.timeout(8000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  return new Promise(resolve => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'pipe',
      '-probesize', '4194304', '-threads', '1', '-max_pixels', '16777216', '-c:v', format, '-f', 'image2pipe',
      '-i', 'pipe:0', '-frames:v', '1', '-filter_threads', '1', ...output, 'pipe:1'],
    { signal: stop, stdio: ['pipe', 'pipe', 'ignore'] })
    const parts = []
    let length = 0
    let oversized = false
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    child.stdout.on('data', chunk => {
      length += chunk.length
      if (length > limit) {
        oversized = true
        child.kill()
      } else parts.push(chunk)
    })
    child.on('close', code => resolve(code === 0 && !oversized && length ? Buffer.concat(parts, length) : null))
    child.stdin.end(bytes)
  })
}

export function coversMatch(first, second) {
  if (!first || !second) return false
  if (first.digest && first.digest === second.digest) return true
  if (!first.sample || !second.sample) return false
  const a = Buffer.from(first.sample, 'base64')
  const b = Buffer.from(second.sample, 'base64')
  if (a.length !== 768 || b.length !== a.length) return false
  let difference = 0
  let outliers = 0
  for (const [i, channel] of a.entries()) {
    const delta = Math.abs(channel - b[i])
    difference += delta
    if (delta > 28) outliers++
  }
  return difference / a.length < 7 && outliers / a.length < 0.06
}

export function coverTransfer(ffmpeg = 'ffmpeg') {
  async function artwork(bytes, audio, signal, size = 1600, limit = 2 * 1024 * 1024) {
    const format = bytes && bytes.length <= maxCoverBytes && decoder(bytes)
    if (!format) return null
    return encode(bytes, format, signal, audio, size, limit)
  }

  async function comicCover(bytes, signal, size = 1600) {
    if (bytes.length > maxComicPage) return null
    const format = /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6)) ? 'gif' : decoder(bytes)
    if (!format) return null
    return encode(bytes, format, signal, false, size, 2 * 1024 * 1024)
  }

  async function archiveImage(jpeg, type, signal) {
    if (type === 'image/jpeg') return Buffer.from(jpeg)
    const codec = type === 'image/png' ? ['png'] : ['libwebp', '-lossless', '1']
    return runDecoder(ffmpeg, jpeg, 'mjpeg', ['-c:v', ...codec, '-threads', '1', '-f', 'image2pipe'], maxComicPage, signal)
  }

  function encode(bytes, format, signal, audio, size, limit) {
    const filter = (audio ? square : '') + scale(size)
    return runDecoder(ffmpeg, bytes, format, ['-vf', filter, '-c:v', 'mjpeg', '-q:v', '4',
      '-threads', '1', '-f', 'image2pipe'], limit, signal)
  }

  async function normalize(bytes, key, signal) {
    const jpeg = await artwork(bytes, key === 'audiobookCover', signal, 640, jpegLimit)
    return jpeg?.toString('base64') ?? null
  }

  async function view(bytes, key, signal) {
    if (!bytes) return null
    const jpeg = await normalize(bytes, key, signal)
    if (!jpeg) return { digest: digest(bytes) }
    const sample = await runDecoder(ffmpeg, Buffer.from(jpeg, 'base64'), 'mjpeg', ['-vf', 'scale=16:16:flags=area',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-threads', '1'], 768, signal)
    return { digest: digest(bytes), ...(sample && { sample: sample.toString('base64') }), jpeg }
  }

  async function existing(client, id, key, signal, strict = true) {
    const response = await client.request('media/book/' + id + '/' + keyPaths[key], undefined, signal)
    return coverResponse(response, strict)
  }

  async function read(client, book, operation, signal) {
    const { key, value, fill } = operation
    const metadata = book.metadata
    const files = [book.primaryFile, ...(book.alternativeFormats ?? [])].filter(Boolean)
    const candidate = await view(Buffer.from(value, 'base64'), key, signal)
    const available = files.some(file => (file.bookType === 'AUDIOBOOK') === (key === 'audiobookCover'))
    if (!available) return { key, before: null, after: null, incoming: candidate, status: 'unavailable' }
    const bytes = await existing(client, book.id, key, signal)
    const before = await view(bytes, key, signal)
    const lock = metadata[key + 'Locked']
    const locked = metadata.allMetadataLocked || (client.applyMetadata ? lock === true : lock !== false)
    const status = locked ? 'locked' : !candidate?.jpeg || (before && !before.jpeg) ? 'unavailable' :
      coversMatch(before, candidate) ? 'unchanged' : fill && before ? 'preserved' : 'change'
    return { key, before, ...(client.applyMetadata && { revision: book.coverArt?.revision }), after: status === 'change' ? candidate : before,
      ...(status !== 'change' && { incoming: candidate }), status }
  }

  async function write(client, libraryId, bookId, field, signal) {
    const account = await client.get('users/me')
    check(account.id === client.user && !account.permissions?.demoUser && (account.permissions?.admin || account.permissions?.canEditMetadata),
      403, 'Individual metadata editing permission is required to import cover art')
    const raw = await client.get('books/' + bookId)
    const { key, before, after } = field
    const metadata = raw.metadata
    check(raw.id === bookId && raw.libraryId === libraryId && metadata && !metadata.allMetadataLocked && metadata[key + 'Locked'] === false, 409,
      'The cover lock changed. Review again.')
    const current = await existing(client, bookId, key, signal)
    check((current ? digest(current) : null) === (before?.digest ?? null), 409, 'Cover art changed. Review again.')
    const bytes = Buffer.from(after.jpeg, 'base64')
    const boundary = 'enve-cover-' + randomBytes(12).toString('hex')
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cover.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`)
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
    const response = await client.upload('books/' + bookId + '/metadata/' + keyPaths[key] + '/upload', () => ({
      headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': String(head.length + bytes.length + tail.length) },
      body: Readable.from([head, bytes, tail]),
    }), signal)
    check(response.status >= 200 && response.status < 300, 502, 'Grimmory could not save the cover')
  }

  async function exported(client, book, signal) {
    const files = book.files ?? []
    const pairs = []
    for (const key of coverKeys) {
      if (!files.some(file => (file.kind === 'AUDIOBOOK') === (key === 'audiobookCover'))) continue
      const jpeg = await normalize(await existing(client, book.id, key, signal, false), key, signal)
      if (jpeg) pairs.push([key, jpeg])
    }
    return Object.fromEntries(pairs)
  }

  return { artwork, comicCover, archiveImage, normalize, read, write, exported }
}

export const canImportCovers = account => Boolean(!account?.permissions?.demoUser &&
  (account?.permissions?.admin || (account?.permissions?.canEditMetadata && account?.permissions?.canBulkEditMetadata)))
