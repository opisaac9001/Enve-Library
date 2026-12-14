import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createHash, randomBytes } from 'node:crypto'
import { HTTPError } from '../vendor/club/http.mjs'
import { conversion } from './ebook-conversion.mjs'
import { formats, grimmoryFormats as TYPES } from './local-formats.mjs'
import { audiobookUploads, audiobookOptions } from './audiobook-uploads.mjs'
import { check, integer } from './common.mjs'

const MiB = 1024 * 1024
// Grimmory's multipart request cap, less room for the part headers.
const CEILING = 1024 * MiB - 64 * 1024
const PREFIX = 'upload-'
const LOCAL_TYPES = Object.fromEntries(formats)
const UNSAFE = /[\u0000-\u001f\u007f-\u009f"/\\\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u
const REJECTED = [
  [/^Invalid file format|^Unsupported file extension/, 415, 'This file type is not supported', 'unsupported_type'],
  [/^File format '.*' is not allowed/s, 415, 'This library does not accept this file type', 'format_not_allowed'],
  [/^File size exceeds the limit/, 413, 'This file is larger than Grimmory allows', 'too_large'],
  [/^Invalid library path/, 404, 'That folder is no longer available', 'missing_destination'],
  [/^Invalid upload target path|^Invalid filename|^File must have a name/, 400, 'Grimmory could not name this file', 'invalid_name'],
  [/^Uploaded file is missing/, 400, 'This file is empty', 'empty'],
]

export function uploads(options = {}) {
  const root = join(options.directory ?? tmpdir(), 'enve-uploads')
  const concurrency = options.concurrency ?? 2
  const reserveBytes = options.reserveBytes ?? 256 * MiB
  const idleMs = options.idleMs ?? 60000
  const timeoutMs = options.timeoutMs ?? 30 * 60000
  const active = new Map()
  let prepared

  // Sweeps leftovers once before the first staging; a failure is retried by the next upload.
  function prepare() {
    prepared ??= (async () => {
      await mkdir(root, { recursive: true, mode: 0o700 })
      for (const name of await readdir(root))
        if (name.startsWith(PREFIX)) await rm(join(root, name), { recursive: true, force: true })
    })().catch(() => {
      prepared = undefined
      throw new HTTPError(503, 'Upload storage is unavailable', 'storage_unavailable')
    })
    return prepared
  }

  async function account(client) {
    const [user, app] = await Promise.all([client.get('users/me'), client.get('app/users/me')])
    check(user.id === client.user, 401)
    const permissions = user.permissions ?? {}
    check(!permissions.demoUser && (permissions.admin || permissions.canUpload), 403, 'Uploads are not enabled for this account')
    check(Number.isSafeInteger(app.maxFileUploadSizeMb) && app.maxFileUploadSizeMb > 0, 502, 'Upload limits are unavailable')
    return { limit: client.ingest ? app.maxFileUploadSizeMb * MiB : Math.min(app.maxFileUploadSizeMb * MiB, CEILING) }
  }

  async function destinations(client) {
    const { limit } = await account(client)
    return (await client.get('libraries')).map((library) => destination(library, limit, client.ingest ? LOCAL_TYPES : TYPES))
  }

  async function put(client, req, query, { beforeSend } = {}) {
    const libraryId = integer(Number(query.get('libraryId')))
    const pathId = integer(Number(query.get('pathId')))
    const { name, type } = filename(query.get('filename'), client.ingest ? LOCAL_TYPES : TYPES)
    return store(client, req, { libraryId, pathId, name, type, length: contentLength(req), beforeSend })
  }

  function contentLength(req) {
    check(req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/octet-stream', 415)
    check(!req.headers['transfer-encoding'] && /^\d+$/.test(req.headers['content-length'] ?? ''), 411, 'Send the file with its exact length')
    return Number(req.headers['content-length'])
  }

  async function store(client, req, { libraryId, pathId, name, type, length, beforeSend, inbox, tracks }) {
    check(length > 0, 400, 'This file is empty')
    const { limit } = await account(client)
    if (client.ingest && conversion.formats.includes(name.split('.').at(-1).toLowerCase()))
      check(length <= conversion.maxBytes, 413, 'Choose an ebook up to 64 MiB for conversion')
    check(length <= limit, 413, 'This file exceeds the upload limit')
    const library = (await client.get('libraries')).find(({ id }) => id === libraryId)
    check(library?.paths?.some(({ id }) => id === pathId), 404, 'That library folder is not available')
    check(!library.allowedFormats?.length || library.allowedFormats.includes(type), 415, 'This library does not accept this file type')

    return withSpace(client, length, async directory => {
      const staged = join(directory, 'file')
      if (tracks) {
        for (const [index, track] of tracks.entries()) {
          const source = await track.open()
          try {
            inbox.signal?.throwIfAborted()
            await stage(source.file.createReadStream({ end: track.bytes - 1, signal: inbox.signal }),
              join(directory, String(index)), track.bytes)
          } finally {
            await source.file.close()
          }
        }
      } else await stage(req, staged, length)
      if (beforeSend) await beforeSend()
      if (client.ingest) {
        const parts = tracks?.map(({ fileName, bytes }, index) => ({ name: fileName, bytes, staged: join(directory, String(index)) }))
        const saved = await client.ingest({ libraryId, pathId, name, type, staged, length, inbox, parts })
        return { uploaded: true, ...saved, scanRequired: false }
      }
      await send(client, libraryId, pathId, name, staged, length)
      return { uploaded: true, filename: name, scanRequired: !library.watch }
    })
  }

  async function withSpace(client, length, run) {
    check(active.size < concurrency && !active.has(client.user), 429, 'Another upload is in progress')
    active.set(client.user, length)
    let directory
    try {
      await prepare()
      const { bavail, bsize } = await statfs(root)
      const pending = [...active.values()].reduce((sum, bytes) => sum + bytes, 0)
      check(bavail * bsize - pending >= reserveBytes, 507, 'The server is out of upload space')
      directory = await mkdtemp(join(root, PREFIX))
      return await run(directory)
    } finally {
      active.delete(client.user)
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  }

  async function stage(req, path, length, hash, progress) {
    let received = 0
    let idle
    const count = new Transform({
      transform(chunk, _, done) {
        hash?.update(chunk)
        received += chunk.length
        progress?.(chunk.length)
        idle.refresh()
        done(received > length ? new HTTPError(413, 'The file is longer than its declared length') : null, chunk)
      },
    })
    const controller = new AbortController()
    idle = setTimeout(() => controller.abort(new HTTPError(408, 'The upload stalled')), idleMs)
    try {
      await pipeline(req, count, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal: controller.signal })
    } catch (error) {
      if (error instanceof HTTPError) throw error
      if (controller.signal.aborted) throw controller.signal.reason
      throw new HTTPError(400, 'The upload was interrupted')
    } finally {
      clearTimeout(idle)
    }
    check(received === length, 400, 'The upload was interrupted')
  }

  async function send(client, libraryId, pathId, name, staged, length) {
    const boundary = 'enve-' + randomBytes(16).toString('hex')
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fallback(name)}"; ` +
        `filename*=UTF-8''${encodeRFC5987(name)}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    )
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
    async function* body() {
      yield head
      yield* createReadStream(staged)
      yield tail
    }
    const open = () => ({
      body: Readable.from(body()),
      headers: {
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'Content-Length': String(head.length + length + tail.length),
      },
    })
    const signal = AbortSignal.timeout(timeoutMs)
    let result
    try {
      result = await client.upload(`files/upload?libraryId=${libraryId}&pathId=${pathId}`, open, signal)
    } catch (error) {
      if (error instanceof HTTPError) throw error
      throw new HTTPError(504, 'Grimmory did not finish storing the file')
    }
    if (result.status < 200 || result.status >= 300) throw rejection(result)
  }

  function importFile(client, stream, { libraryId, pathId, fileName, length, inbox, beforeSend, tracks }) {
    const { name, type } = filename(fileName, client.ingest ? LOCAL_TYPES : TYPES)
    return store(client, stream, { libraryId, pathId, name, type, length, inbox, beforeSend, tracks })
  }

  const albums = options.db && audiobookUploads(options.db, {
    root, destinations, withSpace,
    audioName(value) {
      const { name, type } = filename(value, LOCAL_TYPES)
      check(type === 'AUDIOBOOK', 415, 'Select only audio files for this audiobook')
      return name
    },
    async receive(req, path, bytes) {
      check(contentLength(req) === bytes, 400, 'Track size changed. Select the files again.')
      const hash = createHash('sha256')
      await stage(req, path, bytes, hash)
      return hash.digest('hex')
    },
  })
  async function importMedia(client, { libraryId, fileName, files, download, inbox, progress }) {
    const { name, type } = filename(fileName, LOCAL_TYPES)
    const length = files.reduce((sum, file) => sum + file.bytes, 0)
    check(length > 0 && length <= (await account(client)).limit, 413, 'This edition exceeds the upload limit')
    return withSpace(client, length, async directory => {
      const parts = []
      for (const [index, file] of files.entries()) {
        const staged = join(directory, String(index))
        const hash = createHash('sha256')
        const stream = await download(file)
        await stage(stream, staged, file.bytes, hash, progress)
        parts.push({ name: file.name, staged, bytes: file.bytes, expectedHash: hash.digest('hex') })
      }
      return client.ingest({ libraryId, pathId: libraryId, name, type, length, inbox,
        ...(parts.length > 1 ? { parts } : { staged: parts[0].staged, expectedHash: parts[0].expectedHash }) })
    })
  }

  return { destinations, put, importFile, albums, importMedia, reserveBytes }
}

function destination({ id, name, paths, allowedFormats, managed }, maxBytes, types) {
  const accepted = Object.keys(types).filter(ext => !allowedFormats?.length || allowedFormats.includes(types[ext]))
  const audio = accepted.filter(ext => types[ext] === 'AUDIOBOOK')
  return {
    id,
    name,
    maxBytes,
    paths: (paths ?? []).map(({ id }, index) => ({ id, label: managed ? 'Managed storage' : 'Folder ' + (index + 1) })),
    formats: accepted,
    ...(types === LOCAL_TYPES && accepted.includes('epub') && { conversion }),
    ...(types === LOCAL_TYPES && audio.length && { audiobookUpload: audiobookOptions(audio) }),
  }
}

function filename(value, types) {
  check(typeof value === 'string', 400, 'Choose a file name')
  const name = value.normalize('NFC')
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase()
  check(
    name.isWellFormed() && !UNSAFE.test(name) && name === name.trim() && !name.startsWith('.') &&
      !name.endsWith('.') && Buffer.byteLength(name) <= 240 && extension && name.length > extension.length + 1,
    400,
    'This file name cannot be uploaded',
  )
  check(Object.hasOwn(types, extension), 415, 'This file type is not supported')
  return { name, type: types[extension] }
}

const fallback = (name) => name.replace(/[^\x20-\x7e]/g, '_')
const encodeRFC5987 = (name) => encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())

function rejection({ status, text }) {
  let message = ''
  try {
    message = String(JSON.parse(text).message ?? '')
  } catch {}
  if (status === 409) return new HTTPError(409, 'A file with this name already exists in that folder', 'duplicate')
  if (status === 413) return new HTTPError(413, 'This file is larger than Grimmory allows', 'too_large')
  if (status === 401) return new HTTPError(401, 'Sign in required')
  if (status === 403) return new HTTPError(403, 'Grimmory declined the upload to this library', 'forbidden')
  if (status === 404) return new HTTPError(404, 'That library is no longer available', 'missing_destination')
  if (status === 400) {
    const match = REJECTED.find(([pattern]) => pattern.test(message))
    return match ? new HTTPError(match[1], match[2], match[3]) : new HTTPError(422, 'Grimmory rejected this file', 'rejected')
  }
  return new HTTPError(502, 'Grimmory could not store the file', 'upstream_failed')
}
