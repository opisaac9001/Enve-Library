import { closeSync, existsSync, mkdirSync, openSync, statSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check } from '../lib/common.mjs'

export function snapshot(path, tables = ['books', 'authors', 'books_authors_link', 'identifiers', 'data']) {
  check(statSync(path).isFile(), 400, 'Use regular SQLite backup files.')
  check(!['-wal', '-journal'].some(suffix => existsSync(path + suffix)), 400,
    'Use complete offline SQLite backups without pending journal files.')
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const table = db.prepare("SELECT 1 FROM pragma_table_list WHERE schema='main' AND type='table' AND name=?")
    check(tables.every(name => table.get(name)), 400, 'Check the type and version of the SQLite backup.')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function save(books, directory, source) {
  const prefix = source === 'calibre' ? 'calibre-catalog-' : 'calibre-history-'
  let rows = [], links = 0, bytes = 0, total = 0
  const written = []
  function flush() {
    const part = written.length + 1
    const path = join(directory, prefix + String(part).padStart(3, '0') + '.json')
    const data = JSON.stringify({ schema: 'enve-catalog-v1', source, part, books: rows })
    const fd = openSync(path, 'wx', 0o600)
    written.push(path)
    try {
      writeFileSync(fd, data)
    } finally {
      closeSync(fd)
    }
    rows = []
    links = bytes = 0
  }

  mkdirSync(directory, { mode: 0o700 })
  try {
    for (const book of books) {
      const length = Buffer.byteLength(JSON.stringify(book)) + 1
      check(length <= 15 * 1024 ** 2, 413, 'A book exceeds the import size limit.')
      const count = book.collections?.length ?? 0
      if (rows.length && (rows.length === 5000 || links + count > 5000 || bytes + length > 15 * 1024 ** 2)) flush()
      rows.push(book)
      total++
      links += count
      bytes += length
    }
    if (rows.length) flush()
    check(total, 400, 'No books could be imported from this backup.')
    return { files: written.length, total }
  } catch (error) {
    for (const file of written) unlinkSync(file)
    rmdirSync(directory)
    throw error
  }
}
