import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { lstat, opendir, readdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { check, digest, integer } from './common.mjs'
import { sourceFolder } from './local-folders.mjs'
import { readSnapshot } from './backup-files.mjs'

function nextRun(hour) {
  const now = Date.now()
  const day = new Date(now)
  day.setUTCHours(hour, 0, 0, 0)
  if (day.getTime() <= now) day.setUTCDate(day.getUTCDate() + 1)
  return day.toISOString()
}

async function cleanInterrupted(root, id) {
  check(/^[a-f0-9-]{36}$/.test(id) && await realpath(root) === root)
  const path = join(root, '.' + id + '.partial')
  const entries = await readdir(path, { withFileTypes: true })
  check((await lstat(path)).isDirectory())
  for (const item of entries) {
    if (item.name === 'books' && item.isDirectory()) {
      const folders = await readdir(join(path, 'books'), { withFileTypes: true })
      check(folders.every(entry => entry.name === 'objects' && entry.isDirectory()))
      if (folders.length) for await (const file of await opendir(join(path, 'books', 'objects')))
        check(file.isFile() && /^[a-f0-9]{64}$/.test(file.name))
    } else check(item.isFile() && /^(snapshot\.json|library-native\.sqlite(-(wal|shm|journal))?)$/.test(item.name))
  }
  await rm(path, { recursive: true })
}

async function expire(root, row) {
  const path = join(root, row.id)
  const info = await readSnapshot(path, row.checksum)
  check(info.id === row.id && info.source === 'scheduled')
  const names = await readdir(path, { withFileTypes: true })
  check(names.length === 3 && names.some(item => item.name === 'library-native.sqlite' && item.isFile()) &&
    names.some(item => item.name === 'books' && item.isDirectory()))
  const [folder, ...extra] = await readdir(join(path, 'books'), { withFileTypes: true })
  check(!extra.length && folder.name === 'objects' && folder.isDirectory())
  let files = 0
  for await (const entry of await opendir(join(path, 'books', 'objects'))) {
    check(entry.isFile() && /^[a-f0-9]{64}$/.test(entry.name))
    files++
  }
  check(files === info.files)
  await rm(path, { recursive: true })
}

export function localBackups(db, directory, options, requireAdmin) {
  const data = options.backupDirectory && realpathSync(directory)
  const reserved = [...(options.folders ?? []), ...(options.mediaRoots ?? []), ...(options.bookdropFolders ?? [])]
  if (options.bookdropFolder) reserved.push({ path: options.bookdropFolder })
  const root = options.backupDirectory && sourceFolder(options.backupDirectory, data,
    reserved.map(item => ({ path: sourceFolder(item.path, data, []) })))
  const store = digest(root || '')
  if (root) check(db.location(), 500, 'Backups require a persistent SQLite database')
  db.exec('CREATE TABLE IF NOT EXISTS local_backup_settings(store TEXT PRIMARY KEY, owner INTEGER, settings TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS local_backup_status(store TEXT PRIMARY KEY, job TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS local_snapshots(id TEXT PRIMARY KEY, store TEXT, source TEXT, created TEXT, ' +
    'books INTEGER, external INTEGER, files INTEGER, bytes INTEGER, checksum TEXT, verified TEXT);' +
    'CREATE INDEX IF NOT EXISTS local_snapshots_store ON local_snapshots(store,created DESC)')
  const load = db.prepare('SELECT * FROM local_backup_settings WHERE store=?')
  const save = db.prepare('INSERT OR REPLACE INTO local_backup_settings VALUES(?,?,?)')
  const status = db.prepare('INSERT OR REPLACE INTO local_backup_status VALUES(?,?)')
  const list = db.prepare('SELECT id,created,source,books,external,files,bytes,verified FROM local_snapshots WHERE store=? ORDER BY created DESC LIMIT 25')
  const prior = load.get(store)
  let schedule = prior ? JSON.parse(prior.settings) : { revision: randomUUID(), enabled: false, hour: 3, keep: 3, next: null }
  let job = JSON.parse(db.prepare('SELECT job FROM local_backup_status WHERE store=?').get(store)?.job ?? 'null')
  let timer, running, worker
  const interrupted = root && job?.action === 'create' && job.state === 'running' ? job.id : null
  if (job?.state === 'running') {
    job.state = 'failed'
    job.message = 'Interrupted by a restart. Run the backup or verification again.'
    job.finished = new Date().toISOString()
    status.run(store, JSON.stringify(job))
  }

  function view() {
    return { configured: Boolean(root), schedule, job, items: list.all(store) }
  }

  async function prune(keep) {
    const old = db.prepare("SELECT id,checksum FROM local_snapshots WHERE store=? AND source='scheduled' AND verified IS NOT NULL " +
      "ORDER BY created DESC LIMIT 30 OFFSET ?")
    for (const row of old.all(store, keep)) {
      try {
        await expire(root, row)
      } catch (error) {
        if (error.code !== 'ENOENT') {
          job.message = 'Snapshot verified. An older backup folder changed and was kept for review.'
          continue
        }
      }
      db.prepare('DELETE FROM local_snapshots WHERE store=? AND id=?').run(store, row.id)
    }
  }

  async function run(user, kind, snapshot) {
    const { started, id } = job
    try {
      worker = new Worker(new URL('./backup-worker.mjs', import.meta.url), {
        workerData: { root, source: db.location(), data, kind, created: started, id: snapshot?.id ?? id, checksum: snapshot?.checksum },
      })
      let result, error
      await new Promise((resolve, reject) => {
        worker.on('message', message => {
          if (message.progress) Object.assign(job, message.progress)
          else ({ result, error } = message)
        })
        worker.once('error', reject)
        worker.once('exit', resolve)
      })
      worker = null
      if (!result) {
        job.state = error === 'cancelled' ? 'cancelled' : 'failed'
        job.message = error === 'cancelled' ? 'Cancelled.' : error === 'space' ? 'Free space on the backup volume.' :
          error === 'media' ? 'A managed file is missing or changed. Check the media and retry.' :
          snapshot ? 'Verification failed. Check this snapshot before restoring.' :
            'Backup failed. Check the backup folder, available space and managed files.'
        if (snapshot && error !== 'cancelled')
          db.prepare('UPDATE local_snapshots SET verified=NULL WHERE id=?').run(snapshot.id)
        return
      }
      const verified = new Date().toISOString()
      job.files = result.files
      job.bytes = result.bytes
      if (snapshot) db.prepare('UPDATE local_snapshots SET verified=? WHERE id=?').run(verified, snapshot.id)
      else db.prepare('INSERT INTO local_snapshots VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, store, kind, started, result.books, result.external, result.files, result.bytes, result.checksum, verified)
      if (kind === 'scheduled') {
        try {
          requireAdmin(user)
          await prune(schedule.keep)
        } catch {
          job.message = 'Snapshot verified. Check older scheduled backups that could not be removed.'
        }
      }
      job.state = 'completed'
    } catch {
      job.state = 'failed'
      job.message = 'Backup job failed. Check the data and backup volumes.'
    } finally {
      worker = null
      job.finished = new Date().toISOString()
      status.run(store, JSON.stringify(job))
    }
  }

  function start(user, kind, snapshot) {
    check(!running, 409, 'A backup job is already running.')
    job = { id: randomUUID(), action: snapshot ? 'verify' : 'create', state: 'running',
      started: new Date().toISOString(), files: 0, bytes: 0 }
    status.run(store, JSON.stringify(job))
    running = run(user, kind, snapshot).finally(() => { running = null })
  }

  function tick() {
    if (!root || running || !schedule.enabled || Date.parse(schedule.next) > Date.now()) return
    const { owner } = load.get(store)
    try {
      requireAdmin(owner)
    } catch {
      schedule = { ...schedule, revision: randomUUID(), enabled: false, next: null }
      save.run(store, owner, JSON.stringify(schedule))
      return
    }
    schedule = { ...schedule, next: nextRun(schedule.hour) }
    save.run(store, owner, JSON.stringify(schedule))
    start(owner, 'scheduled')
  }

  return {
    listen() {
      if (!root) return
      if (interrupted) {
        running = cleanInterrupted(root, interrupted).catch(error => {
          if (error.code === 'ENOENT') return
          job.message = 'Interrupted by a restart. Check the partial backup folder before retrying.'
          status.run(store, JSON.stringify(job))
        }).finally(() => { running = null })
      } else tick()
      timer = setInterval(tick, 30000).unref()
    },
    close() {
      clearInterval(timer)
      worker?.postMessage('cancel')
      return running
    },
    handle(user, method, path, body) {
      requireAdmin(user)
      if (!path && method === 'GET') return view()
      check(root, 409, 'Set ENVE_BACKUP_DIR to enable backups.')
      if (!path && method === 'POST') start(user, 'manual')
      else if (path === 'schedule' && method === 'PUT') {
        check(!running, 409, 'Wait for the current backup job to finish.')
        check(body?.revision === schedule.revision, 409, 'The schedule changed. Reopen Backups and try again.')
        const { enabled, hour, keep } = body
        check(typeof enabled === 'boolean')
        integer(hour, 0, 23)
        integer(keep, 1, 30)
        const next = { revision: randomUUID(), enabled, hour, keep, next: enabled ? nextRun(hour) : null }
        save.run(store, user, JSON.stringify(next))
        schedule = next
      } else {
        const match = /^([a-f0-9-]{36})\/(cancel|verify)$/.exec(path)
        check(match && method === 'POST', 404)
        const [, id, action] = match
        if (action === 'cancel') {
          check(worker && job?.id === id, 409, 'That backup job is no longer running.')
          worker.postMessage('cancel')
        } else {
          const row = db.prepare('SELECT id,checksum FROM local_snapshots WHERE store=? AND id=?').get(store, id)
          check(row, 404, 'Snapshot unavailable.')
          start(user, 'verify', row)
        }
      }
      return view()
    },
  }
}
