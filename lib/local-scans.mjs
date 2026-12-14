import { createHash, randomUUID } from 'node:crypto'
import { constants, linkSync, unlinkSync, watch } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { card } from './catalog.mjs'
import { extendRecording } from './audio.mjs'
import { check, integer, transaction } from './common.mjs'
import { maxCoverBytes } from './cover-transfer.mjs'
import { inside, localFolders } from './local-folders.mjs'
import { audioAlbum, audioInfo, checkTrackDuration, checkTrackTotals, discFolder, mediaFingerprint } from './local-audio.mjs'
import { conversion, stageEbook } from './ebook-conversion.mjs'
import { formats, unfinishedTrack } from './local-formats.mjs'
import { mountError, verifyMount } from './mount-identity.mjs'
import { scannedMetadata } from './scanned-metadata.mjs'
import { ignoredDirectory, ignoredName } from './scan-exclusions.mjs'
import { editionChanges } from './edition-changes.mjs'
import { playlistLimit, playlistOrder } from '../web/audio-playlist.js'
import { taggedTracks } from './tagged-tracks.mjs'
import { orderedTracks } from './acquisition-import.mjs'

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const now = () => new Date().toISOString()

export function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
}

export async function openSource(root, name, expected) {
  const path = resolve(root, name)
  check(inside(root, path) && path !== root && await realpath(path) === path, 404, 'Source file unavailable')
  const file = await open(path, flags)
  try {
    const stat = await file.stat({ bigint: true })
    check(stat.isFile() && stat.size > 0 && await realpath(path) === path &&
      stamp(await lstat(path, { bigint: true })) === stamp(stat), 404, 'Source file unavailable')
    check(!expected || expected === stamp(stat), 412, 'The source changed. Scan this library again')
    return { file, path, bytes: Number(stat.size), stamp: stamp(stat) }
  } catch (error) {
    await file.close()
    throw error
  }
}

export async function playlistTracks(root, directory, playlists, files, signal) {
  check(playlists.length === 1, 422, 'Keep one playlist in the audiobook folder.')
  const path = playlists[0]
  check(dirname(path) === directory, 422, 'Put one playlist at the top of the audiobook folder.')
  const source = await openSource(root, path).catch(() => check(false, 422, 'The playlist is empty or unavailable.'))
  try {
    check(source.bytes <= playlistLimit, 422, 'The playlist exceeds 256 KiB.')
    const bytes = Buffer.alloc(source.bytes)
    let offset = 0
    while (offset < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await source.file.read(bytes, offset, bytes.length - offset, offset)
      check(bytesRead, 409, 'The playlist changed. Scan again.')
      offset += bytesRead
    }
    const paths = files.map(entry => relative(directory, entry.name ?? entry.path).split(sep).join('/'))
    let order
    try {
      order = playlistOrder(bytes, paths)
    } catch (error) {
      check(false, 422, error.message)
    }
    const tracks = order.map(({ index, expectedDurationMs }, i) => {
      const name = paths[index]
      const disc = name.includes('/') ? Number(discFolder.exec(name.split('/')[0])?.[1]) : 1
      check(disc, 422, 'Use numbered disc folders in the playlist.')
      return { ...files[index], expectedDurationMs, format: extname(name).slice(1).toLowerCase(), disc, track: i + 1 }
    })
    return { tracks, playlist: { path, stamp: source.stamp } }
  } finally {
    await source.file.close()
  }
}

export function audioTagReader() {
  const cache = new Map()
  return async (root, files, signal) => {
    const tags = []
    for (const entry of files) {
      signal.throwIfAborted()
      const name = entry.path ?? entry.name
      const source = await openSource(root, name)
      try {
        let tag = cache.get(source.path)
        if (tag?.stamp !== source.stamp) {
          const info = await audioInfo(source.file, signal, false)
          const { trackNumber, discNumber, trackTotal, discTotal, album, metadata } = info
          if (album?.length > 500 || metadata.authors.some(name => name.length > 500)) return null
          tag = { stamp: source.stamp, album, authors: metadata.authors, trackNumber, discNumber, trackTotal, discTotal }
          if (cache.size >= 2000) cache.delete(cache.keys().next().value)
          cache.set(source.path, tag)
        }
        if (!tag.album) return null
        const folder = discFolder.exec(entry.parts.at(-2) ?? '')
        tags.push({ ...tag, folderDisc: folder ? Number(folder[1]) : undefined })
      } finally {
        await source.file.close()
      }
    }
    const order = taggedTracks(tags)
    return order?.map(({ index, disc, track }) => {
      const entry = files[index]
      const format = extname(entry.path ?? entry.name).slice(1).toLowerCase()
      return { ...entry, format, disc, track, tagStamp: tags[index].stamp }
    })
  }
}

export async function hashFile(source, signal) {
  const hash = createHash('sha256')
  signal?.throwIfAborted()
  const stream = source.file.createReadStream({ autoClose: false, start: 0, signal })
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

export function localScans(db, { folders = [], mediaRoots, inboxes, interval = 0, directory, inspect, insert, changed, encoder, scanned }) {
  integer(interval, 0, 24 * 60)
  const jobs = new Map()
  const closing = new AbortController()
  const watched = new Set()
  const watchers = new Map()
  const pending = new Map()
  const orderByTags = audioTagReader()
  const unavailable = new Set()
  const retries = new Map()
  let timer
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_sources(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE,
      root TEXT NOT NULL, location TEXT NOT NULL, files TEXT NOT NULL,
      generation TEXT NOT NULL, available INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_folder_covers(
      book INTEGER PRIMARY KEY REFERENCES local_sources(book) ON DELETE CASCADE, stamp TEXT NOT NULL, jpeg BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS local_sources_lookup ON local_sources(root,location);
    CREATE TABLE IF NOT EXISTS local_scan_history(
      library INTEGER PRIMARY KEY REFERENCES local_libraries(id) ON DELETE CASCADE, summary TEXT NOT NULL
    );
    CREATE TEMP TABLE configured_roots(key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS local_hidden_media(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE
    );
    CREATE TEMP VIEW visible_local_books AS
      SELECT b.* FROM local_books b LEFT JOIN local_sources s ON s.book=b.id
      WHERE (s.book IS NULL OR (s.available=1 AND s.root IN (SELECT key FROM configured_roots)))
        AND b.id NOT IN (SELECT book FROM local_hidden_media);
  `)
  const changes = editionChanges(db, async (key, files) => {
    const root = roots.get(key)
    check(root, 409, 'Refresh the folder list.')
    if (root.mountId) await verifyMount(root)
    for (const file of files) {
      closing.signal.throwIfAborted()
      const source = await openSource(root.path, file.name, file.stamp).catch(() => {
        check(false, 409, 'The source changed. Scan this library again.')
      })
      await source.file.close()
    }
  })
  const { roots, handle: manageFolders, health: folderHealth } = localFolders(db, {
    folders, directory, mediaRoots, inboxes, canChange, reconfigure,
    status(id) {
      const scan = status(id)
      if (scan.state === 'completed') scan.pendingChanges = changes.count(id)
      return scan
    },
  })
  const ids = new Set()
  const counts = new Map()

  function rebuild() {
    ids.clear()
    counts.clear()
    watched.clear()
    for (const folder of roots.values()) {
      ids.add(folder.id)
      if (folder.watch) watched.add(folder.id)
      counts.set(folder.id, (counts.get(folder.id) ?? 0) + 1)
    }
  }
  rebuild()

  function canChange(id, removing) {
    check(!closing.signal.aborted, 503)
    check(!jobs.has(id), 409, 'Wait for the current scan to finish.')
    check(jobs.size < 2 || (removing && !counts.has(id)), 429, 'Wait for an active scan to finish.')
  }

  function reconfigure(id) {
    rebuild()
    clearTimeout(pending.get(id))
    pending.delete(id)
    retries.delete(id)
    unavailable.delete(id)
    for (const [path, watcher] of watchers) {
      if (watcher.id !== id) continue
      watcher.handle.close()
      watchers.delete(path)
    }
    if (ids.has(id)) start(id)
    changed(id)
  }

  const sourceByBook = db.prepare('SELECT * FROM local_sources WHERE book=?')
  const original = db.prepare('SELECT hash FROM local_ebook_sources WHERE book=?')
  const objects = join(directory, 'books', 'objects')
  const byHash = db.prepare('SELECT id FROM local_book_fingerprints WHERE library=? AND hash=?')
  const byPath = db.prepare('SELECT * FROM local_sources WHERE root=? AND location=? ORDER BY available DESC,book DESC LIMIT 1')
  const afterSeparator = String.fromCharCode(sep.charCodeAt(0) + 1)
  const priorAlbum = db.prepare(`SELECT location,files FROM local_sources
    WHERE root=? AND location>=? AND location<? AND available=1 AND json_array_length(files)>?
      AND EXISTS (SELECT 1 FROM json_each(files) WHERE value->>'name'=?)
    LIMIT 1`)
  const protect = db.prepare('UPDATE local_sources SET generation=? WHERE root=? AND location=? AND available=1 AND generation<>?')
  const protectTree = db.prepare(`UPDATE local_sources SET generation=?
    WHERE root=? AND instr(location,?)=1 AND available=1 AND generation<>?`)
  const populated = db.prepare('SELECT 1 FROM local_sources WHERE root=? AND available=1 LIMIT 1')
  const byName = db.prepare('SELECT 1 FROM local_books WHERE library=? AND name=?')
  const upsert = db.prepare(`INSERT INTO local_sources(book,root,location,files,generation,available) VALUES(?,?,?,?,?,1)
    ON CONFLICT(book) DO UPDATE SET root=excluded.root, location=excluded.location, files=excluded.files,
      generation=excluded.generation, available=1`)
  const history = db.prepare('SELECT summary FROM local_scan_history WHERE library=?')
  const save = db.prepare('INSERT OR REPLACE INTO local_scan_history(library,summary) VALUES(?,?)')
  const write = (summary) => save.run(summary.libraryId, JSON.stringify(summary))
  for (const row of db.prepare('SELECT summary FROM local_scan_history').all()) {
    const summary = JSON.parse(row.summary)
    if (summary.state === 'running') write({ ...summary, state: 'interrupted', finishedAt: now(), message: 'Rescan to finish indexing.' })
  }

  function queueChange(id, delay = 3000) {
    if (closing.signal.aborted || !watched.has(id)) return
    clearTimeout(pending.get(id))
    pending.set(id, setTimeout(() => {
      pending.delete(id)
      if (jobs.has(id) || jobs.size >= 2) return queueChange(id)
      try {
        start(id)
      } catch (error) {
        console.error('Could not start folder scan', id, error.code ?? error.name)
      }
    }, delay).unref())
  }

  async function observe(id, directory, generation) {
    const stat = await lstat(directory, { bigint: true })
    check(stat.isDirectory(), 409, 'Source folder changed')
    const identity = stat.dev + '/' + stat.ino
    const current = watchers.get(directory)
    if (current?.identity === identity) {
      current.generation = generation
      return
    }
    current?.handle.close()
    watchers.delete(directory)
    if (watchers.size >= 8192) {
      unavailable.add(id)
      return
    }
    try {
      const handle = watch(directory, { persistent: false }, (_, name) => {
        const watcher = watchers.get(directory)
        if (watcher?.handle !== handle) return
        if (!name || name === '.ignore' || name === '.enve-mount' || (!watcher.excluded && !name.startsWith('.'))) queueChange(id)
      })
      watchers.set(directory, { id, identity, generation, handle })
      handle.on('error', () => {
        if (watchers.get(directory)?.handle !== handle) return
        watchers.delete(directory)
        handle.close()
        unavailable.add(id)
      })
    } catch {
      unavailable.add(id)
    }
  }

  function status(id) {
    const library = db.prepare('SELECT name FROM local_libraries WHERE id=?').get(id)
    check(library && ids.has(id), 404, 'No source folders configured for this library')
    const previous = history.get(id)
    return {
      libraryId: id, state: 'idle', excludedFolders: 0, visited: 0, added: 0, matched: 0, missing: 0, errors: 0, skipped: 0,
      startedAt: null, finishedAt: null, message: '', issues: [],
      ...(previous && JSON.parse(previous.summary)), name: library.name,
      watching: watched.has(id), watchUnavailable: unavailable.has(id),
      folders: counts.get(id),
    }
  }

  function extendAlbum(folder, files, hash, bytes, info, name) {
    const source = byPath.get(folder.key, files[0].name)
    if (!source?.available) return
    const prior = JSON.parse(source.files)
    if (prior.length >= files.length || prior.some((file, i) =>
      file.name !== files[i].name || file.hash !== files[i].hash || file.bytes !== files[i].bytes)) return
    if (files.slice(prior.length).some(file => byPath.get(folder.key, file.name)?.available)) return

    const row = db.prepare(`SELECT * FROM local_books WHERE id=? AND library=? AND type='AUDIOBOOK'
      AND NOT EXISTS (SELECT 1 FROM local_record_merges WHERE book=local_books.id OR main=local_books.id)
      AND NOT EXISTS (SELECT 1 FROM local_file_originals WHERE book=local_books.id)
      AND NOT EXISTS (SELECT 1 FROM local_audio_tracks WHERE book=local_books.id)
      AND NOT EXISTS (SELECT 1 FROM local_hidden_media WHERE book=local_books.id)`).get(source.book, folder.id)
    if (!row || row.hash !== mediaFingerprint(prior)) return
    const file = (fileName, size) => card({ id: row.id, primaryFile: { id: row.id, bookType: row.type,
      fileName, extension: row.extension, fileSizeKb: Math.floor(size / 1024), addedOn: row.added } }).files[0]
    const before = { file: file(row.name, row.bytes), info: { ...JSON.parse(row.info), totalSizeBytes: row.bytes } }
    const filename = prior.length === 1 && !byName.get(folder.id, name) ? name : row.name
    const after = { file: file(filename, bytes), info }
    if (!extendRecording(db, before, after)) return
    db.prepare('UPDATE local_books SET name=?,hash=?,bytes=?,info=? WHERE id=?')
      .run(filename, hash, bytes, JSON.stringify(info), row.id)
    db.prepare('UPDATE editions SET version=? WHERE book=? AND file=? AND version=?')
      .run(after.file.version, row.id, row.id, before.file.version)
    db.prepare("UPDATE marks SET edition=? WHERE book=? AND kind='audio' AND edition=?")
      .run(after.file.version, row.id, before.file.version)
    return row.id
  }

  function index(folder, generation, files, location, hash, publication) {
    return transaction(db, () => {
      const existing = byHash.get(folder.id, hash)
      if (existing) {
        const source = sourceByBook.get(existing.id)
        if (!source || source.generation === generation) return { outcome: 'matched' }
        const ebook = original.get(existing.id)
        if (ebook && ebook.hash !== hash) return { outcome: 'matched' }
        upsert.run(existing.id, folder.key, location, JSON.stringify(files), generation)
        return { outcome: 'matched', book: existing.id }
      }
      const { name, type, extension, metadata, info, cover } = publication
      const bytes = files.reduce((total, file) => total + file.bytes, 0)
      if (type === 'AUDIOBOOK' && info.folderBased) {
        const book = extendAlbum(folder, files, hash, bytes, info, name)
        if (book) {
          upsert.run(book, folder.key, location, JSON.stringify(files), generation)
          return { outcome: 'matched', book }
        }
      }
      let unique = name
      let number = 1
      while (byName.get(folder.id, unique)) unique = basename(name, extname(name)) + ' (' + ++number + ').' + extension
      const { rendition, source } = publication
      const book = insert(folder.id, unique, extension, type, rendition?.bytes ?? bytes, rendition?.hash ?? hash,
        metadata, info, cover, source)
      upsert.run(book, folder.key, location, JSON.stringify(files), generation)
      return { outcome: 'added', book }
    })
  }

  async function processBook(folder, generation, group, signal, playlist) {
    async function verifySource() {
      if (folder.mountId) await verifyMount(folder)
      if (!playlist) return
      const source = await openSource(folder.path, playlist.path, playlist.stamp)
      await source.file.close()
    }
    const location = group[0].name
    const previous = byPath.get(folder.key, location)
    const prior = previous && JSON.parse(previous.files)
    const files = []
    const items = []
    for (const entry of group) {
      signal.throwIfAborted()
      const source = await openSource(folder.path, entry.name, entry.tagStamp)
      try {
        const cached = prior?.[files.length]
        const same = cached?.name === entry.name && cached.stamp === source.stamp
        const hash = same ? cached.hash : await hashFile(source, signal)
        check(stamp(await lstat(source.path, { bigint: true })) === source.stamp, 409, 'File changed during scan')
        files.push({ name: entry.name, stamp: source.stamp, bytes: source.bytes, hash })
      } finally {
        await source.file.close()
      }
    }
    const hash = mediaFingerprint(files)
    const existing = byHash.get(folder.id, hash)
    if (existing) {
      if (group.some(entry => entry.expectedDurationMs)) {
        const info = JSON.parse(db.prepare('SELECT info FROM local_books WHERE id=?').get(existing.id).info)
        for (const [i, entry] of group.entries())
          checkTrackDuration(entry.expectedDurationMs, info.tracks?.[i]?.durationMs ?? info.durationMs, i)
      }
      await verifySource()
      return index(folder, generation, files, location, hash)
    }
    const discs = Map.groupBy(group, entry => entry.disc)
    for (const [i, entry] of group.entries()) {
      signal.throwIfAborted()
      const source = await openSource(folder.path, entry.name, files[i].stamp)
      try {
        if (conversion.formats.includes(entry.extension)) {
          return await stageEbook(source.file, entry.name, source.bytes, hash, objects, signal, async publication => {
            check(stamp(await lstat(source.path, { bigint: true })) === source.stamp, 409, 'File changed during scan')
            signal.throwIfAborted()
            await verifySource()
            const { rendition } = publication
            if (byHash.get(folder.id, rendition.hash)) return { outcome: 'matched' }
            const object = join(objects, rendition.hash)
            let linked = false
            try {
              try {
                linkSync(rendition.staged, object)
                linked = true
              } catch (error) {
                if (error.code !== 'EEXIST') throw error
              }
              return index(folder, generation, files, location, hash, publication)
            } catch (error) {
              if (linked) unlinkSync(object)
              throw error
            }
          })
        }
        const item = await inspect(source, entry, signal, !items[0]?.cover)
        if (entry.expectedDurationMs) checkTrackDuration(entry.expectedDurationMs, item.info.durationMs, i)
        if (entry.type === 'AUDIOBOOK' && entry.parent !== folder.path && entry.extension !== 'm4b')
          checkTrackTotals(item, group.length, discs.size, discs.get(entry.disc).length)
        if (items.length && item.cover) items[0].cover = item.cover
        items.push({ ...item, bytes: files[i].bytes })
        check(stamp(await lstat(source.path, { bigint: true })) === source.stamp, 409, 'File changed during scan')
      } finally {
        await source.file.close()
      }
    }
    const publication = items[0]
    if (group.length > 1) {
      const title = basename(group[0].parent)
      publication.name = title + '.' + publication.extension
      Object.assign(publication, audioAlbum(title, items))
    }
    if (prior && files.length > prior.length) {
      for (const file of files) {
        signal.throwIfAborted()
        const current = await openSource(folder.path, file.name, file.stamp)
        await current.file.close()
      }
    }
    signal.throwIfAborted()
    await verifySource()
    return index(folder, generation, files, location, hash, publication)
  }

  const cachedArt = db.prepare('SELECT stamp FROM local_folder_covers WHERE book=?')
  const removeArt = db.prepare('DELETE FROM local_folder_covers WHERE book=?')
  const saveArt = db.prepare(`INSERT INTO local_folder_covers VALUES(?,?,?)
    ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp,jpeg=excluded.jpeg`)

  async function syncCover(folder, book, path, audio, signal) {
    const cached = cachedArt.get(book)
    if (!path) {
      if (cached) removeArt.run(book)
      return
    }
    const source = await openSource(folder.path, path)
    try {
      if (source.stamp === cached?.stamp) return
      check(source.bytes <= maxCoverBytes, 413)
      const bytes = Buffer.alloc(source.bytes)
      const { bytesRead } = await source.file.read(bytes, 0, source.bytes, 0)
      check(bytesRead === source.bytes, 409)
      const jpeg = await encoder.artwork(bytes, audio, signal)
      signal.throwIfAborted()
      check(jpeg && stamp(await lstat(source.path, { bigint: true })) === source.stamp, 422)
      if (sourceByBook.get(book)?.root === folder.key) saveArt.run(book, source.stamp, jpeg)
    } finally {
      await source.file.close()
    }
  }

  async function walk(folder, generation, summary, signal) {
    const queue = [folder.path]
    let entries = 0
    let lastWrite = Date.now()
    let rootPopulated = false
    const uncertain = 'unreadable-' + generation

    function report(name, reason) {
      summary.errors++
      if (summary.issues.length < 10) summary.issues.push({ name: basename(name), reason })
    }

    async function add(group, images, single, playlist) {
      try {
        const { outcome, book } = await processBook(folder, generation, group, signal, playlist)
        summary[outcome]++
        if (book && encoder) {
          const first = group[0]
          const title = group.length === 1 ? basename(first.name, extname(first.name)) : basename(first.parent)
          const generic = single && first.parent !== folder.path
          const image = images.get(title.toLowerCase()) ?? (generic && (images.get('cover') ?? images.get('folder')))
          try {
            await syncCover(folder, book, image, first.type === 'AUDIOBOOK', signal)
          } catch (error) {
            signal.throwIfAborted()
            if (error.code?.startsWith('ERR_SQLITE') || error instanceof TypeError) throw error
            report(image, error.status === 413 ? 'Cover exceeds 4 MiB' : 'Could not read cover')
          }
        }
        if (book) scanned?.(book)
      } catch (error) {
        signal.throwIfAborted()
        if (error.code?.startsWith('ERR_SQLITE') || error instanceof TypeError) throw error
        if (error.message === mountError) throw error
        for (const entry of group) protect.run(uncertain, folder.key, entry.name, generation)
        const reason = error.status === 409 || error.status === 412 ? 'Changed during scan'
          : error.status === 503 ? (group[0].type === 'CBX' ? 'Comic reader unavailable' : 'Audio probe unavailable')
            : error.code === 'incomplete_audio' || error.code === 'ebook_conversion' ? error.message
              : conversion.formats.includes(group[0].extension) && error.status === 413 ? 'Ebook conversion limit is 64 MiB' : 'Could not read media'
        report(group.length === 1 ? group[0].name : group[0].parent, reason)
      }
      if (Date.now() - lastWrite >= 250) {
        write(summary)
        lastWrite = Date.now()
      }
    }

    async function read(directory, parentList = false) {
      const audio = []
      const separate = []
      const playlists = []
      const discs = []
      const titles = []
      let unfinished = false
      const images = new Map()
      try {
        check(await realpath(directory) === directory, 409, 'Source folder changed')
        if (folder.watch) await observe(folder.id, directory, generation)
        const excluded = directory !== folder.path && await ignoredDirectory(directory)
        const watcher = watchers.get(directory)
        if (watcher) watcher.excluded = excluded
        if (excluded) {
          summary.excludedFolders++
          return { excluded: true }
        }
        for await (const entry of await opendir(directory)) {
          signal.throwIfAborted()
          check(++entries <= 1000000, 413, 'Too many entries in a source folder')
          if (entry.name.startsWith('.') || entry.isSymbolicLink() || /[\\\x00-\x1f]/.test(entry.name)) continue
          if (entry.isDirectory() && ignoredName(entry.name)) {
            summary.excludedFolders++
            continue
          }
          if (directory === folder.path) rootPopulated = true
          const path = join(directory, entry.name)
          if (entry.isDirectory()) {
            check(queue.length + discs.length < 100000, 413, 'Too many folders')
            if (directory !== folder.path && discFolder.test(entry.name)) discs.push(path)
            else queue.push(path)
            continue
          }
          if (!entry.isFile()) continue
          const extension = extname(path).slice(1).toLowerCase()
          const type = formats.get(extension) ?? (['cbr', 'cb7'].includes(extension) ? 'CBX' : undefined)
          if (!type) {
            if (directory !== folder.path && (extension === 'm3u' || extension === 'm3u8')) {
              if (playlists.length < 2) playlists.push(relative(folder.path, path))
              continue
            }
            if (directory !== folder.path && unfinishedTrack(entry.name)) unfinished = true
            if (encoder && ['jpg', 'jpeg', 'png', 'webp'].includes(extension)) {
              check(images.size < 100000, 413, 'Too many covers in one directory')
              const stem = basename(entry.name, extname(entry.name)).toLowerCase()
              const previous = images.get(stem)
              if (!previous || path < previous) images.set(stem, path)
              continue
            }
            summary.skipped++
            continue
          }
          summary.visited++
          const name = relative(folder.path, path)
          const item = { name, type, extension, parts: name.split(sep), parent: directory }
          if (type === 'AUDIOBOOK' && extension !== 'm4b') {
            check(audio.length < 20000, 413, 'Too many audio files in one directory')
            audio.push(item)
          } else {
            check(titles.length + separate.length < 100000, 413, 'Too many books in one directory')
            if (extension === 'm4b') separate.push(item)
            else titles.push(item)
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        if (directory === folder.path || !['EACCES', 'EPERM', 'ENOENT', 'EIO', 'ESTALE', 'ENOTDIR'].includes(error.code)) throw error
        protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
        if (folder.watch) unavailable.add(folder.id)
        report(directory, 'Could not read folder')
        return
      }
      const target = playlists.length || parentList ? audio : titles
      for (const entry of separate) target.push(entry)
      for (const item of titles) await add([item], images, titles.length === 1 && !audio.length && !discs.length)
      return { audio, discs, images, titles: titles.length, unfinished, playlists }
    }

    async function addAudio(audio, directory, { images, titles, playlists }) {
      const candidate = audio.length > 0 && audio.length <= 500 && directory !== folder.path
      if (candidate) {
        const parent = discFolder.test(basename(directory)) && dirname(directory) !== folder.path ? dirname(directory) : directory
        const album = relative(folder.path, parent)
        // Bound the indexed path prefix to this album, including sibling discs.
        const prior = priorAlbum.get(folder.key, album + sep, album + afterSeparator, audio.length, audio[0].name)
        if (prior) {
          const names = new Set(JSON.parse(prior.files).map(file => file.name))
          if (audio.every(entry => names.has(entry.name))) {
            protect.run(uncertain, folder.key, prior.location, generation)
            report(parent, 'Missing audiobook tracks. Restore the full set and scan again.')
            return
          }
        }
      }
      if (playlists.length) {
        let ordered
        try {
          ordered = await playlistTracks(folder.path, relative(folder.path, directory), playlists, audio, signal)
        } catch (error) {
          signal.throwIfAborted()
          if (error instanceof TypeError) throw error
          protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
          report(directory, error.status === 422 ? error.message : 'Could not verify the playlist. Scan again.')
          return
        }
        return add(ordered.tracks, images, !titles, ordered.playlist)
      }
      if (candidate && audio.length > 1) {
        let tracks
        try { tracks = orderedTracks(audio) } catch (error) {
          if (error.code !== 'audio_order') throw error
          if (error.numbered) {
            protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
            report(directory, 'Check for missing or repeated track and disc numbers.')
            return
          }
          // Keep previously indexed individual editions and their reading histories intact.
          let grouped = false
          const standalone = audio.some(item => {
            const prior = byPath.get(folder.key, item.name)
            if (!prior?.available) return false
            if (JSON.parse(prior.files).length === 1) return true
            grouped = true
            return false
          })
          if (!standalone) {
            try {
              tracks = await orderByTags(folder.path, audio, signal)
            } catch (failure) {
              signal.throwIfAborted()
              if (failure instanceof TypeError || failure.code?.startsWith('ERR_SQLITE')) throw failure
              if (failure.code === 'incomplete_audio' || failure.status !== 422) {
                protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
                report(directory, failure.code === 'incomplete_audio' ? failure.message : 'Could not verify audiobook tracks. Scan again.')
                return
              }
            }
          }
          if (!tracks && grouped) {
            protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
            report(directory, 'The audiobook order changed. Check the track tags and scan again.')
            return
          }
        }
        if (tracks) return add(tracks, images, !titles)
      }
      for (const item of audio) await add([item], images, !titles && audio.length === 1)
    }

    while (queue.length) {
      signal.throwIfAborted()
      const directory = queue.pop()
      const contents = await read(directory)
      if (!contents || contents.excluded) continue
      const { audio, discs } = contents
      if (contents.unfinished) {
        protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
        report(directory, 'Missing audiobook tracks. Finish the pending download and scan again.')
        continue
      }
      const listed = contents.playlists.length > 0
      if (!listed || !discs.length) await addAudio(audio, directory, contents)
      if (listed && !discs.length) continue
      if (!audio.length && discs.length === 1 && Number(discFolder.exec(basename(discs[0]))[1]) > 1) {
        protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
        report(directory, 'Missing audiobook tracks. Restore the full set and scan again.')
        continue
      }
      if (!listed && (audio.length || discs.length < 2 || discs.length > 500)) {
        queue.push(...discs)
        continue
      }
      if (discs.length > 500) {
        protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
        report(directory, 'Use at most 500 disc folders per playlist.')
        continue
      }
      const tracks = [...audio]
      let complete = true
      let excludedDisc = false
      for (const disc of discs) {
        const child = await read(disc, listed)
        if (child?.excluded) {
          excludedDisc = true
          continue
        }
        if (!child?.audio.length || child.unfinished || child.playlists.length) complete = false
        if (!child) continue
        queue.push(...child.discs)
        check(tracks.length + child.audio.length <= 20000, 413, 'Too many disc tracks')
        for (const item of child.audio) tracks.push({ ...item, parent: directory })
      }
      if (excludedDisc) continue
      if (complete) await addAudio(tracks, directory, contents)
      else {
        protectTree.run(uncertain, folder.key, relative(folder.path, directory) + sep, generation)
        report(directory, 'Check for incomplete discs. Put one playlist at the top of the audiobook folder.')
      }
    }
    check(rootPopulated || !populated.get(folder.key), 409, 'Previously indexed folder is empty')
    check(await realpath(folder.path) === folder.path, 409, 'Source folder changed')
  }

  async function run(summary) {
    const id = summary.libraryId
    const generation = randomUUID()
    const { signal } = closing
    unavailable.delete(id)
    try {
      const sources = [...roots.values()].filter(folder => folder.id === id)
      const identities = new Map()
      for (const folder of sources) identities.set(folder, await verifyMount(folder))
      for (const folder of sources) {
        signal.throwIfAborted()
        await walk(folder, generation, summary, signal)
      }
      for (const folder of sources) {
        check(roots.get(folder.key) === folder && await verifyMount(folder) === identities.get(folder),
          409, 'Source folder changed')
      }
      signal.throwIfAborted()
      summary.missing = Number(db.prepare(`UPDATE local_sources SET available=0
        WHERE available=1 AND generation NOT IN (?,?) AND root IN (SELECT key FROM configured_roots)
          AND book IN (SELECT id FROM local_books WHERE library=?)`).run(generation, 'unreadable-' + generation, id).changes)
      for (const [directory, watcher] of watchers) {
        if (watcher.id !== id || watcher.generation === generation) continue
        watcher.handle.close()
        watchers.delete(directory)
      }
      retries.delete(id)
      summary.state = 'completed'
      if (summary.errors) summary.message = 'Some files could not be read. Check the files and scan again.'
    } catch (error) {
      if (watched.has(id)) {
        unavailable.add(id)
        const attempts = retries.get(id) ?? 0
        if (!pending.has(id) && attempts < 5 && [mountError, 'Source folder unavailable', 'Source folder changed'].includes(error.message)) {
          retries.set(id, attempts + 1)
          queueChange(id, 3000 * 2 ** attempts)
        }
      }
      summary.state = signal.aborted ? 'interrupted' : 'failed'
      summary.message = signal.aborted ? 'Rescan to finish indexing.'
        : error.message === mountError ? mountError
        : error.message === 'Previously indexed folder is empty' ? 'A previously indexed folder is empty. Check its mount and try again.'
          : 'Check the configured folders and their read permissions, then retry.'
      if (!signal.aborted) console.error('Library scan failed', id, error.code ?? error.name)
    } finally {
      summary.finishedAt = now()
      write(summary)
      changed(id)
    }
  }

  function start(id) {
    const current = status(id)
    if (jobs.has(id)) return current
    check(!closing.signal.aborted && jobs.size < 2, 429, 'A library scan is already in progress')
    const summary = {
      libraryId: id, state: 'running', excludedFolders: 0, visited: 0, added: 0, matched: 0, missing: 0, skipped: 0,
      errors: 0, startedAt: now(), finishedAt: null, message: '', issues: [],
    }
    write(summary)
    jobs.set(id, run(summary)
      .catch(error => console.error('Could not save scan result', id, error.code ?? error.name))
      .finally(() => jobs.delete(id)))
    return status(id)
  }

  async function media(row, track, requestedOriginal = false) {
    const source = sourceByBook.get(row.id)
    if (!source) return
    const root = roots.get(source.root)
    const files = JSON.parse(source.files)
    const file = files[track]
    check(root?.id === row.library && source.available && file, 404, 'Media unavailable')
    try {
      if (root.mountId) await verifyMount(root).catch(() => check(false, 404, 'Source file unavailable'))
      const opened = await openSource(root.path, file.name, file.stamp)
      if (roots.get(source.root) !== root) {
        await opened.file.close()
        check(false, 404, 'Media unavailable')
      }
      if (!requestedOriginal && row.type === 'EPUB' && original.get(row.id)) {
        await opened.file.close()
        return
      }
      return { ...opened, extension: extname(file.name).slice(1).toLowerCase(), hash: file.hash }
    } catch (error) {
      if (error.status) throw error
      check(false, 404, 'Source file unavailable')
    }
  }

  let scheduled
  async function refresh(all = false) {
    let complete = true
    for (const id of [...ids]) {
      if (closing.signal.aborted) return
      if (!all && !interval && !watched.has(id)) continue
      while (!jobs.has(id) && jobs.size >= 2) await Promise.race(jobs.values())
      if (closing.signal.aborted) return
      if (!ids.has(id)) continue
      if (!jobs.has(id) && db.prepare('SELECT 1 FROM local_libraries WHERE id=?').get(id)) start(id)
      await jobs.get(id)
      if (all && (!ids.has(id) || status(id).state !== 'completed')) complete = false
    }
    return complete
  }
  return {
    metadataPage: scannedMetadata(db, roots, openSource, stamp),
    ids, counts, media, status, start, sourceByBook, manageFolders, folderHealth, changes, scanAll: () => refresh(true),
    listen() {
      if (mediaRoots?.length || (roots.size && (interval || watched.size))) {
        const scan = () => {
          scheduled ??= refresh().catch(() => console.error('Scheduled library scan failed')).finally(() => { scheduled = null })
        }
        timer = setInterval(scan, (interval || 60) * 60000).unref()
        scan()
      }
    },
    async close() {
      clearInterval(timer)
      closing.abort()
      for (const timeout of pending.values()) clearTimeout(timeout)
      await Promise.allSettled([...jobs.values(), scheduled])
      for (const watcher of watchers.values()) watcher.handle.close()
      watchers.clear()
    },
  }
}
