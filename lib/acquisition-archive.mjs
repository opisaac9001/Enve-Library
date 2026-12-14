import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import { fromRandomAccessReaderPromise, RandomAccessReader } from 'yauzl'
import { HTTPError } from '../vendor/club/http.mjs'
import { check } from './common.mjs'

const MAX_ENTRIES = 500
const CHUNK = 64 * 1024
export const maxArchiveBookBytes = 512 * 1024 ** 2

class ArchiveReader extends RandomAccessReader {
  constructor(handle, signal) {
    super()
    this.handle = handle
    this.signal = signal
  }

  _readStreamForRange(start, end) {
    const { handle, signal } = this
    return Readable.from((async function* () {
      for (let offset = start; offset < end;) {
        signal?.throwIfAborted()
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK, end - offset))
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
        if (!bytesRead) throw new Error('Incomplete ZIP read')
        offset += bytesRead
        yield chunk.subarray(0, bytesRead)
      }
    })(), { objectMode: false })
  }
}

export async function withBookArchive(handle, size, signal, use) {
  let zip
  try {
    zip = await fromRandomAccessReaderPromise(new ArchiveReader(handle, signal), size, {
      lazyEntries: true, autoClose: false, strictFileNames: true,
    })
    check(zip.entryCount <= MAX_ENTRIES, 422, 'The ZIP has too many entries to review')
    const files = []
    const names = new Set()
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted()
      const directory = entry.fileName.endsWith('/')
      const parts = (directory ? entry.fileName.slice(0, -1) : entry.fileName).split('/')
      check(parts.length <= 12 && parts.every(part => part && part !== '.' && Buffer.byteLength(part) <= 255 &&
        !/[\x00-\x1f\x7f]/.test(part)), 422, 'The ZIP contains an unusable entry name')
      const name = parts.join('/').normalize('NFC')
      check(!names.has(name), 422, 'The ZIP contains duplicate entries')
      names.add(name)
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      check(type === 0 || type === (directory ? 0o040000 : 0o100000), 422, 'The ZIP contains a link or special file')
      if (!directory && (entry.generalPurposeBitFlag & 1) === 0 && [0, 8].includes(entry.compressionMethod) &&
          entry.uncompressedSize <= maxArchiveBookBytes && parts.every(part => !part.startsWith('.') && part !== '__MACOSX'))
        files.push({ entry, parts })
    }
    return await use(zip, files)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof HTTPError) throw error
    throw new HTTPError(422, 'The ZIP could not be read or contains an invalid entry', 'invalid_archive')
  } finally {
    zip?.close()
  }
}

export async function extractArchiveBook(zip, entry, destination, signal) {
  let total = 0
  let checksum = 0
  const verify = new Transform({
    transform(chunk, _, done) {
      total += chunk.length
      checksum = crc32(chunk, checksum)
      done(total > entry.uncompressedSize ? new HTTPError(422, 'The ZIP entry size changed') : null, chunk)
    },
  })
  const contents = await zip.openReadStreamPromise(entry)
  await pipeline(contents, verify, createWriteStream(destination, { mode: 0o600, flags: 'wx' }), { signal })
  check(total === entry.uncompressedSize && checksum === entry.crc32, 422, 'The ZIP entry failed its integrity check')
}
