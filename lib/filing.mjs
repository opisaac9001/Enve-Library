import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync } from 'node:fs'
import { access, link, lstat, open, realpath, statfs, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { check, digest, integer } from './common.mjs'
import { filingSources } from './filing-sources.mjs'
import { sourceFolder } from './local-folders.mjs'
import { hashFile, openSource, stamp } from './local-scans.mjs'

const stale = 'The selection or destination changed. Preview the copies again.'
const identity = stat => [stat.dev, stat.ino].join('/')
const inspect = path => lstat(path, { bigint: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error
})

function filename(meta, id, numbered) {
  const authors = meta.authors?.join(', ')
  const title = [authors, meta.title].filter(Boolean).join(' – ').normalize('NFC')
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+/, '')
  let result = ''
  for (const letter of title) {
    if (Buffer.byteLength(result + letter) > 180) break
    result += letter
  }
  return (result.replace(/[. ]+$/, '') || 'Book') + (numbered ? ' [' + id + ']' : '')
}

async function matches(root, part, signal) {
  const file = await openSource(root, part.name, part.stamp)
  try {
    const hash = await hashFile(file, signal)
    const after = await inspect(file.path)
    return hash === part.hash && after && stamp(after) === part.stamp
  } finally {
    await file.file.close()
  }
}

export function filing(db, directory, options, downloaders, requireAdmin) {
  if (!options?.filingDirectory) return
  const data = realpathSync(directory)
  const reserved = [...(options.folders ?? []), ...(options.mediaRoots ?? []), ...(options.bookdropFolders ?? [])].map(row => row.path)
  reserved.push(options.bookdropFolder, options.backupDirectory, ...(downloaders ?? []).map(row => row.localRoot))
  check(!lstatSync(options.filingDirectory, { throwIfNoEntry: false })?.isSymbolicLink(), 500, 'Choose a filing folder without a symlink')
  const root = sourceFolder(options.filingDirectory, data, reserved.filter(Boolean).map(path => ({ path: sourceFolder(path, data, []) })))
  const objects = join(data, 'books', 'objects')
  const book = db.prepare(`SELECT b.id,b.library,b.metadata,b.hash,b.bytes,b.extension,s.book AS scanned
    FROM visible_local_books b LEFT JOIN local_sources s ON s.book=b.id WHERE b.id=?`)
  const tracks = db.prepare('SELECT hash,bytes,extension FROM local_audio_tracks WHERE book=? ORDER BY position LIMIT 501')
  let applying = false
  let previews = 0

  function entries(row, naming) {
    const prefix = filename(JSON.parse(row.metadata), row.id, naming === 'numbered')
    const parts = tracks.all(row.id)
    if (!parts.length) parts.push({ hash: row.hash, bytes: row.bytes, extension: row.extension })
    for (const [i, part] of parts.entries()) {
      check(/^[a-z0-9]{1,8}$/.test(part.extension) && /^[a-f0-9]{64}$/.test(part.hash), 409, 'Check managed files.')
      const track = parts.length > 1 ? ' - ' + String(i + 1).padStart(3, '0') : ''
      part.name = prefix + track + '.' + part.extension
    }
    return parts
  }

  const sources = filingSources(db, { root, objects, book, entries })

  async function destination() {
    try {
      const stat = await inspect(root)
      check(stat?.isDirectory() && await realpath(root) === root)
      await access(root, constants.W_OK | constants.X_OK)
      return identity(stat)
    } catch {
      check(false, 503, 'Check the configured filing directory and its write permissions.')
    }
  }

  async function plan(user, { bookIds, naming }, signal) {
    const folder = await destination()
    const claimed = new Set()
    let requiredBytes = 0
    let count = 0
    const items = []
    const queue = []
    const versions = [user, root, folder, naming]
    for (const id of bookIds) {
      signal.throwIfAborted()
      const row = book.get(id)
      check(row, 404, 'Book unavailable.')
      const meta = JSON.parse(row.metadata)
      const item = { id, title: meta.title, status: 'unavailable', files: [] }
      items.push(item)
      versions.push(row)
      if (row.scanned) {
        item.reason = 'This book is in a read-only folder.'
        continue
      }
      const parts = entries(row, naming)
      count += parts.length
      check(count <= 500, 400, 'Select up to 500 files at a time.')
      versions.push(parts)
      let readyBytes = 0
      for (const part of parts) {
        signal.throwIfAborted()
        const { name } = part
        const entry = { name, bytes: part.bytes, status: 'ready' }
        item.files.push(entry)
        const source = await inspect(join(objects, part.hash))
        if (!source?.isFile() || Number(source.size) !== part.bytes) {
          item.reason = 'Check the file in managed storage.'
          item.files = []
          break
        }
        part.source = stamp(source)
        const existing = await inspect(join(root, name))
        if (existing) {
          part.existing = stamp(existing)
          const equal = existing.isFile() && Number(existing.size) === part.bytes &&
            await matches(root, { ...part, name, stamp: part.existing }, signal).catch(() => false)
          entry.status = equal ? 'present' : 'conflict'
        } else if (claimed.has(name.toLowerCase())) entry.status = 'conflict'
        else readyBytes += part.bytes
      }
      if (item.reason) continue
      if (item.files.some(file => file.status === 'conflict')) {
        for (const file of item.files) if (file.status === 'ready') file.status = 'skipped'
        item.status = 'conflict'
        item.reason = 'Name already in use. Existing files will be kept.'
      } else if (!readyBytes) item.status = 'present'
      else {
        item.status = 'ready'
        for (const entry of item.files) claimed.add(entry.name.toLowerCase())
        requiredBytes += readyBytes
        queue.push({ item, parts, version: JSON.stringify(row) })
      }
    }
    const { bavail, bsize } = await statfs(root)
    const revision = digest(JSON.stringify([versions, items]))
    return { queue, folder, result: { items, requiredBytes, freeBytes: bavail * bsize, destination: basename(root), revision } }
  }

  db.exec('CREATE TABLE IF NOT EXISTS local_filing_stage(folder TEXT PRIMARY KEY, name TEXT, inode TEXT)')
  const pending = db.prepare('SELECT name,inode FROM local_filing_stage WHERE folder=?')
  const remember = db.prepare('INSERT INTO local_filing_stage VALUES(?,?,?)')
  const forget = db.prepare('DELETE FROM local_filing_stage WHERE folder=?')

  async function discard(folder) {
    const stage = pending.get(folder)
    if (!stage) return
    check(/^\.enve-[0-9a-f-]{36}\.part$/.test(stage.name) && await destination() === folder, 409, stale)
    const path = join(root, stage.name)
    const file = await inspect(path)
    if (file?.isFile() && identity(file) === stage.inode) await unlink(path)
    forget.run(folder)
  }

  // Recover only this server's interrupted staging file on the same volume.
  const recovery = destination().then(discard).catch(() => {})

  async function copy(part, entry, folder, verify, signal) {
    const source = await openSource(objects, part.hash, part.source)
    const name = '.enve-' + randomUUID() + '.part'
    const path = join(root, name)
    try {
      check(await destination() === folder, 409, stale)
      const file = await open(path, 'wx+', 0o600)
      try {
        const inode = identity(await file.stat({ bigint: true }))
        remember.run(folder, name, inode)
        signal.throwIfAborted()
        await file.writeFile(source.file.createReadStream({ autoClose: false, signal }), { signal })
        await file.sync()
        check(await hashFile({ file }, signal) === part.hash, 422, 'Copy failed verification.')
        const stat = await inspect(path)
        check(stat?.isFile() && identity(stat) === inode && await destination() === folder, 409, stale)
        verify()
        await link(path, join(root, entry.name))
      } finally {
        await file.close()
      }
    } finally {
      await source.file.close()
      await discard(folder)
    }
  }

  async function request(user, action, body, signal, session) {
    const verify = () => {
      signal.throwIfAborted()
      session()
      requireAdmin(user)
    }
    verify()
    const { bookIds, naming } = body
    check(Array.isArray(bookIds) && bookIds.length && bookIds.length <= 20 && new Set(bookIds).size === bookIds.length)
    for (const id of bookIds) integer(id)
    check(naming === 'numbered' || naming === 'title')
    const apply = action === 'apply' || action === 'source-apply'
    if (apply) check(typeof body.revision === 'string' && /^[0-9a-f]{64}$/.test(body.revision))
    check(!applying && (apply || previews < 3), 409, 'A filing operation is in progress.')
    if (apply) applying = true
    else previews++
    try {
      await recovery
      if (action.startsWith('source-')) return await sources.review(user, body, apply, signal, verify)
      const { queue, folder, result } = await plan(user, body, signal)
      verify()
      if (!apply) return result
      check(result.revision === body.revision, 409, stale)
      await discard(folder)
      check(result.requiredBytes <= result.freeBytes, 409, 'There is not enough space for these copies.')
      for (const { item, parts, version } of queue) {
        const current = () => {
          verify()
          check(JSON.stringify(book.get(item.id)) === version, 409, stale)
        }
        try {
          for (const [i, entry] of item.files.entries()) {
            current()
            if (entry.status !== 'ready') continue
            await copy(parts[i], entry, folder, current, signal)
            entry.status = 'copied'
          }
          item.status = 'copied'
        } catch (error) {
          verify()
          if (error.status === 409) throw error
          item.status = 'failed'
          for (const file of item.files) if (file.status === 'ready') file.status = 'failed'
          if (error.status === 422) item.reason = error.message
          else if (error.code === 'EEXIST') item.reason = 'The destination name was taken. Preview again.'
          else if (error.code === 'ENOSPC') item.reason = 'The destination ran out of space. Free space and preview again.'
          else if (error.syscall === 'link') item.reason = 'The folder must allow hard links to publish verified copies.'
          else item.reason = 'Could not copy every file. Check storage and preview again.'
        }
      }
      return result
    } finally {
      if (apply) applying = false
      else previews--
    }
  }

  return { request, media: sources.media }
}
