import { linkSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { check, digest, transaction } from './common.mjs'
import { inspectComic } from './local-comic.mjs'
import { inspectEpub } from './local-epub.mjs'
import { hashFile, openSource, stamp } from './local-scans.mjs'
import { embeddedChanges } from './embedded-fields.mjs'
import { audioLimit, audioTagReview, taggable } from './audio-tags.mjs'
import { mediaFingerprint } from './local-audio.mjs'
import { reviewArtwork, rewriteArchive } from './embedded-archive.mjs'

const maxBytes = 250 * 1024 * 1024
const stale = 'This edition changed. Review it again before writing.'
const damaged = 'The stored file failed verification. Check the library backup.'

async function verified(root, name, signal, expected, limit = maxBytes) {
  const source = await openSource(root, name).catch(() => null)
  check(source, 409, damaged)
  try {
    check(source.bytes <= limit, 413, limit === maxBytes ? 'Metadata writeback is limited to 250 MiB per file' : 'Audiobooks are limited to 8 GiB')
    const hash = await hashFile(source, signal)
    if (expected) check(hash === expected.hash && source.bytes === expected.bytes, 409, damaged)
    return { hash, bytes: source.bytes, stamp: source.stamp, path: source.path }
  } finally {
    await source.file.close()
  }
}

export function localEmbedded(db, directory, requireAdmin, changed, encoder) {
  const books = join(directory, 'books')
  const objects = join(books, 'objects')
  const current = db.prepare('SELECT b.*,s.book AS scanned FROM visible_local_books b ' +
    'LEFT JOIN local_sources s ON s.book=b.id WHERE b.id=?')
  const original = db.prepare('SELECT hash,bytes FROM local_file_originals WHERE book=?')
  const tracks = db.prepare('SELECT hash,bytes,extension FROM local_audio_tracks WHERE book=? ORDER BY position')
  const originals = db.prepare('SELECT hash,bytes FROM local_track_originals WHERE book=? ORDER BY position')
  const artwork = db.prepare('SELECT revision,jpeg FROM local_cover_edits WHERE book=?')
  const conflicts = db.prepare('SELECT 1 FROM local_book_fingerprints WHERE library=? AND hash=? AND id<>?')
  const update = db.prepare('UPDATE local_books SET hash=?,bytes=?,info=? WHERE id=?')
  let busy = false
  let reviews = 0

  // Old generated copies can still be in use by open readers or a snapshot until restart.
  db.exec('CREATE TABLE IF NOT EXISTS local_generated_files(hash TEXT PRIMARY KEY)')
  if (lstatSync(books, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of readdirSync(books, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\.embed-[a-zA-Z0-9]{6}$/.test(entry.name)) continue
      const path = join(books, entry.name)
      try {
        for (const file of readdirSync(path, { withFileTypes: true }))
          if (file.isFile() && /^edition(-\d{1,3})?$/.test(file.name)) unlinkSync(join(path, file.name))
        rmdirSync(path)
      } catch {
        continue
      }
    }
  }
  const unused = db.prepare('SELECT hash FROM local_generated_files g ' +
    'WHERE NOT EXISTS(SELECT 1 FROM local_books WHERE hash=g.hash) ' +
    'AND NOT EXISTS(SELECT 1 FROM local_file_originals WHERE hash=g.hash) ' +
    'AND NOT EXISTS(SELECT 1 FROM local_audio_tracks WHERE hash=g.hash) ' +
    'AND NOT EXISTS(SELECT 1 FROM local_track_originals WHERE hash=g.hash)')
  for (const { hash } of unused.all()) {
    if (!/^[a-f0-9]{64}$/.test(hash)) continue
    try {
      unlinkSync(join(objects, hash))
    } catch (error) {
      if (error.code !== 'ENOENT') continue
    }
    db.prepare('DELETE FROM local_generated_files WHERE hash=?').run(hash)
  }

  return async function embedded(user, id, body, signal, verify, manifest) {
    function state() {
      signal.throwIfAborted()
      verify()
      requireAdmin(user)
      const row = current.get(id)
      check(row, 404, 'Edition unavailable')
      check(!row.scanned, 409, 'Books in scanned folders are read-only')
      check(['epub', 'cbz'].includes(row.extension) || taggable(row), 415, 'Select a managed EPUB, CBZ or supported audiobook')
      const prior = original.get(id)
      const parts = tracks.all(id)
      const cover = artwork.get(id)
      const chapters = row.type === 'AUDIOBOOK' && db.prepare(
        'SELECT media,generation,chapters IS NOT NULL AS edited FROM audio_chapters WHERE book=?').get(id)
      const revision = digest(JSON.stringify([id, row.hash, row.name, row.library, row.metadata, prior?.hash, parts, cover?.revision, chapters]))
      return { row, prior, revision, parts, cover, chapters }
    }

    const { row, prior, revision, parts, cover, chapters } = state()
    const format = row.extension
    if (body) {
      check(['write', 'restore'].includes(body.action) && Object.keys(body).every(key =>
        key === 'action' || key === 'revision' || (body.action === 'write' && key === 'fields')))
      check(body.revision === revision, 409, stale)
      check(!busy, 409, 'Another file is being written. Try again shortly.')
      busy = true
    } else {
      check(reviews < 2, 429, 'Two file reviews are already running. Try again shortly.')
      reviews++
    }

    const audio = row.type === 'AUDIOBOOK'
    const restore = body?.action === 'restore'
    const limit = audio ? audioLimit : maxBytes
    const inspect = path => format === 'epub' ? inspectEpub(path) : inspectComic(path, format, signal)
    const ensureCurrent = () => check(state().revision === revision, 409, stale)
    let temporary
    try {
      const root = await realpath(objects)
      const files = []
      for (const part of parts.length ? parts : [row]) {
        const file = await verified(root, part.hash, signal, part, limit)
        files.push({ ...file, extension: part.extension })
      }
      check(mediaFingerprint(files) === row.hash, 409, damaged)
      const metadata = JSON.parse(row.metadata)
      let source, review
      if (!restore) {
        if (audio) {
          const media = chapters?.edited ? await manifest() : null
          const names = parts.length ? JSON.parse(row.info).tracks.map(track => track.fileName) : [row.name]
          review = await audioTagReview(files, metadata, cover?.jpeg, signal, media?.chaptersEdited ? media : null, names)
        } else {
          source = await inspect(files[0].path)
          const changes = embeddedChanges(format, source.metadata, metadata)
          const art = encoder && cover?.jpeg &&
            await reviewArtwork(files[0].path, format, source.info, cover.jpeg, encoder, signal)
          if (art?.change) changes.unshift(art.change)
          review = { changes, coverNotice: art?.coverNotice, replacement: art?.replacement }
        }
      }
      ensureCurrent()
      if (!body) return { filename: row.name, format, revision, changes: review.changes,
        canRestore: Boolean(prior), coverNotice: review.coverNotice, ...(audio && { audio: review.audio }) }

      let next, info
      if (restore) {
        check(prior, 409, 'There is no earlier file to restore')
        next = []
        for (const part of parts.length ? originals.all(id) : [prior])
          next.push(await verified(root, part.hash, signal, part, limit))
        check(next.length === files.length && mediaFingerprint(next) === prior.hash, 409, damaged)
        if (!audio) info = (await inspect(next[0].path)).info
      } else {
        temporary = await mkdtemp(join(await realpath(books), '.embed-'))
        const fields = body.fields
        if (audio) {
          next = await review.write(temporary, fields, verified)
        } else {
          const { changes } = review
          check(Array.isArray(fields) && fields.length && fields.length <= changes.length)
          const edits = changes.filter(change => fields.includes(change.key))
          check(edits.length === fields.length, 400, 'Choose changed fields only')
          const target = join(temporary, 'edition')
          const replacement = fields.includes('cover') ? review.replacement : null
          await rewriteArchive(files[0].path, target, format, source.info, edits.filter(c => c.key !== 'cover'), signal, replacement)
          next = [await verified(temporary, 'edition', signal)]
          const publication = await inspect(target)
          info = publication.info
          const remaining = embeddedChanges(format, publication.metadata, metadata)
          const expected = changes.filter(change => change.key !== 'cover' && !fields.includes(change.key))
          check(JSON.stringify(remaining) === JSON.stringify(expected), 422, 'The file cannot represent these fields without other changes')
          if (format === 'epub') {
            check(info.coverPath === (replacement?.name ?? source.info.coverPath) &&
              JSON.stringify(info.spine) === JSON.stringify(source.info.spine) &&
              JSON.stringify(info.toc) === JSON.stringify(source.info.toc), 422, 'The EPUB reading order or cover reference changed')
          }
          check(info?.count === source.info?.count && info?.coverPage === source.info?.coverPage &&
            info?.direction === source.info?.direction, 422, 'The page layout changed')
        }
        for (const [i, entry] of next.entries()) {
          if (entry === files[i]) continue
          const existing = lstatSync(join(root, entry.hash), { throwIfNoEntry: false })
          if (existing) {
            check(existing.isFile(), 409, damaged)
            next[i] = await verified(root, entry.hash, signal, entry, limit)
          }
        }
      }
      const hash = mediaFingerprint(next)
      const bytes = next.reduce((sum, part) => sum + part.bytes, 0)
      check(bytes <= limit, 413, 'The updated file exceeds the library size limit')
      if (audio) {
        info = JSON.parse(row.info)
        if (parts.length) info.tracks.forEach((track, i) => { track.fileSizeBytes = next[i].bytes })
      }
      transaction(db, () => {
        ensureCurrent()
        for (const entry of [...files, ...next]) {
          const stat = lstatSync(entry.path, { bigint: true, throwIfNoEntry: false })
          check(stat?.isFile() && stamp(stat) === entry.stamp, 409, stale)
        }
        check(!conflicts.get(row.library, hash, id), 409, 'Another book in this library has the same file')
        if (restore) db.prepare('DELETE FROM local_file_originals WHERE book=?').run(id)
        else {
          if (!prior) {
            db.prepare('INSERT INTO local_file_originals(book,hash,bytes) VALUES(?,?,?)').run(id, row.hash, row.bytes)
            if (parts.length) db.prepare('INSERT INTO local_track_originals SELECT book,position,hash,bytes FROM local_audio_tracks WHERE book=?').run(id)
          }
          const published = new Set()
          for (const part of next) {
            if (part.path === join(root, part.hash) || published.has(part.hash)) continue
            linkSync(part.path, join(root, part.hash))
            published.add(part.hash)
            db.prepare('INSERT OR IGNORE INTO local_generated_files VALUES(?)').run(part.hash)
          }
        }
        if (parts.length) {
          const save = db.prepare('UPDATE local_audio_tracks SET hash=?,bytes=? WHERE book=? AND position=?')
          next.forEach((part, i) => check(save.run(part.hash, part.bytes, id, i).changes === 1, 409, stale))
        }
        update.run(hash, bytes, JSON.stringify(info), id)
      })
      changed(row.library)
      return { status: restore ? 'restored' : 'written' }
    } finally {
      if (body) busy = false
      else reviews--
      if (temporary) await rm(temporary, { recursive: true, force: true })
    }
  }
}
