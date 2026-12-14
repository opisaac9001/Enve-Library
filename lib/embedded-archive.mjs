import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import { openPromise } from 'yauzl'
import { ZipFile } from 'yazl'
import { check } from './common.mjs'
import { archiveArtwork } from './embedded-artwork.mjs'
import { replaceEmbeddedFields } from './embedded-fields.mjs'

async function* contents(zip, entry, signal) {
  let checksum = 0, bytes = 0
  for await (const chunk of await zip.openReadStreamPromise(entry)) {
    signal.throwIfAborted()
    bytes += chunk.length
    check(bytes <= entry.uncompressedSize, 422)
    checksum = crc32(chunk, checksum)
    yield chunk
  }
  check(bytes === entry.uncompressedSize && checksum === entry.crc32, 422, 'The archive contains damaged data')
}

async function metadata(zip, entry, signal) {
  const buffers = []
  for await (const chunk of contents(zip, entry, signal)) buffers.push(chunk)
  return Buffer.concat(buffers)
}

async function withArchive(source, format, info, signal, use) {
  const epub = format === 'epub'
  const limit = epub ? 4194304 : 524288
  const entries = new Map()
  let zip, document, size = 0
  try {
    zip = await openPromise(source, { autoClose: false, lazyEntries: true, strictFileNames: true })
    check(zip.entryCount <= 22000, 422, 'Too many files in the archive')
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const name = entry.fileName
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000
      check(!entries.has(name) && !name.includes('\0') && entry.canDecodeFileData() &&
        (!mode || mode === (name.endsWith('/') ? 0o040000 : 0o100000)), 422, 'Unsupported archive entry')
      check(!name.endsWith('/') || !entry.uncompressedSize, 422)
      check(!/^META-INF\/(?:signatures|encryption)\.xml$/i.test(name), 422, 'Signed or encrypted files cannot be rewritten')
      size += entry.uncompressedSize
      check(size <= 1024 ** 3, 413, 'The expanded archive exceeds 1 GiB')
      entries.set(name, entry)
      if (epub ? name === info.containerPath : /(^|\/)ComicInfo\.xml$/i.test(name)) {
        check(!document && entry.uncompressedSize <= limit, 422, 'Ambiguous or oversized metadata document')
        document = entry
      }
    }
    check(!epub || document, 422, 'EPUB package missing')
    const read = entry => metadata(zip, entry, signal)
    const original = document && await read(document)
    return await use({ entries, zip, document, original, read, limit, size })
  } catch (error) {
    signal.throwIfAborted()
    if (error.status) throw error
    check(error.code !== 'ENOSPC', 507, 'Free space before writing metadata')
    check(false, 422, 'The archive or its metadata could not be safely rewritten')
  } finally {
    zip?.close()
  }
}

export async function reviewArtwork(source, format, info, jpeg, encoder, signal) {
  try {
    return await withArchive(source, format, info, signal, archive =>
      archiveArtwork(archive, format, info, jpeg, encoder, signal))
  } catch (error) {
    signal.throwIfAborted()
    if (error.status !== 422 && error.status !== 413) throw error
    return { coverNotice: error.message }
  }
}

export async function rewriteArchive(source, target, format, info, changes, signal, replacement) {
  const epub = format === 'epub'
  await withArchive(source, format, info, signal, async ({ entries, zip, document, original, limit, size }) => {
    const base = replacement?.document ?? original
    const xml = changes.length ? replaceEmbeddedFields(base ?? Buffer.from('<ComicInfo/>'), format, changes) : base
    check(!xml || xml.length <= limit, 413, 'Updated metadata is too large')
    size += (xml?.length ?? 0) - (original?.length ?? 0)
    if (replacement) size += replacement.bytes.length - (entries.get(replacement.name)?.uncompressedSize ?? 0)
    check(size <= 1024 ** 3, 413, 'The updated archive exceeds 1 GiB')
    const output = new ZipFile()
    output.on('error', error => output.outputStream.destroy(error))
    if (epub) {
      const type = entries.get('mimetype')
      check(type?.uncompressedSize === 20 && (await metadata(zip, type, signal)).toString() === 'application/epub+zip',
        422, 'The EPUB must contain its standard mimetype entry')
      output.addBuffer(Buffer.from('application/epub+zip'), 'mimetype', { compress: false, mtime: type.getLastModDate(), forceDosTimestamp: true })
      entries.delete('mimetype')
    }
    for (const [name, entry] of entries) {
      const opts = { mtime: entry.getLastModDate(), forceDosTimestamp: true }
      if (entry === document) output.addBuffer(xml, name, opts)
      else if (name === replacement?.name) output.addBuffer(replacement.bytes, name, { ...opts, compress: entry.compressionMethod !== 0 })
      else if (name.endsWith('/')) output.addEmptyDirectory(name, opts)
      else output.addReadStreamLazy(name, { ...opts, size: entry.uncompressedSize, compress: entry.compressionMethod !== 0 },
        callback => {
          const stream = Readable.from(contents(zip, entry, signal), { objectMode: false })
          stream.on('error', error => output.outputStream.destroy(error))
          output.outputStream.once('close', stop)
          function stop() { stream.destroy() }
          stream.once('close', () => output.outputStream.off('close', stop))
          callback(null, stream)
        })
    }
    const opts = { mtime: entries.values().next().value.getLastModDate(), forceDosTimestamp: true }
    if (!document && xml) output.addBuffer(xml, 'ComicInfo.xml', opts)
    if (replacement?.added) output.addBuffer(replacement.bytes, replacement.name, { ...opts, compress: false })
    output.end()
    await pipeline(output.outputStream, createWriteStream(target, { flags: 'wx', mode: 0o600, flush: true }), { signal })
  })
  if (replacement) {
    await withArchive(target, format, info, signal, async ({ entries, read }) => {
      const entry = entries.get(replacement.name)
      check(entry?.uncompressedSize === replacement.bytes.length && (await read(entry)).equals(replacement.bytes),
        422, 'The embedded artwork could not be verified')
    })
  }
}
