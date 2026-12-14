import { randomUUID } from 'node:crypto'
import { destinationName, kinds, requestDestinations } from './acquisition-destinations.mjs'
import { acquisitionHistory } from './acquisition-history.mjs'
import { directId } from './acquisition-direct.mjs'
import { check, digest, transaction } from './common.mjs'
import { MAX_TRACKS, MAX_TRACK_BYTES, MAX_SOURCE_BYTES } from './audio-export.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const activeStates = ['queued', 'starting', 'downloading', 'preparing', 'ready', 'uploading', 'indexing', 'reconciling', 'restaging', 'cancelling']
const cancellableStates = new Set(['awaiting_approval', 'queued', 'starting', 'downloading', 'preparing', 'ready', 'attention'])
const messages = {
  awaiting_approval: 'Waiting for admin approval',
  rejected: 'An admin declined the request',
  queued: 'Waiting to start the download',
  starting: 'Checking whether the downloader received the request',
  downloading: 'Downloading',
  preparing: 'Preparing the book for import',
  ready: 'Waiting to import',
  uploading: 'Uploading to the library',
  indexing: 'Waiting for the library to index the book',
  reconciling: 'Checking whether the library received the book',
  restaging: 'Preparing the original file again',
  imported: 'Available in the library',
  attention: 'This request needs attention',
  cancelling: 'Cancelling request',
  cancelled: 'Request cancelled',
}
const minute = 60000
const verificationWindow = 20 * minute
const retryScanWait = 2 * minute
const candidateLife = 30 * minute
const requestLife = 24 * 60 * minute
const requestLimit = 10
const resultLimit = 20
const queueLimit = 32
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const transferId = row => row.transfer_id ?? row.id
const reviewed = () => new HTTPError(409, 'This request has already been reviewed', 'ACQUISITION_ALREADY_REVIEWED')

function releaseView({ title, bytes, format, seeders, publishedAt }) {
  return {
    title, bytes: bytes ?? null,
    ...(format && { format }),
    ...(seeders != null && { seeders }),
    ...(publishedAt && { publishedAt }),
  }
}

function releaseIdentity(source, library, folder, kind, release) {
  return digest(JSON.stringify([source.key, library, folder, kind, release.id]))
}

export function acquisition(db, { sources, destinations, requireApproval, importer, direct, now = Date.now, pollMs = 10000, changed = () => {} }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS acquisition_jobs(
      id TEXT PRIMARY KEY, identity TEXT UNIQUE NOT NULL, indexer TEXT NOT NULL, downloader TEXT NOT NULL,
      state TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, library INTEGER NOT NULL, folder INTEGER NOT NULL,
      candidate TEXT NOT NULL, external TEXT, file TEXT, book INTEGER, progress REAL,
      reason TEXT, attempts INTEGER NOT NULL DEFAULT 0, scanned INTEGER,
      created INTEGER NOT NULL, phase INTEGER NOT NULL, updated INTEGER NOT NULL, next INTEGER NOT NULL,
      approval_selection TEXT, import_choice TEXT, upload_started INTEGER NOT NULL DEFAULT 0,
      delivery TEXT, retry_after_scan INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS acquisition_readers(
      user INTEGER NOT NULL, job TEXT NOT NULL, selection TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(user, job), UNIQUE(user, selection)
    );
    CREATE INDEX IF NOT EXISTS acquisition_reader_history ON acquisition_readers(user, created);
    CREATE INDEX IF NOT EXISTS acquisition_reader_job ON acquisition_readers(job, created);
    CREATE INDEX IF NOT EXISTS acquisition_next_job ON acquisition_jobs(state, next);
  `)
  const hasColumn = db.prepare("SELECT 1 FROM pragma_table_info('acquisition_jobs') WHERE name=?")
  for (const column of ['approval_selection', 'import_choice', 'transfer_id', 'replaced_revision'])
    if (!hasColumn.get(column)) db.exec('ALTER TABLE acquisition_jobs ADD COLUMN ' + column + ' TEXT')
  if (!hasColumn.get('upload_started')) db.exec(`
    ALTER TABLE acquisition_jobs ADD COLUMN upload_started INTEGER NOT NULL DEFAULT 0;
    UPDATE acquisition_jobs SET upload_started=1 WHERE state IN ('uploading','indexing','imported')
      OR (state='ready' AND attempts>0);
  `)
  if (!hasColumn.get('delivery')) db.exec(`
    ALTER TABLE acquisition_jobs ADD COLUMN delivery TEXT;
    UPDATE acquisition_jobs SET delivery='unconfirmed' WHERE state='uploading'
      OR (state='ready' AND upload_started=1) OR (state='attention' AND file IS NOT NULL AND upload_started=1);
    UPDATE acquisition_jobs SET delivery='accepted' WHERE state IN ('indexing','imported');
  `)
  if (!hasColumn.get('retry_after_scan'))
    db.exec('ALTER TABLE acquisition_jobs ADD COLUMN retry_after_scan INTEGER NOT NULL DEFAULT 0')
  if (!hasColumn.get('attempt')) db.exec('ALTER TABLE acquisition_jobs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1')
  if (!hasColumn.get('replacement_user')) db.exec('ALTER TABLE acquisition_jobs ADD COLUMN replacement_user INTEGER')
  if (!hasColumn.get('transfer_ended')) db.exec('ALTER TABLE acquisition_jobs ADD COLUMN transfer_ended INTEGER NOT NULL DEFAULT 0')
  const journal = acquisitionHistory(db, sources, messages)
  const startedAt = now()
  db.prepare(`UPDATE acquisition_jobs SET state=CASE WHEN delivery='unconfirmed' THEN 'reconciling' ELSE 'ready' END,
    next=?,phase=?,updated=?,reason=NULL,scanned=NULL,
    retry_after_scan=CASE WHEN delivery='unconfirmed' THEN 0 ELSE retry_after_scan END
    WHERE state='uploading' OR (state='ready' AND delivery='unconfirmed')`)
    .run(startedAt, startedAt, startedAt)
  const searches = new Set()
  const fileReviews = new Set()
  const choices = new Map()
  const get = db.prepare('SELECT * FROM acquisition_jobs WHERE id=?')
  const creator = db.prepare('SELECT user FROM acquisition_readers WHERE job=? ORDER BY created,rowid LIMIT 1')
  const working = new Map()
  const byRelease = db.prepare('SELECT * FROM acquisition_jobs WHERE identity=?')
  const approveRelease = db.prepare(`UPDATE acquisition_jobs SET identity=?,indexer=?,downloader=?,candidate=?,approval_selection=?,
    state='queued',phase=?,updated=?,next=? WHERE id=? AND state='awaiting_approval'`)
  const recent = db.prepare(`SELECT j.* FROM acquisition_jobs j JOIN acquisition_readers r ON j.id=r.job
    WHERE r.user=? ORDER BY r.created DESC, j.id LIMIT 50`)
  const usesStagedBook = db.prepare(`SELECT 1 FROM acquisition_jobs WHERE coalesce(transfer_id,id)=? AND
    (state IN ('preparing','ready','uploading','reconciling','restaging') OR (downloader=? AND state='downloading'))`)
  const controller = new AbortController()
  let timer, running, directRunning, stopped = false
  const directWork = "downloader=? AND state IN ('queued','starting','downloading','preparing','restaging','cancelling')"
  const nextJob = db.prepare(`SELECT * FROM acquisition_jobs WHERE state IN ('queued','starting','downloading','preparing','ready','uploading','indexing','reconciling','restaging','cancelling')
    AND next<=? AND (CASE WHEN ${directWork} THEN 1 ELSE 0 END)=?
    ORDER BY (state<>'cancelling'), next, created LIMIT 1`)

  async function permission(client, admin = false) {
    const user = await client.get('users/me')
    check(user?.id === client.user, 401)
    const p = user.permissions
    check(!p?.demoUser && (p?.admin || (!admin && p?.canAccessBookdrop)), 403, 'Book requests are unavailable for this account')
    return p.admin === true
  }

  async function libraries(client) {
    const rows = await client.get('libraries')
    return new Map(rows.map((library) => [library.id, library]))
  }

  const targets = requestDestinations(db, destinations)

  async function destinationSettings(client, body) {
    await permission(client, true)
    const visible = await libraries(client)
    return body === undefined ? targets.settings(visible) : targets.update(visible, body)
  }

  function view(row, mayCancel = false, visible) {
    return {
      id: row.id, title: row.title, kind: row.kind, libraryId: row.library,
      ...(visible && { destinationName: destinationName(visible, row.library, row.folder) }),
      indexerId: row.indexer,
      indexer: sources.get(row.indexer)?.index.name ?? row.indexer,
      release: releaseView(JSON.parse(row.candidate)),
      status: row.state, message: row.reason ?? messages[row.state],
      progress: row.progress, bookId: row.book,
      canRecheck: row.state === 'attention' && canRecheck(row),
      canChooseFile: canChooseFile(row),
      canRetryImport: canRetryImport(row),
      canCancel: mayCancel && canCancel(row),
      directDownload: row.downloader === directId,
      createdAt: new Date(row.created).toISOString(), updatedAt: new Date(row.updated).toISOString(),
    }
  }

  function canRecheck(row) {
    return Boolean(row.file || row.external || (direct && row.downloader === directId))
  }

  function canRetryImport(row) {
    return row.state === 'attention' && Boolean(row.file) && row.delivery !== 'accepted'
  }

  function canChooseFile(row) {
    return Boolean(importer.reviewFiles && row.state === 'attention' && row.external && !row.file && row.progress === 1)
  }

  function canCancel(row) {
    return cancellableStates.has(row.state) && !row.upload_started && (row.state !== 'attention' || !row.file)
  }

  function mayCancel(client, row, admin) {
    return admin || creator.get(row.id)?.user === client.user
  }

  function sourceFor(row, candidate) {
    const source = sources.get(row.indexer)
    if (source?.download.id === row.downloader &&
        releaseIdentity(source, row.library, row.folder, row.kind, candidate) === row.identity) return source
  }

  function availableSources() {
    return [...sources.values()].map(({ index }) => ({ id: index.id, name: index.name }))
  }

  function notify(job) {
    for (const { user } of db.prepare('SELECT user FROM acquisition_readers WHERE job=?').all(job)) changed(user)
  }

  async function directory(client) {
    const admin = await permission(client)
    const visible = await libraries(client)
    return {
      enabled: true,
      destinations: targets.list(visible),
      sources: availableSources(),
      requests: recent.all(client.user).filter(job => visible.has(job.library))
        .map(job => view(job, mayCancel(client, job, admin), visible)),
    }
  }

  async function search(client, body) {
    await permission(client)
    check(kinds.includes(body.kind), 400, 'Choose a format')
    const target = targets.select(await libraries(client), body.kind, body.destinationId)
    check(target, 403, 'No request destination is available for this format')
    return findReleases(client.user, body, body.kind, target)
  }

  function requestDestination(visible, row) {
    const target = targets.pinned(row)
    const name = destinationName(visible, row.library, row.folder)
    check(target && name, 409, 'The destination for this request is no longer available')
    return { ...target, name }
  }

  async function searchApproval(client, id, body, signal) {
    await permission(client, true)
    const visible = await libraries(client)
    const row = idPattern.test(id) && get.get(id)
    check(row, 404, 'Book request not found')
    const replacing = row.state !== 'awaiting_approval'
    if (replacing && (!canReplace(row) || body.revision !== journal.revision(id))) throw reviewed()
    const target = requestDestination(visible, row)
    return findReleases(client.user, body, row.kind, target, row, signal)
  }

  async function findReleases(user, body, kind, target, row, signal) {
    const job = row?.id
    const revision = row && row.state !== 'awaiting_approval' ? body.revision : undefined
    signal?.throwIfAborted()
    check(typeof body.query === 'string' && body.query.trim().length > 0 && body.query.trim().length <= 160,
      400, 'Enter a title or ISBN using up to 160 characters')
    check(typeof body.indexerId === 'string', 400, 'Choose an indexer')
    const source = sources.get(body.indexerId)
    check(source, 404, 'Indexer unavailable')
    check(searches.size < 4 && !searches.has(user), 429, 'A search is already in progress')
    searches.add(user)
    try {
      const results = await source.index.search({ query: body.query.trim(), kind, signal })
      signal?.throwIfAborted()
      const foundAt = now()
      for (const [id, item] of choices) if (item.expires <= foundAt) choices.delete(id)
      if (revision && journal.revision(job) !== revision) throw reviewed()
      const prior = revision && row.indexer === source.index.id ? JSON.parse(row.candidate).id : null
      const matches = results.filter(result => result.id !== prior).slice(0, resultLimit).map((result) => {
        const id = randomUUID()
        choices.set(id, { user, job, revision, kind, source: source.index.id, result, target, expires: foundAt + candidateLife })
        return { id, ...releaseView(result) }
      })
      while (choices.size > 1000) choices.delete(choices.keys().next().value)
      return { matches }
    } finally {
      searches.delete(user)
    }
  }

  function checkCapacity() {
    const active = db.prepare("SELECT count(*) AS n FROM acquisition_jobs WHERE state NOT IN ('rejected','attention','imported','cancelled')").get().n
    check(active < queueLimit, 429, 'There are too many active book requests')
  }

  async function submit(client, body) {
    const admin = await permission(client)
    check(typeof body.candidateId === 'string' && idPattern.test(body.candidateId), 400, 'Choose a search result')
    const visible = await libraries(client)
    const prior = db.prepare(`SELECT j.* FROM acquisition_jobs j JOIN acquisition_readers r ON j.id=r.job
      WHERE r.user=? AND r.selection=?`).get(client.user, body.candidateId)
    if (prior && visible.has(prior.library)) return { request: view(prior), repeated: true }
    const selection = choices.get(body.candidateId)
    check(selection?.user === client.user && !selection.job && selection.expires > now(), 409, 'Search again before sending a request')
    const target = targets.select(visible, selection.kind, selection.target.destinationId)
    check(target, 403, 'The destination for this request has changed')
    const source = sources.get(selection.source)
    const fingerprint = releaseIdentity(source, target.libraryId, target.pathId, selection.kind, selection.result)
    const timestamp = now()
    const request = transaction(db, () => {
      const found = byRelease.get(fingerprint)
      if (found && db.prepare('SELECT 1 FROM acquisition_readers WHERE job=? AND user=?').get(found.id, client.user))
        return { request: view(found), repeated: true }
      check(db.prepare('SELECT count(*) AS n FROM acquisition_readers WHERE user=? AND created>?')
        .get(client.user, timestamp - requestLife).n < requestLimit, 429, 'Daily request limit reached')
      const id = found?.id ?? randomUUID()
      if (!found) {
        checkCapacity()
        db.prepare(`INSERT INTO acquisition_jobs(id,identity,indexer,downloader,state,kind,title,library,folder,candidate,created,phase,updated,next)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, fingerprint, selection.source, source.download.id,
          admin || !requireApproval ? 'queued' : 'awaiting_approval', selection.kind, selection.result.title,
          target.libraryId, target.pathId, JSON.stringify(selection.result), timestamp, timestamp, timestamp, timestamp)
      }
      db.prepare('INSERT INTO acquisition_readers(user,job,selection,created) VALUES(?,?,?,?)').run(client.user, id, body.candidateId, timestamp)
      return { request: view(get.get(id)), repeated: Boolean(found) }
    })
    choices.delete(body.candidateId)
    return request
  }

  function canReplace(row) {
    return !row.upload_started && !row.delivery && (row.state === 'cancelled' ||
      (row.state === 'attention' && !row.file && (row.transfer_ended === 1 || row.downloader === directId)))
  }

  async function approvals(client) {
    await permission(client, true)
    const visible = await libraries(client)
    const ids = JSON.stringify([...visible.keys()])
    const list = (filter, ...params) => db.prepare(`SELECT * FROM acquisition_jobs
      WHERE library IN (SELECT value FROM json_each(?)) AND ${filter}`).all(ids, ...params).map(row => ({
        ...view(row, true, visible), attempt: row.attempt, revision: journal.revision(row.id), canReplaceRelease: canReplace(row),
      }))
    return {
      enabled: true, canManageDestinations: true, sources: availableSources(),
      requests: list("state='awaiting_approval' ORDER BY created LIMIT 50"),
      attention: list("state='attention' ORDER BY updated DESC LIMIT 20"),
      transfers: list(`(state IN ('queued','starting','downloading','preparing','ready','uploading','indexing','reconciling','restaging','cancelling')
        OR (state='cancelled' AND updated>?)) ORDER BY (state='cancelled'), updated DESC LIMIT 42`, now() - requestLife),
      recent: list("state IN ('imported','rejected') ORDER BY updated DESC LIMIT 20"),
    }
  }

  async function history(client, id, before) {
    await permission(client, true)
    const visible = await libraries(client)
    const row = idPattern.test(id) && get.get(id)
    check(row && visible.has(row.library), 404, 'Book request not found')
    return journal.history(id, before)
  }

  function claimRelease(id, fingerprint) {
    const existing = byRelease.get(fingerprint)
    if (existing && existing.id !== id) {
      check(existing.state === 'rejected', 409, existing.state === 'imported'
        ? 'This release was already imported for another request' : 'Another request already uses this release')
      db.prepare('UPDATE acquisition_jobs SET identity=? WHERE id=?').run('declined:' + existing.id, existing.id)
    }
  }

  async function replace(client, id, { candidateId, revision }) {
    await permission(client, true)
    check(typeof candidateId === 'string' && idPattern.test(candidateId), 400, 'Choose a replacement release')
    const visible = await libraries(client)
    const result = transaction(db, () => {
      const row = idPattern.test(id) && get.get(id)
      check(row && visible.has(row.library), 404, 'Book request not found')
      requestDestination(visible, row)
      if (candidateId === row.transfer_id && revision === row.replaced_revision && client.user === row.replacement_user)
        return { request: view(row), repeated: true }
      if (!canReplace(row) || revision !== journal.revision(id)) throw reviewed()
      const choice = choices.get(candidateId)
      check(choice?.user === client.user && choice.job === id && choice.revision === revision && choice.expires > now(),
        409, 'Search for a replacement for this request again')
      const source = sources.get(choice.source)
      check(source, 409, 'The selected indexer is no longer available')
      check(row.indexer !== choice.source || JSON.parse(row.candidate).id !== choice.result.id,
        409, 'Choose a different release')
      checkCapacity()
      const fingerprint = releaseIdentity(source, row.library, row.folder, row.kind, choice.result)
      claimRelease(id, fingerprint)
      const time = now()
      db.prepare(`UPDATE acquisition_jobs SET identity=?, indexer=?, downloader=?, candidate=?, transfer_id=?,
        replaced_revision=?, replacement_user=?, attempt=attempt+1, transfer_ended=0, state='queued', phase=?, updated=?, next=?,
        external=NULL, file=NULL, book=NULL, progress=NULL, reason=NULL, attempts=0, scanned=NULL, import_choice=NULL,
        approval_selection=NULL, retry_after_scan=0 WHERE id=?`).run(fingerprint, choice.source, source.download.id,
          JSON.stringify(choice.result), candidateId, revision, client.user, time, time, time, id)
      return { request: view(get.get(id)), repeated: false }
    })
    choices.delete(candidateId)
    if (!result.repeated) notify(id)
    return result
  }

  function advance(row, state, options = {}) {
    const time = now()
    const phase = state === row.state ? row.phase : time
    const result = db.prepare(`UPDATE acquisition_jobs SET state=?,phase=?,updated=?,next=?,external=?,file=?,book=?,progress=?,reason=?,attempts=?,scanned=?,import_choice=?,
      identity=?,upload_started=?,delivery=?,retry_after_scan=?,transfer_ended=?
      WHERE id=? AND attempt=? AND state=? AND updated=? AND next=?`).run(state, phase, time, time + (options.wait ?? pollMs),
      options.external ?? row.external, Object.hasOwn(options, 'file') ? options.file : row.file, options.book ?? row.book,
      options.progress ?? row.progress, options.reason ?? null, options.attempts ?? 0,
      Object.hasOwn(options, 'scanned') ? options.scanned : row.scanned, options.importChoice ?? row.import_choice,
      state === 'cancelled' ? 'cancelled:' + row.id : row.identity,
      state === 'uploading' ? 1 : row.upload_started, options.delivery ?? row.delivery,
      options.retryAfterScan ?? row.retry_after_scan, Number(options.ended ?? row.transfer_ended),
      row.id, row.attempt, row.state, row.updated, row.next)
    check(result.changes === 1, 409, 'This book request changed. Refresh its status and try again')
    if (state !== row.state) notify(row.id)
    return get.get(row.id)
  }

  async function review(client, id, body) {
    await permission(client, true)
    check(body.decision === 'approve' || body.decision === 'reject', 400, 'Choose approve or reject')
    const selected = Object.hasOwn(body, 'candidateId')
    check(!selected || (body.decision === 'approve' && typeof body.candidateId === 'string' && idPattern.test(body.candidateId)),
      400, 'Choose a release to approve')
    const visible = await libraries(client)
    const row = idPattern.test(id) && get.get(id)
    check(row, 404, 'Book request not found')
    const state = body.decision === 'approve' ? 'queued' : 'rejected'
    if (body.decision === 'approve') requestDestination(visible, row)
    else check(visible.has(row.library), 404, 'Book request not found')
    if (selected && row.approval_selection === body.candidateId) return { request: view(row), repeated: true }
    if (!selected && row.state === state) return { request: view(row), repeated: true }
    if (row.state !== 'awaiting_approval') throw reviewed()
    if (selected) {
      const choice = choices.get(body.candidateId)
      check(choice?.user === client.user && choice.job === row.id && !choice.revision && choice.expires > now(), 409,
        'Search for a release for this request again')
      const source = sources.get(choice.source)
      check(source, 409, 'The selected indexer is no longer available')
      const fingerprint = releaseIdentity(source, row.library, row.folder, row.kind, choice.result)
      const time = now()
      transaction(db, () => {
        claimRelease(id, fingerprint)
        const updated = approveRelease.run(fingerprint, source.index.id, source.download.id,
          JSON.stringify(choice.result), body.candidateId, time, time, time, id)
        if (updated.changes !== 1) throw reviewed()
      })
      choices.delete(body.candidateId)
      notify(id)
      return { request: view(get.get(id)), repeated: false }
    }
    return { request: view(advance(row, state, { wait: 0 })), repeated: false }
  }

  async function recheck(client, id) {
    await permission(client, true)
    const row = idPattern.test(id) && get.get(id)
    check(row, 404, 'Book request not found')
    check(row.state === 'attention' && canRecheck(row), 409, 'This request has no completed book or download to check')
    requestDestination(await libraries(client), row)
    const status = row.file ? 'reconciling' : row.import_choice ? 'preparing' : 'downloading'
    return { request: view(advance(row, status, { wait: 0, ended: false, scanned: null, retryAfterScan: 0 })) }
  }

  async function retryImport(client, id) {
    await permission(client, true)
    const visible = await libraries(client)
    const row = idPattern.test(id) && get.get(id)
    check(row, 404, 'Book request not found')
    requestDestination(visible, row)
    if (row.retry_after_scan && ['reconciling', 'restaging', 'ready', 'uploading', 'indexing', 'imported'].includes(row.state))
      return { request: view(row), repeated: true }
    check(row.state === 'attention', 409, 'The request is no longer waiting for an import retry')
    check(canRetryImport(row), 409, 'This request has no file to retry')
    const result = advance(row, 'reconciling', { wait: 0, scanned: null, retryAfterScan: 1 })
    return { request: view(result), repeated: false }
  }

  async function cancel(client, id) {
    const admin = await permission(client)
    const visible = await libraries(client)
    const row = idPattern.test(id) && get.get(id)
    check(row && visible.has(row.library) && (admin || db.prepare('SELECT 1 FROM acquisition_readers WHERE job=? AND user=?')
      .get(row.id, client.user)), 404, 'Book request not found')
    check(mayCancel(client, row, admin), 403, 'Only the original requester or an administrator can cancel this request')
    if (['cancelling', 'cancelled'].includes(row.state)) return { request: view(row), repeated: true }
    check(canCancel(row), 409, 'This request can no longer be cancelled')
    const waiting = ['awaiting_approval', 'queued'].includes(row.state)
    const updated = advance(row, waiting ? 'cancelled' : 'cancelling', { wait: 0 })
    working.get(id)?.abort()
    if (!waiting && timer) tick()?.catch(() => console.error('Acquisition worker failed'))
    return { request: view(updated), repeated: false }
  }

  async function stopTransfer(row, tag) {
    if (direct && row.downloader === directId) {
      try {
        await direct.discard(tag)
        if (!stopped) advance(row, 'cancelled')
      } catch {
        if (stopped) return
        if (now() - row.phase >= 15 * minute)
          advance(row, 'cancelled', { reason: 'Request cancelled. Enve could not clear the download staging' })
        else advance(row, 'cancelling', { attempts: row.attempts + 1 })
      }
      return
    }
    const source = sourceFor(row, JSON.parse(row.candidate))
    if (!source?.download.stop) {
      advance(row, 'cancelled', { reason: 'Request cancelled. Enve cannot reach the original downloader to check the transfer' })
      return
    }
    let result
    try {
      result = await source.download.stop(tag, row.external ?? undefined)
    } catch (error) {
      if (stopped) return
      if (['conflict', 'config'].includes(error.code)) {
        advance(row, 'cancelled', { reason: 'Request cancelled. Enve could not identify a single matching download' })
        return
      }
    }
    if (stopped) return
    const elapsed = now() - row.phase
    if (result === 'stopped') advance(row, 'cancelled')
    else if (result === 'missing' && elapsed >= (row.external ? minute : 5 * minute) && row.attempts >= 2)
      advance(row, 'cancelled', { reason: 'Request cancelled. No matching download was found' })
    else if (elapsed >= 15 * minute)
      advance(row, 'cancelled', { reason: 'Request cancelled. The downloader did not confirm a stop' })
    else advance(row, 'cancelling', { attempts: row.attempts + 1 })
  }

  async function reviewDownload(client, id, body, signal) {
    await permission(client, true)
    const visible = await libraries(client)
    const row = idPattern.test(id) && get.get(id)
    check(row, 404, 'Book request not found')
    const target = requestDestination(visible, row)
    const combining = body && Object.hasOwn(body, 'trackIds')
    let requested = body?.candidateId
    let title
    if (combining) {
      check(row.kind === 'audiobook' && !Object.hasOwn(body, 'candidateId'), 400, 'Choose a single file or audiobook tracks')
      const ids = body.trackIds
      check(Array.isArray(ids) && ids.length >= 2 && ids.length <= MAX_TRACKS && new Set(ids).size === ids.length &&
        ids.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)),
        400, 'Choose 2 to 500 distinct tracks in playback order')
      title = typeof body.title === 'string' && body.title.trim().normalize('NFC')
      check(title && title.length <= 200 && !/[\x00-\x1f\x7f-\x9f]/.test(title), 400, 'Enter an audiobook title of up to 200 characters')
      requested = digest(JSON.stringify([title, ids]))
    } else if (body) {
      check(typeof requested === 'string' && /^[a-f0-9]{64}$/.test(requested), 400, 'Choose a file to import')
    }
    const repeated = (job) => requested && job.state !== 'attention' && job.import_choice &&
      JSON.parse(job.import_choice).id === requested
    if (repeated(row)) return { request: view(row), repeated: true }
    check(canChooseFile(row), 409, 'This request has no completed download to review')
    const source = sourceFor(row, JSON.parse(row.candidate))
    check(source, 409, 'The configured indexer, downloader or destination changed')
    check(fileReviews.size < 4 && !fileReviews.has(client.user), 429, 'A download review is already in progress')
    fileReviews.add(client.user)
    try {
      signal?.throwIfAborted()
      const status = await source.download.find('enve-' + transferId(row), row.external)
      check(status?.status === 'completed' && status.id === row.external, 409, 'The downloader cannot confirm the completed job')
      const { choices, unsupportedArchives, canAssemble } = await importer.reviewFiles(source.download, status, row.kind, target, signal)
      await permission(client, true)
      requestDestination(await libraries(client), row)
      signal?.throwIfAborted()
      const lastChoice = row.import_choice && JSON.parse(row.import_choice).id
      const files = choices.map(choice => ({ ...choice, id: digest(JSON.stringify([transferId(row), row.phase, lastChoice, choice])) }))
      const latest = get.get(id)
      if (repeated(latest)) return { request: view(latest), repeated: true }
      check(latest.attempt === row.attempt && latest.state === row.state && latest.phase === row.phase && latest.updated === row.updated,
        409, 'This request changed while reviewing the download')
      const singles = files.filter(file => !file.trackOnly)
      const tracks = canAssemble ? files.filter(file => file.bytes <= MAX_TRACK_BYTES) : []
      if (!body) {
        const summary = ({ id, name, folder, format, bytes, archive }) => ({
          id, name, format, bytes, ...(folder != null && { folder }), ...(archive && { archive }),
        })
        return {
          files: singles.map(summary), ...(tracks.length >= 2 && { tracks: tracks.map(summary) }),
          unsupportedArchives, destination: target.name,
        }
      }
      let selected
      if (combining) {
        const byId = new Map(tracks.map(file => [file.id, file]))
        const ordered = body.trackIds.map(id => byId.get(id))
        check(ordered.every(Boolean), 409, 'The downloaded tracks changed. Review them again')
        check(ordered.reduce((sum, entry) => sum + entry.bytes, 0) <= MAX_SOURCE_BYTES, 413, 'Choose up to 6 GiB of audio')
        selected = { id: requested, title, tracks: ordered }
      } else {
        selected = singles.find(({ id }) => id === requested)
        check(selected, 409, 'The downloaded files changed. Review them again')
      }
      const updated = advance(row, 'preparing', {
        wait: 0, importChoice: JSON.stringify(selected),
        reason: combining ? 'Combining ' + selected.tracks.length + ' tracks into one audiobook' : null,
      })
      return { request: view(updated), repeated: false }
    } finally {
      fileReviews.delete(client.user)
    }
  }

  async function downloadDirect(row, source, tag, candidate, signal) {
    if (row.state !== 'downloading') row = advance(row, 'downloading', { progress: 0 })
    try {
      const download = await direct.fetchJob(tag, candidate.title,
        () => source.index.descriptor({ ...candidate, kind: row.kind }), signal, progress => {
          if (!signal.aborted && progress - (row.progress ?? 0) >= 0.05)
            row = advance(row, 'downloading', { progress, attempts: row.attempts })
        })
      if (signal.aborted) return
      const record = await importer.prepare(source.download, download, row.kind, { requestId: transferId(row), signal })
      if (!signal.aborted) advance(row, 'ready', { file: JSON.stringify(record), progress: 1, wait: 0 })
    } catch (error) {
      if (signal.aborted) return
      if (error.terminal !== true && ![400, 401, 403, 404, 409, 413, 415, 422].includes(error.status) && row.attempts < 2) {
        advance(row, 'downloading', { attempts: row.attempts + 1, wait: minute, reason: 'Waiting to retry the direct download' })
      } else {
        const reason = typeof error.terminal === 'boolean' || [403, 404, 409, 413, 415, 422].includes(error.status)
          ? error.message : 'Enve could not complete the direct download'
        advance(row, 'attention', { reason })
      }
    }
  }

  async function restage(row, source, tag, candidate, signal) {
    const prior = JSON.parse(row.file)
    try {
      const record = await importer.restore(prior, async () => {
        const options = { requestId: transferId(row), title: candidate.title, signal }
        if (row.import_choice) return importer.prepareSelected(JSON.parse(row.import_choice), options)
        const download = source.download.id === directId
          ? await direct.fetchJob(tag, candidate.title,
            () => source.index.descriptor({ ...candidate, kind: row.kind }), signal, () => {})
          : await source.download.find(tag, row.external ?? undefined)
        check(download?.status === 'completed' && (source.download.id === directId || download.id === row.external),
          409, 'The original completed download is no longer available')
        signal.throwIfAborted()
        return importer.prepare(source.download, download, row.kind, options)
      })
      if (!signal.aborted) advance(row, 'ready', { file: JSON.stringify(record), delivery: 'failed', wait: 0 })
    } catch (error) {
      if (signal.aborted) return
      if ((error.terminal === false || [429, 502, 503, 504].includes(error.status)) && row.attempts < 5)
        advance(row, 'restaging', { attempts: row.attempts + 1, wait: minute })
      else advance(row, 'attention', { reason: error instanceof HTTPError ? error.message : 'The original file could not be prepared again' })
    }
  }

  async function verifyImport(row, target, record, signal) {
    const reconcile = row.state === 'reconciling'
    const existing = await importer.find(record, target, undefined, { reconcile })
    if (signal.aborted) return
    if (existing) {
      advance(row, 'imported', { book: existing })
      return
    }
    const scanAge = row.scanned === null ? Infinity : now() - row.scanned
    if (now() - row.phase >= verificationWindow) {
      let reason = 'The library could not confirm the book in the selected library'
      if (row.delivery === 'duplicate')
        reason = 'A file with this name exists in the destination folder. Check it in the library before retrying the import'
      else if (reconcile && row.delivery !== 'accepted')
        reason = 'The library did not confirm the upload. Recheck the library or retry the import'
      advance(row, 'attention', { reason, retryAfterScan: 0 })
    } else if (scanAge > 5 * minute) {
      await importer.scan(target)
      if (!signal.aborted) advance(row, row.state, { scanned: now() })
    } else if (reconcile && row.retry_after_scan && scanAge >= retryScanWait) {
      advance(row, 'restaging', { wait: 0 })
    } else advance(row, row.state)
  }

  async function uploadBook(row, target, record, signal) {
    const existing = await importer.find(record, target, undefined, { reconcile: Boolean(row.retry_after_scan) })
    if (signal.aborted) return
    if (existing) {
      advance(row, 'imported', { book: existing })
      return
    }
    row = advance(row, 'uploading', { wait: 31 * minute, attempts: row.attempts })
    let sent = false
    let stored
    try {
      stored = await importer.store(record, target, { beforeSend: (sha256) => {
        signal.throwIfAborted()
        row = advance(row, 'uploading', {
          wait: 31 * minute, attempts: row.attempts, delivery: 'unconfirmed',
          file: JSON.stringify({ ...record, sha256 }), retryAfterScan: 0,
        })
        sent = true
      } })
    } catch (error) {
      if (signal.aborted) return
      if (sent && (!(error instanceof HTTPError) || error.status >= 500)) {
        advance(row, 'reconciling', { wait: 0, scanned: null, retryAfterScan: 0 })
      } else if (!sent && row.import_choice && ['source_changed', 'source_missing', 'unsafe_entry'].includes(error.code)) {
        advance(row, 'attention', { file: null, delivery: 'failed', reason: 'The selected file is no longer available. Review the download again' })
      } else if (!sent && (error.terminal === false || [408, 429, 500, 502, 503, 504].includes(error.status)) && row.attempts < 5) {
        advance(row, 'ready', { delivery: 'failed', attempts: row.attempts + 1, wait: minute, reason: 'Waiting to retry the upload' })
      } else {
        advance(row, 'attention', { delivery: 'failed', reason: error instanceof HTTPError
          ? error.message : 'The library could not store the book. Check the destination, permissions and file limits' })
      }
      return
    }
    if (stored?.recover) {
      advance(row, 'reconciling', { delivery: stored.recover === 'duplicate' ? 'duplicate' : 'unconfirmed',
        wait: 0, scanned: null, retryAfterScan: 0 })
      return
    }
    if (stored?.bookId) {
      advance(row, 'imported', { delivery: 'accepted', book: stored.bookId })
      return
    }
    row = advance(row, 'indexing', { delivery: 'accepted', wait: 0, scanned: null })
    if (signal.aborted) return
    await importer.scan(target)
    advance(row, 'indexing', { scanned: now(), wait: 0 })
  }

  async function work(row, directLane, signal) {
    const tag = 'enve-' + transferId(row)
    if (row.state === 'cancelling') return stopTransfer(row, tag)
    const target = targets.pinned(row)
    const candidate = JSON.parse(row.candidate)
    const source = sourceFor(row, candidate)
    if (!source || !target) {
      advance(row, 'attention', { reason: 'The configured indexer, downloader or destination changed' })
      return
    }
    if (row.state === 'restaging') return restage(row, source, tag, candidate, signal)
    if (directLane) return downloadDirect(row, source, tag, candidate, signal)
    if (row.state === 'preparing' && row.import_choice) {
      try {
        const record = await importer.prepareSelected(JSON.parse(row.import_choice), {
          requestId: transferId(row), signal,
        })
        if (!signal.aborted) advance(row, 'ready', { file: JSON.stringify(record), wait: 0 })
      } catch (error) {
        if (signal.aborted) return
        if (error.terminal === false && row.attempts < 6) advance(row, row.state, { attempts: row.attempts + 1 })
        else advance(row, 'attention', { reason: error instanceof HTTPError ? error.message : 'The selected book could not be prepared' })
      }
      return
    }
    const elapsed = now() - row.phase
    if (row.state === 'queued') {
      try {
        const item = await source.index.descriptor(candidate)
        if (signal.aborted) return
        row = advance(row, 'starting', { wait: 0, attempts: 0 })
        const external = await source.download.enqueue(item, tag)
        if (signal.aborted) {
          const current = get.get(row.id)
          if (external && current.attempt === row.attempt && current.state === 'cancelling') advance(current, 'cancelling', { external, wait: 0 })
          return
        }
        advance(row, 'downloading', { external, progress: 0 })
      } catch (error) {
        if (signal.aborted) return
        if (row.state === 'starting') {
          if (['rejected', 'auth', 'unsupported', 'config'].includes(error.code)) {
            advance(row, 'attention', { ended: true, reason: 'The download client did not accept the request. Check its connection and category' })
          } else advance(row, 'starting', { reason: messages.starting })
        } else if (row.attempts < 2) {
          advance(row, 'queued', { attempts: row.attempts + 1, wait: minute, reason: 'Waiting to reconnect to the indexer' })
        } else advance(row, 'attention', { ended: true, reason: 'The indexer could not provide a download' })
      }
      return
    }
    if (row.state === 'starting' || row.state === 'downloading' || row.state === 'preparing') {
      const download = await source.download.find(tag, row.external ?? undefined)
      if (signal.aborted) return
      if (!download) {
        if (elapsed > 15 * minute) advance(row, 'attention', { reason: 'The downloader could not identify this request' })
        else advance(row, row.state, { reason: messages.starting })
      } else if (download.status === 'failed') {
        advance(row, 'attention', { ended: true, reason: 'The downloader reported a failure' })
      } else if (download.status === 'completed') {
        row = advance(row, 'preparing', { ended: true, external: download.id, progress: 1, attempts: row.attempts })
        try {
          const record = await importer.prepare(source.download, download, row.kind, {
            requestId: transferId(row), title: candidate.title, signal,
          })
          if (signal.aborted) return
          advance(row, 'ready', { external: download.id, file: JSON.stringify(record), progress: 1, wait: 0 })
        } catch (error) {
          if (signal.aborted) return
          if (error.terminal === false && row.attempts < 6) advance(row, row.state, { attempts: row.attempts + 1 })
          else advance(row, 'attention', { reason: typeof error.terminal === 'boolean' || [413, 415, 422, 507].includes(error.status)
            ? error.message : 'The completed job needs a supported book file in the configured download folder' })
        }
      } else if (elapsed > 7 * requestLife) {
        advance(row, 'attention', { reason: 'The download did not complete within seven days' })
      } else {
        const value = download.progress
        const progress = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : undefined
        advance(row, 'downloading', { external: download.id, progress })
      }
      return
    }
    const record = JSON.parse(row.file)
    if (row.state === 'ready') return uploadBook(row, target, record, signal)
    return verifyImport(row, target, record, signal)
  }

  async function step(directLane = false) {
    const row = nextJob.get(now(), direct ? directId : '', Number(directLane))
    if (!row) return
    const job = new AbortController()
    working.set(row.id, job)
    const signal = AbortSignal.any([controller.signal, job.signal])
    try {
      await work(row, directLane, signal)
    } catch {
      if (signal.aborted) return
      const current = get.get(row.id)
      if (current.attempt !== row.attempt || !activeStates.includes(current.state)) return
      if (current.attempts >= 29) advance(current, 'attention', { reason: 'A service needed by this request is unavailable' })
      else advance(current, current.state, { attempts: current.attempts + 1, wait: Math.max(minute, pollMs) })
    } finally {
      working.delete(row.id)
      if ((importer.tidy || direct) && !stopped && ['attention','indexing','imported','cancelled'].includes(get.get(row.id).state))
        await tidy()
    }
  }

  async function tidy() {
    await importer.tidy?.((id) => Boolean(usesStagedBook.get(id, directId)))
    if (direct) {
      const transfers = db.prepare(`SELECT coalesce(transfer_id,id) AS id FROM acquisition_jobs WHERE (${directWork}) OR
        (downloader=? AND state IN ('ready','uploading','reconciling'))`).all(directId, directId)
      await direct.tidy(new Set(transfers.map(({ id }) => id)))
    }
  }

  function tick() {
    if (stopped) return
    running ??= step().finally(() => { running = undefined })
    if (!direct) return running
    directRunning ??= step(true).finally(() => { directRunning = undefined })
    return Promise.all([running, directRunning])
  }

  return {
    directory, search, submit, approvals, destinationSettings, history, searchApproval, replace, review, cancel, reviewDownload, recheck, retryImport, tick,
    start() {
      if (timer || stopped) return
      running ??= tidy().catch(() => console.error('Could not clean download staging')).finally(() => { running = undefined })
      timer = setInterval(() => tick()?.catch(() => console.error('Acquisition worker failed')), pollMs).unref()
    },
    async close() { stopped = true; controller.abort(); clearInterval(timer); await Promise.all([running, directRunning]) },
  }
}
