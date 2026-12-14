import { lstatSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { check, digest, transaction } from './common.mjs'
import { mayRelocate } from './file-relocation.mjs'
import { hashFile, openSource, stamp } from './local-scans.mjs'

export function localRelocation(db, directory, accounts, changed) {
  const objects = join(directory, 'books', 'objects')
  const source = db.prepare(`SELECT b.id,b.name,b.library,b.bytes,b.hash,b.metadata,s.book AS indexed,o.hash AS original,o.bytes AS originalBytes,
    e.hash AS ebook,e.bytes AS ebookBytes
    FROM visible_local_books b LEFT JOIN local_sources s ON s.book=b.id LEFT JOIN local_file_originals o ON o.book=b.id
    LEFT JOIN local_ebook_sources e ON e.book=b.id WHERE b.id=?`)
  const tracks = db.prepare('SELECT hash,bytes FROM local_audio_tracks WHERE book=? ORDER BY position')
  const originals = db.prepare('SELECT hash,bytes FROM local_track_originals WHERE book=? ORDER BY position')
  const conflict = db.prepare('SELECT f.id FROM local_book_fingerprints f JOIN local_books b ON b.id=f.id ' +
    'WHERE f.library=? AND (f.hash IN (?,?,?) OR b.name=?) ORDER BY f.id')
  const combined = db.prepare('SELECT 1 FROM local_record_merges WHERE book=? OR main=?')
  const move = db.prepare('UPDATE local_books SET library=? WHERE id=? AND library=?')

  function review(user, { bookIds, libraryId, folderId }) {
    const account = accounts.get(user)
    check(account && mayRelocate(account), 403, 'Library management access required')
    const libraries = new Map(account.assignedLibraries.map(row => [row.id, row.name]))
    check(folderId === libraryId && libraries.has(libraryId), 404, 'Destination unavailable')
    const versions = [user, libraryId, libraries.get(libraryId)]
    const names = new Set()
    const hashes = new Set()
    const ready = []
    const items = bookIds.map(id => {
      const book = source.get(id)
      check(book && libraries.has(book.library), 404, 'Book unavailable')
      const parts = tracks.all(id)
      const item = { id, title: JSON.parse(book.metadata).title, fileCount: parts.length || 1 }
      versions.push([book, libraries.get(book.library)])
      if (book.library === libraryId) return { ...item, status: 'already-there' }
      if (combined.get(id, id)) return { ...item, status: 'unavailable',
        reason: 'Undo the duplicate combination before moving this copy to another library.' }
      if (book.indexed) return { ...item, status: 'unavailable', fileCount: 0,
        reason: 'This book belongs to a read-only folder. It stays in its scanned library.' }
      const collisions = conflict.all(libraryId, book.hash, book.original, book.ebook, book.name)
      versions.push(collisions)
      if (collisions.length || hashes.has(book.hash) || hashes.has(book.original) || hashes.has(book.ebook) || names.has(book.name))
        return { ...item, status: 'conflict', reason: 'Another edition in this move or library has the same name or content.' }
      const files = parts.length ? parts : [{ hash: book.hash, bytes: book.bytes }]
      if (book.original) {
        if (parts.length) files.push(...originals.all(id))
        else files.push({ hash: book.original, bytes: book.originalBytes })
      }
      if (book.ebook) files.push({ hash: book.ebook, bytes: book.ebookBytes })
      for (const file of files) {
        let stat
        try {
          stat = lstatSync(join(objects, file.hash), { bigint: true })
        } catch (error) {
          if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error
        }
        if (!stat?.isFile() || stat.size !== BigInt(file.bytes))
          return { ...item, status: 'unavailable', reason: 'Check the file in managed storage.' }
        file.stamp = stamp(stat)
      }
      ready.push({ ...book, files })
      versions.push(files)
      names.add(book.name)
      hashes.add(book.hash)
      if (book.original) hashes.add(book.original)
      if (book.ebook) hashes.add(book.ebook)
      return { ...item, status: 'ready', destination: book.name }
    })
    return { items, ready, revision: digest(JSON.stringify([versions, items])) }
  }

  return async function relocate(user, request, signal) {
    const { items, ready, revision } = review(user, request)
    if (!request.revision) return { items, revision }
    check(revision === request.revision, 409, 'Review the updated move')
    if (!ready.length) return { items }
    const root = await realpath(objects)
    for (const part of ready.flatMap(book => book.files)) {
      signal.throwIfAborted()
      const file = await openSource(root, part.hash, part.stamp).catch(() => null)
      check(file, 409, 'Managed media changed. Review the move again.')
      try {
        check(await hashFile(file, signal) === part.hash, 422, 'The file failed verification. Restore it before moving.')
      } finally {
        await file.file.close()
      }
    }
    signal.throwIfAborted()
    transaction(db, () => {
      check(review(user, request).revision === revision, 409, 'Review the updated move')
      for (const book of ready) check(move.run(request.libraryId, book.id, book.library).changes === 1, 409)
    })
    for (const library of new Set([request.libraryId, ...ready.map(book => book.library)])) changed(library)
    for (const item of items) if (item.status === 'ready') item.status = 'moved'
    return { items }
  }
}
