import { randomUUID } from 'node:crypto'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { check, transaction } from './common.mjs'
import { writeSidecar } from './sidecar-files.mjs'

const flags = ['enabled', 'writeOnUpdate', 'writeOnScan', 'includeCoverFile']

function reason(error) {
  if (error.code === 'ENOSPC') return 'Free up space on the data volume.'
  if (error.status === 409 || ['EEXIST', 'ELOOP'].includes(error.code))
    return 'A file changed outside Enve or the destination is unsafe. Check the sidecar folder before retrying.'
  if (error.status === 404) return 'The book is unavailable. Check its library and rescan.'
  if (error.status === 413) return 'The metadata or cover is too large.'
  if (error.status === 422) return 'Check the cover image or disable cover files.'
  return 'Check the data volume and its write permissions.'
}

export function localSidecars(db, directory, requireAdmin, coverFor) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_sidecar_settings(
      id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, settings TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_sidecar_queue(
      ticket INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL UNIQUE REFERENCES local_books(id) ON DELETE CASCADE,
      failure TEXT
    );
    CREATE INDEX IF NOT EXISTS sidecar_waiting ON local_sidecar_queue(ticket) WHERE failure IS NULL;
    CREATE TABLE IF NOT EXISTS local_sidecar_files(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE, hash TEXT, staged TEXT, cover TEXT, saved TEXT
    );
    CREATE TABLE IF NOT EXISTS local_sidecar_artwork(
      book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE, hash TEXT NOT NULL, PRIMARY KEY(book,hash)
    );
    CREATE TEMP TRIGGER sidecar_metadata AFTER UPDATE OF metadata,library,hash ON local_books
    WHEN (NEW.metadata<>OLD.metadata OR NEW.library<>OLD.library OR NEW.hash<>OLD.hash) AND (SELECT json_extract(settings,'$.enabled')
      AND json_extract(settings,'$.writeOnUpdate') FROM local_sidecar_settings)
    BEGIN
      INSERT OR REPLACE INTO local_sidecar_queue(book) VALUES(NEW.id);
    END;
    CREATE TEMP TRIGGER sidecar_art AFTER INSERT ON local_cover_edits
    WHEN (SELECT json_extract(settings,'$.enabled') AND json_extract(settings,'$.writeOnUpdate')
      AND json_extract(settings,'$.includeCoverFile') FROM local_sidecar_settings)
    BEGIN
      INSERT OR REPLACE INTO local_sidecar_queue(book) VALUES(NEW.book);
    END;
    CREATE TEMP TRIGGER sidecar_art_changed AFTER UPDATE ON local_cover_edits
    WHEN (SELECT json_extract(settings,'$.enabled') AND json_extract(settings,'$.writeOnUpdate')
      AND json_extract(settings,'$.includeCoverFile') FROM local_sidecar_settings)
    BEGIN
      INSERT OR REPLACE INTO local_sidecar_queue(book) VALUES(NEW.book);
    END;
  `)
  db.prepare('INSERT OR IGNORE INTO local_sidecar_settings VALUES(1,?,?)')
    .run(randomUUID(), JSON.stringify(Object.fromEntries(flags.map(key => [key, false]))))
  const settings = db.prepare('SELECT * FROM local_sidecar_settings')
  const next = db.prepare('SELECT ticket,book FROM local_sidecar_queue WHERE failure IS NULL ORDER BY ticket LIMIT 1')
  const book = db.prepare('SELECT * FROM visible_local_books WHERE id=?')
  const queued = db.prepare('SELECT ticket FROM local_sidecar_queue WHERE book=?')
  const queue = db.prepare('INSERT OR REPLACE INTO local_sidecar_queue(book) VALUES(?)')
  const processed = db.prepare('DELETE FROM local_sidecar_queue WHERE ticket=?')
  const fail = db.prepare('UPDATE local_sidecar_queue SET failure=? WHERE ticket=?')
  const prior = db.prepare('SELECT * FROM local_sidecar_files WHERE book=?')
  const stage = db.prepare(`INSERT INTO local_sidecar_files(book,staged,hash) VALUES(?,?,?)
    ON CONFLICT(book) DO UPDATE SET staged=excluded.staged,hash=excluded.hash`)
  const save = db.prepare('INSERT OR REPLACE INTO local_sidecar_files VALUES(?,?,NULL,?,?)')
  const track = db.prepare('INSERT OR IGNORE INTO local_sidecar_artwork VALUES(?,?)')
  const staged = db.prepare('SELECT hash FROM local_sidecar_artwork WHERE book=?')
  const clear = db.prepare('DELETE FROM local_sidecar_artwork WHERE book=?')
  const stop = new AbortController()
  let retry
  let running
  let options = JSON.parse(settings.get().settings)

  function view() {
    const { written, lastWrittenAt } = db.prepare('SELECT count(saved) AS written,max(saved) AS lastWrittenAt FROM local_sidecar_files').get()
    const { pending, failed } = db.prepare(`SELECT count(*) FILTER(WHERE failure IS NULL) AS pending,
      count(failure) AS failed FROM local_sidecar_queue`).get()
    const issues = db.prepare(`SELECT q.book AS bookId, json_extract(b.metadata,'$.title') AS title, q.failure AS reason
      FROM local_sidecar_queue q JOIN local_books b ON q.book=b.id WHERE failure IS NOT NULL ORDER BY q.ticket LIMIT 10`).all()
    return { standalone: true, revision: settings.get().revision, settings: { sidecar: options },
      status: { pending, failed, written, lastWrittenAt, issues } }
  }

  async function write(job) {
    const row = book.get(job.book)
    check(row, 404)
    const policy = options
    function current() {
      stop.signal.throwIfAborted()
      check(options === policy && queued.get(job.book)?.ticket === job.ticket, 409)
    }
    const jpeg = policy.includeCoverFile ? await coverFor(row, stop.signal) : null
    current()
    const result = await writeSidecar(directory, row, jpeg, prior.get(row.id), current,
      (hash, existing) => stage.run(row.id, hash, existing), {
        track: hash => track.run(row.id, hash),
        staged: () => staged.all(row.id).map(entry => entry.hash),
      })
    transaction(db, () => {
      save.run(row.id, result.hash, result.cover, new Date().toISOString())
      clear.run(row.id)
      processed.run(job.ticket)
    })
  }

  async function drain() {
    await yieldTurn()
    while (!stop.signal.aborted && options.enabled) {
      const job = next.get()
      if (!job) return
      const policy = options
      try {
        await write(job)
      } catch (error) {
        if (stop.signal.aborted) return
        if (error.code?.startsWith('ERR_SQLITE')) throw error
        if (options === policy) fail.run(reason(error), job.ticket)
      }
      await yieldTurn()
    }
  }

  function wake() {
    if (!options.enabled || stop.signal.aborted) return
    if (running) return
    clearTimeout(retry)
    running = drain().catch(error => {
      console.error('Sidecar queue failed', error.code ?? error.name)
      if (!stop.signal.aborted) retry = setTimeout(wake, 15000).unref()
    }).finally(() => { running = undefined })
  }

  function manage(user, method, body) {
    requireAdmin(user)
    if (method === 'GET') return view()
    check(body && typeof body === 'object' && !Array.isArray(body))
    check(body.revision === settings.get().revision, 409, 'Reload writeback settings before continuing.')
    if (method === 'POST') {
      check(options.enabled, 409, 'Enable sidecars first.')
      check(Object.keys(body).every(key => ['revision', 'failedOnly'].includes(key)))
      check(body.failedOnly === undefined || typeof body.failedOnly === 'boolean')
      check(!next.get(), 409, 'A sidecar write is already running.')
      if (body.failedOnly) check(db.prepare('UPDATE local_sidecar_queue SET failure=NULL WHERE failure IS NOT NULL')
        .run().changes, 409, 'There are no failed sidecars to retry.')
      else db.exec('INSERT OR REPLACE INTO local_sidecar_queue(book) SELECT id FROM visible_local_books')
    } else {
      check(method === 'PATCH', 405)
      check(Object.keys(body).every(key => ['revision', 'sidecar'].includes(key)), 400, 'Only sidecar settings are supported')
      const updates = body.sidecar
      check(updates && typeof updates === 'object' && !Array.isArray(updates) && Object.keys(updates).length)
      check(Object.entries(updates).every(([key, value]) => flags.includes(key) && typeof value === 'boolean'))
      const updated = { ...options, ...updates }
      transaction(db, () => {
        db.prepare('UPDATE local_sidecar_settings SET revision=?, settings=?').run(randomUUID(), JSON.stringify(updated))
        if (!updated.enabled) db.exec('DELETE FROM local_sidecar_queue WHERE failure IS NULL')
      })
      options = updated
    }
    wake()
    return view()
  }

  return {
    manage, wake,
    scanned(id) {
      if (!options.enabled || !options.writeOnScan) return
      queue.run(id)
      wake()
    },
    close() {
      stop.abort()
      clearTimeout(retry)
      return running
    },
  }
}
