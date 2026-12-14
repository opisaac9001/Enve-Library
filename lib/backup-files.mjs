import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, rmdir, statfs } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digest } from './common.mjs'
import { inside } from './local-folders.mjs'
import { supportedSchema } from './local-schema.mjs'

const database = 'library-native.sqlite'
const manifest = 'snapshot.json'
const managedFiles = 'SELECT b.hash,b.bytes FROM local_books b WHERE NOT EXISTS (SELECT 1 FROM local_sources WHERE book=b.id) ' +
  'AND NOT EXISTS (SELECT 1 FROM local_audio_tracks WHERE book=b.id) ' +
  'UNION SELECT t.hash,t.bytes FROM local_audio_tracks t WHERE NOT EXISTS (SELECT 1 FROM local_sources WHERE book=t.book)'
const hashPattern = /^[a-f0-9]{64}$/
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

function requireValid(ok) {
  if (!ok) throw new Error('Backup verification failed')
}

async function directory(path) {
  requireValid((await lstat(path)).isDirectory() && await realpath(path) === path)
}

async function sync(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY)
  try {
    await handle.sync()
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP'].includes(error.code)) throw error
  } finally {
    await handle.close()
  }
}

async function fingerprint(path, expected, output, signal) {
  const input = await open(path, readFlags)
  let copy
  try {
    const stat = await input.stat()
    requireValid(stat.isFile() && stat.size === expected && expected > 0)
    if (output) copy = await open(output, 'wx', 0o600)
    const hash = createHash('sha256')
    signal?.throwIfAborted()
    for await (const chunk of input.createReadStream({ autoClose: false, signal })) {
      hash.update(chunk)
      if (copy) await copy.writeFile(chunk)
    }
    if (copy) await copy.sync()
    return hash.digest('hex')
  } finally {
    await Promise.all([input.close(), copy?.close()])
  }
}

export async function readSnapshot(path, expected) {
  await directory(path)
  const file = await open(join(path, manifest), readFlags)
  try {
    const stat = await file.stat()
    requireValid(stat.isFile() && stat.size < 4096)
    const text = await file.readFile('utf8')
    if (expected) requireValid(digest(text) === expected)
    const info = JSON.parse(text)
    requireValid(info?.format === 'enve-library-1' && hashPattern.test(info.sha256) &&
      Number.isSafeInteger(info.databaseBytes) && info.databaseBytes > 0)
    return info
  } finally {
    await file.close()
  }
}

function validateDatabase(db) {
  supportedSchema(db)
  requireValid(db.prepare('PRAGMA integrity_check(1)').get().integrity_check === 'ok' &&
    !db.prepare('PRAGMA foreign_key_check').get() &&
    db.prepare('SELECT url FROM source WHERE id=1').get()?.url === 'local' &&
    db.prepare('SELECT 1 FROM local_accounts WHERE admin=1 LIMIT 1').get())
  const { books, external } = db.prepare('SELECT count(*) books,count(s.book) external FROM local_books b LEFT JOIN local_sources s ON b.id=s.book').get()
  return { books, external }
}

async function transfer(root, target, info, { signal, progress, mediaRoot = root } = {}) {
  signal?.throwIfAborted()
  const source = join(root, database)
  const dest = target && target !== root ? join(target, database) : undefined
  requireValid(await fingerprint(source, info.databaseBytes, dest, signal) === info.sha256)
  if (dest) requireValid(await fingerprint(dest, info.databaseBytes, null, signal) === info.sha256)
  const db = new DatabaseSync(dest ?? source, { readOnly: true })
  let files = 0, bytes = info.databaseBytes
  try {
    const counts = validateDatabase(db)
    const originals = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_file_originals'").get()
    const parts = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_track_originals'").get()
    let filesSql = managedFiles
    if (parts) filesSql += ' UNION SELECT hash,bytes FROM local_file_originals WHERE book NOT IN (SELECT book FROM local_track_originals)' +
      ' UNION SELECT hash,bytes FROM local_track_originals'
    else if (originals) filesSql += ' UNION SELECT hash,bytes FROM local_file_originals'
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_ebook_sources'").get())
      filesSql += ' UNION SELECT b.hash,b.bytes FROM local_books b JOIN local_ebook_sources e ON e.book=b.id' +
        ' UNION SELECT e.hash,e.bytes FROM local_ebook_sources e WHERE NOT EXISTS (SELECT 1 FROM local_sources WHERE book=e.book)'
    const objects = db.prepare(filesSql)
    if (target) {
      const { needed } = db.prepare('SELECT coalesce(sum(bytes),0) AS needed FROM (' + filesSql + ')').get()
      const { bavail, bsize } = await statfs(target)
      if (bavail * bsize < needed) throw Object.assign(new Error('Insufficient space'), { code: 'ENOSPC' })
    }
    const media = join(mediaRoot, 'books', 'objects')
    const output = target && join(target, 'books', 'objects')
    if (output) await mkdir(output, { recursive: true, mode: 0o700 })
    for (const row of objects.iterate()) {
      if (!files) await directory(media)
      requireValid(hashPattern.test(row.hash) && Number.isSafeInteger(row.bytes))
      const path = output && join(output, row.hash)
      const copied = await fingerprint(join(media, row.hash), row.bytes, path, signal).catch(error => {
        if (error.code === 'ENOENT') error.code = 'MISSING_MEDIA'
        throw error
      })
      if (copied !== row.hash) throw Object.assign(new Error('File content changed'), { code: 'MISSING_MEDIA' })
      if (path) requireValid(await fingerprint(path, row.bytes, null, signal) === row.hash)
      bytes += row.bytes
      files++
      progress?.({ files, bytes })
    }
    if (output) {
      await sync(output)
      await sync(dirname(output))
    }
    return { ...counts, files, bytes }
  } finally {
    db.close()
  }
}

function prepareRecovery(file) {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; BEGIN IMMEDIATE')
    db.exec('DELETE FROM device_keys; DELETE FROM sessions; DELETE FROM oidc_flows; UPDATE clubs SET invite=NULL,expires=NULL')
    db.exec('DELETE FROM local_backup_settings; DELETE FROM local_snapshots; DELETE FROM local_backup_status')
    db.exec('DELETE FROM local_sidecar_files; DELETE FROM local_sidecar_artwork; DELETE FROM local_sidecar_queue')
    db.exec("INSERT INTO local_sidecar_queue(book) SELECT id FROM local_books WHERE EXISTS " +
      "(SELECT 1 FROM local_sidecar_settings WHERE json_extract(settings,'$.enabled'))")
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    if (exists.get('silo_identity')) db.exec('DELETE FROM silo_snapshot_pages; DELETE FROM silo_snapshots; DELETE FROM silo_generations; DELETE FROM silo_identity')
    if (exists.get('silo_sessions')) db.exec('DELETE FROM silo_sessions')
    if (exists.get('abs_sessions')) {
      db.exec('DELETE FROM abs_playback; DELETE FROM abs_stream_tokens; DELETE FROM abs_sessions')
    }
    if (exists.get('local_filing_sources')) db.exec('DELETE FROM local_filing_sources')
    if (exists.get('local_filing_stage')) db.exec('DELETE FROM local_filing_stage')
    if (exists.get('local_mail_providers')) db.exec('DELETE FROM local_mail_providers')
    if (exists.get('audio_uploads')) db.exec('DELETE FROM audio_uploads')
    if (exists.get('local_invitations')) db.exec('DELETE FROM local_invitations')
    if (exists.get('local_api_keys')) db.exec('DELETE FROM local_api_keys')
    if (exists.get('local_oidc_links')) db.exec('DELETE FROM local_oidc_links')
    if (exists.get('hosted_feeds')) db.exec('DELETE FROM hosted_feeds')
    if (exists.get('podcast_audio')) db.exec('DELETE FROM podcast_audio')
    if (exists.get('acquisition_jobs')) db.exec("UPDATE acquisition_jobs SET state='attention', reason='Review after restore' " +
      "WHERE state NOT IN ('attention','cancelled','imported','rejected','awaiting_approval')")
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

export async function createSnapshot({ root, data, source, id, kind, created, signal, progress }) {
  await directory(root)
  const staging = join(root, '.' + id + '.partial')
  await mkdir(staging, { mode: 0o700 })
  const file = join(staging, database)
  try {
    signal.throwIfAborted()
    const live = new DatabaseSync(source, { readOnly: true })
    try {
      live.prepare('VACUUM INTO ?').run(file)
    } finally {
      live.close()
    }
    signal.throwIfAborted()
    prepareRecovery(file)
    const databaseBytes = (await lstat(file)).size
    const sha256 = await fingerprint(file, databaseBytes, null, signal)
    const info = { format: 'enve-library-1', id, created, source: kind, databaseBytes, sha256 }
    const stats = await transfer(staging, staging, info, { signal, progress, mediaRoot: data })
    const text = JSON.stringify({ ...info, ...stats })
    const handle = await open(join(staging, manifest), 'wx', 0o600)
    try {
      await handle.writeFile(text)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await sync(staging)
    signal.throwIfAborted()
    await rename(staging, join(root, id))
    await sync(root)
    return { ...stats, checksum: digest(text) }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

export async function recoverSnapshot(path, destination, options = {}) {
  const root = await realpath(path)
  requireValid(!(await lstat(path)).isSymbolicLink())
  const info = await readSnapshot(root, options.checksum)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = await lstat(join(root, database + suffix)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    requireValid(!sidecar)
  }
  let target, staged
  if (destination) {
    const absolute = resolve(destination)
    target = join(await realpath(dirname(absolute)), basename(absolute))
    requireValid(!inside(root, target) && target !== root)
    await mkdir(target, { mode: 0o700 })
  }
  try {
    if (target) staged = await mkdtemp(join(dirname(target), '.enve-restore-'))
    const stats = await transfer(root, staged, info, options)
    requireValid(Object.keys(stats).every(key => stats[key] === info[key]))
    if (staged) {
      await sync(staged)
      await rename(staged, target)
      await sync(dirname(target))
    }
    return stats
  } catch (error) {
    if (staged) await rm(staged, { recursive: true, force: true })
    if (target) await rmdir(target).catch(() => {})
    throw error
  }
}
