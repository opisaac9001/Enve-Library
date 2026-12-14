import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { check, digest, integer } from './common.mjs'
import { discFolder } from './local-audio.mjs'
import { verifyMount } from './mount-identity.mjs'
import { excludedSource } from './scan-exclusions.mjs'

export function scannedMetadata(db, roots, openSource, stamp) {
  const page = db.prepare(`SELECT s.book, s.root FROM local_sources s JOIN visible_local_books b ON b.id=s.book
    WHERE s.book>? AND b.library=? ORDER BY s.book LIMIT 51`)
  const entries = db.prepare('SELECT files FROM local_sources WHERE book=? AND root=? AND available=1')
  const decoder = new TextDecoder('utf-8', { fatal: true })

  async function read(location, files, name, limit, signal) {
    if (location.mountId) await verifyMount(location)
    const root = location.path
    let folder = dirname(files[0].name)
    if (discFolder.test(basename(folder)) && files.some(file => dirname(file.name) !== folder)) folder = dirname(folder)
    if (folder === '.') return
    const path = join(folder, name)
    if (await excludedSource(root, path)) return
    const source = await openSource(root, path).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!source) return null
    try {
      if (source.bytes > limit) return
      const directories = new Set([folder])
      for (const file of files) {
        signal.throwIfAborted()
        const directory = dirname(file.name)
        if (!directories.has(directory) && await excludedSource(root, file.name)) return
        directories.add(directory)
        const media = await openSource(root, file.name, file.stamp)
        await media.file.close()
      }
      const bytes = Buffer.alloc(source.bytes)
      let offset = 0
      while (offset < bytes.length) {
        signal.throwIfAborted()
        const { bytesRead } = await source.file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) return
        offset += bytesRead
      }
      if (source.stamp !== stamp(await lstat(source.path, { bigint: true }))) return
      return decoder.decode(bytes)
    } finally {
      await source.file.close()
    }
  }

  return async (library, document, signal, parse) => {
    check(Object.keys(document).every(key => ['schema', 'format', 'after'].includes(key)))
    const { format, after = 0 } = document
    check(format === 'abs' || format === 'calibre')
    const records = page.all(integer(after, 0), library)
    const folderPage = { format, after, checked: Math.min(records.length, 50), missing: 0, skipped: 0,
      next: records.length > 50 ? records[49].book : null }
    const revisions = new Map()
    const name = format === 'abs' ? 'metadata.json' : 'metadata.opf'
    const limit = (format === 'abs' ? 2 : 1) * 1024 ** 2
    const rows = []
    const ids = []
    for (const { book, root } of records.slice(0, 50)) {
      signal.throwIfAborted()
      const location = roots.get(root)
      const entry = entries.get(book, root)
      check(location?.id === library && entry, 409, 'Scanned editions changed. Check folders again.')
      const files = JSON.parse(entry.files)
      try {
        const text = await read(location, files, name, limit, signal)
        if (text === null) folderPage.missing++
        else if (!text) folderPage.skipped++
        else {
          rows.push(parse(text))
          ids.push(book)
          revisions.set(book, { root, files: digest(entry.files), text: digest(text) })
        }
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof SyntaxError || error.status || error.code)) throw error
        folderPage.skipped++
      }
      check(roots.get(root) === location && entries.get(book, root)?.files === entry.files,
        409, 'Scanned editions changed. Check folders again.')
    }
    async function verify(selected, currentSignal) {
      const changed = 'A source file changed. Check folders again.'
      for (const book of selected) {
        currentSignal.throwIfAborted()
        const saved = revisions.get(book)
        const location = roots.get(saved.root)
        const entry = entries.get(book, saved.root)
        check(location?.id === library && entry && digest(entry.files) === saved.files, 409, changed)
        const text = await read(location, JSON.parse(entry.files), name, limit, currentSignal).catch(() => null)
        currentSignal.throwIfAborted()
        check(text && digest(text) === saved.text && roots.get(saved.root) === location, 409, changed)
      }
    }
    return { rows, ids, folderPage, verify }
  }
}
