import { randomUUID } from 'node:crypto'
import { constants, linkSync, renameSync } from 'node:fs'
import { lstat, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { creditRoles } from './comic-credits.mjs'
import { check, digest } from './common.mjs'

const fields = [...Object.keys(creditRoles), 'title', 'subtitle', 'authors', 'publisher', 'publishedDate', 'description', 'isbn10', 'isbn13',
  'language', 'pageCount', 'categories', 'moods', 'tags', 'ageRating', 'contentRating', 'narrator', 'abridged']
const identifiers = ['asin', 'goodreadsId', 'googleId', 'hardcoverId', 'hardcoverBookId', 'comicvineId', 'audibleId',
  'applebooksId', 'openlibraryId']
const coverName = hash => 'book.' + hash + '.cover.jpg'
const limit = 8 * 1024 * 1024

function document(row, cover) {
  const raw = JSON.parse(row.metadata)
  const pick = names => Object.fromEntries(names.filter(key => raw[key] != null).map(key => [key, raw[key]]))
  const metadata = pick(fields)
  if (Array.isArray(raw.narrator)) {
    if (raw.narrator.length) {
      metadata.narrator = raw.narrator.join(', ')
      metadata.narrators = raw.narrator
    } else delete metadata.narrator
  }
  if (raw.seriesName) metadata.series = { name: raw.seriesName, number: raw.seriesNumber, total: raw.seriesTotal }
  const ids = pick(identifiers)
  if (Object.keys(ids).length) metadata.identifiers = ids
  return {
    version: '1.0', generatedBy: 'Enve Library', metadata,
    edition: { id: row.id, libraryId: row.library, filename: row.name, format: row.extension,
      sizeBytes: row.bytes, fingerprint: row.hash },
    ...(cover && { cover: { source: 'external', path: coverName(cover) } }),
  }
}

async function syncDirectory(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    await handle.sync()
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP'].includes(error.code)) throw error
  } finally {
    await handle.close()
  }
}

async function directory(path) {
  try {
    await mkdir(path, { mode: 0o700 })
    await syncDirectory(dirname(path))
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  check((await lstat(path)).isDirectory() && await realpath(path) === path, 409)
  return path
}

async function checksum(file) {
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    check(stat.isFile() && stat.size <= limit, 409)
    return digest(await handle.readFile())
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  } finally {
    await handle?.close()
  }
}

async function publish(path, bytes, before, current) {
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true })
    check(await checksum(path) === before, 409)
    current()
    if (before === null) linkSync(temporary, path)
    else renameSync(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function writeSidecar(data, row, jpeg, prior, current, stage, artwork) {
  const base = await directory(join(await realpath(data), 'sidecars'))
  const root = await directory(join(base, String(row.id)))
  const file = join(root, 'book.metadata.json')
  const existing = await checksum(file)
  const cover = jpeg ? digest(jpeg) : null
  const bytes = Buffer.from(JSON.stringify(document(row, cover), null, 2) + '\n')
  check(bytes.length <= limit, 413)
  const hash = digest(bytes)
  check(!existing || existing === hash || existing === prior?.hash || existing === prior?.staged, 409)
  if (cover) {
    const path = join(root, coverName(cover))
    const old = await checksum(path)
    check(!old || old === cover, 409)
    if (!old) {
      current()
      artwork.track(cover)
      await publish(path, jpeg, null, current)
      await syncDirectory(root)
    }
  }
  if (existing !== hash) {
    current()
    stage(hash, existing)
    await publish(file, bytes, existing, current)
  }
  await syncDirectory(root)
  for (const hash of new Set([prior?.cover, ...artwork.staged()])) {
    if (!hash || hash === cover) continue
    const old = join(root, coverName(hash))
    if (await checksum(old) === hash) {
      current()
      await rm(old, { force: true })
    }
  }
  return { hash, cover }
}
