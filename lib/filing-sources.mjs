import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { check, digest, transaction } from './common.mjs'
import { hashFile, openSource, stamp } from './local-scans.mjs'

const stale = 'The files or selection changed. Review the storage choice again.'

async function verified(root, name, part, signal) {
  const source = await openSource(root, name).catch(() => null)
  if (!source) return
  try {
    if (source.bytes === part.bytes && await hashFile(source, signal) === part.hash) return source.stamp
  } catch (error) {
    signal.throwIfAborted()
    if (!error.code) throw error
  } finally {
    await source.file.close()
  }
}

export function filingSources(db, { root, objects, book, entries }) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_filing_sources(
    book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, folder TEXT NOT NULL, hash TEXT NOT NULL, name TEXT NOT NULL, stamp TEXT NOT NULL,
    PRIMARY KEY(book,position)
  ) WITHOUT ROWID`)
  const find = db.prepare('SELECT * FROM local_filing_sources WHERE book=? AND position=?')
  const selected = db.prepare('SELECT * FROM local_filing_sources WHERE book=? ORDER BY position')
  const reset = db.prepare('DELETE FROM local_filing_sources WHERE book=?')
  const save = db.prepare('INSERT INTO local_filing_sources(book,position,folder,hash,name,stamp) VALUES(?,?,?,?,?,?)')

  async function folderKey() {
    const stat = await lstat(root, { bigint: true }).catch(() => null)
    if (stat?.isDirectory() && await realpath(root).catch(() => null) === root)
      return digest(JSON.stringify([root, String(stat.dev), String(stat.ino)]))
  }

  async function media(row, position, part) {
    const pin = find.get(row.id, position)
    if (!pin || pin.hash !== part.hash || pin.folder !== await folderKey()) return
    const source = await openSource(root, pin.name, pin.stamp).catch(() => null)
    if (!source) return
    if (source.bytes === part.bytes && find.get(row.id, position)?.stamp === pin.stamp)
      return { ...source, hash: part.hash, extension: part.extension }
    await source.file.close()
  }

  async function review(user, body, apply, signal, verify) {
    const { bookIds, naming, source } = body
    check(source === 'organized' || source === 'managed')
    const organized = source === 'organized'
    const folder = await folderKey()
    check(!organized || folder, 503, 'Check the configured filing directory.')
    const versions = [user, source, naming, folder]
    const items = []
    const changes = []
    let count = 0
    for (const id of bookIds) {
      verify()
      const row = book.get(id)
      check(row, 404, 'Book unavailable.')
      const pins = selected.all(id)
      const parts = entries(row, naming)
      count += parts.length
      check(count <= 500, 400, 'Select up to 500 files at a time.')
      const item = { id, title: JSON.parse(row.metadata).title, current: 'managed', status: 'unavailable', files: [] }
      items.push(item)
      versions.push([row, pins, parts])
      if (row.scanned) {
        item.current = 'scanned'
        item.reason = 'This book is in a read-only folder.'
        continue
      }
      if (pins.length) {
        item.current = pins.length === parts.length ? 'organized' : 'fallback'
        for (const [i, pin] of pins.entries()) {
          if (item.current === 'fallback') break
          const stat = pin.folder === folder ? await lstat(join(root, pin.name), { bigint: true }).catch(() => null) : null
          if (!stat?.isFile() || pin.hash !== parts[i].hash || stamp(stat) !== pin.stamp)
            item.current = 'fallback'
        }
      }
      if (!organized && !pins.length) {
        item.status = 'unchanged'
        continue
      }
      for (const [i, part] of parts.entries()) {
        verify()
        item.files.push({ name: organized ? part.name : pins[i]?.name ?? part.name, bytes: part.bytes })
        part.original = await verified(objects, part.hash, part, signal)
        if (!part.original) {
          item.reason = 'The managed original failed verification. Check the library backup.'
          break
        }
        if (organized) {
          part.stamp = await verified(root, part.name, part, signal)
          if (!part.stamp) {
            item.reason = 'No matching copy. Check the naming option or copy this book first.'
            break
          }
        }
      }
      if (item.reason) continue
      if (organized && item.current === 'organized' && parts.every((p, i) => p.name === pins[i].name && p.stamp === pins[i].stamp)) {
        item.status = 'unchanged'
        continue
      }
      item.status = 'ready'
      changes.push({ item, row, pins, parts })
    }
    verify()
    const revision = digest(JSON.stringify([versions, items]))
    if (apply) {
      check(body.revision === revision, 409, stale)
      for (const { parts } of changes) {
        for (const part of parts) {
          const original = await lstat(join(objects, part.hash), { bigint: true }).catch(() => null)
          check(original && stamp(original) === part.original, 409, stale)
          if (organized) {
            const file = await lstat(join(root, part.name), { bigint: true }).catch(() => null)
            check(file && stamp(file) === part.stamp, 409, stale)
          }
        }
      }
      check(!organized || await folderKey() === folder, 409, stale)
      verify()
      transaction(db, () => {
        for (const { item, row, pins, parts } of changes) {
          check(JSON.stringify(book.get(row.id)) === JSON.stringify(row) &&
            JSON.stringify(selected.all(row.id)) === JSON.stringify(pins), 409, stale)
          reset.run(row.id)
          if (organized) {
            for (const [index, part] of parts.entries()) save.run(row.id, index, folder, part.hash, part.name, part.stamp)
          }
          item.status = 'switched'
          item.current = source
        }
      })
    }
    return { source, items, revision }
  }

  return { media, review }
}
