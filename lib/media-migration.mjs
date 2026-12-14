import { ratingKeys } from './provider-ratings.mjs'
import { creditRoles } from './comic-credits.mjs'
import { randomUUID } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, digest, integer, transaction } from './common.mjs'
import { formats } from './local-formats.mjs'
import { audiobookshelfSource, fileStem } from './audiobookshelf-media.mjs'
import { migrationComparison } from './migration-comparison.mjs'
import { migrationReaders, sourceReaders } from './migration-readers.mjs'
import { librarySource } from './library-migration-source.mjs'

const size = 25
const changed = 'The source, destination or access changed. Preview again.'
const fingerprint = value => digest(JSON.stringify(value))

export function mediaMigration(db, urls, directory, uploads, requireAdmin, notify, transfers, grants, covers) {
  const sources = new Map()
  if (urls.audiobookshelf) sources.set('audiobookshelf', audiobookshelfSource(urls.audiobookshelf))
  for (const name of ['enve', 'grimmory']) if (urls[name]) sources.set(name, librarySource(name, urls[name]))
  if (!sources.size) return null
  const readers = migrationReaders(db)
  const active = new Set()
  const jobs = new Map()
  const pending = new Set()
  const queues = new Map()
  const shutdown = new AbortController()
  db.exec('CREATE TABLE IF NOT EXISTS local_media_imports(' +
    'library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE, source TEXT NOT NULL,' +
    'version TEXT NOT NULL, book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,' +
    'hash TEXT NOT NULL, PRIMARY KEY(library,source)) WITHOUT ROWID')
  db.exec(`
    CREATE INDEX IF NOT EXISTS local_import_title ON local_books(library,type,json_extract(metadata,'$.title') COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS local_import_isbn ON local_books(library,type,json_extract(metadata,'$.isbn13'));
    CREATE INDEX IF NOT EXISTS local_import_apple ON local_books(library,type,json_extract(metadata,'$.applebooksId'));
    CREATE INDEX IF NOT EXISTS local_import_google ON local_books(library,type,json_extract(metadata,'$.googleId'));
    CREATE INDEX IF NOT EXISTS local_import_audible ON local_books(library,type,json_extract(metadata,'$.audibleId'));
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_media_batches (
      owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
      scope TEXT NOT NULL, version TEXT NOT NULL, entries TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(owner,library,scope)
    ) WITHOUT ROWID;
  `)
  const expiresBefore = () => Date.now() - 30 * 86400000
  const purgeBatches = db.prepare('DELETE FROM local_media_batches WHERE updated<?')
  purgeBatches.run(expiresBefore())
  const loadBatch = db.prepare('SELECT version,entries,updated FROM local_media_batches WHERE owner=? AND library=? AND scope=? AND updated>=?')
  const removeBatch = db.prepare('DELETE FROM local_media_batches WHERE owner=? AND library=? AND scope=?')
  const writeBatch = db.prepare('INSERT OR REPLACE INTO local_media_batches(owner,library,scope,version,entries,updated) VALUES(?,?,?,?,?,?)')
  const comparisons = migrationComparison(db)
  const record = db.prepare('INSERT OR REPLACE INTO local_media_imports(library,source,version,book,hash) ' +
    'SELECT library,?,?,id,hash FROM local_books WHERE id=?')

  function audience(id) {
    const library = db.prepare('SELECT id,name FROM local_libraries WHERE id=?').get(id)
    check(library, 404, 'Destination library unavailable')
    const readers = db.prepare('SELECT id,username FROM local_accounts WHERE admin=1 OR id IN ' +
      '(SELECT account FROM local_account_libraries WHERE library=?) ORDER BY id LIMIT 10001').all(id)
    check(readers.length <= 10000, 413, 'Choose a destination with up to 10,000 readers')
    const invitations = db.prepare('SELECT id FROM local_invitations WHERE expires>? AND EXISTS ' +
      '(SELECT 1 FROM json_each(libraries) WHERE value=?) ORDER BY id').all(Date.now(), id)
    return { library, readers, invitations, revision: fingerprint([library, readers, invitations]) }
  }

  function reference(provider, libraryId, edition) {
    const { itemId, kind } = edition.summary
    return { kind, source: fingerprint([provider.key, libraryId, itemId, kind]), version: fingerprint(edition.files) }
  }

  function references(item) {
    const abs = sources.get('audiobookshelf')
    return abs.references(item).filter(edition => !edition.reason).map(edition => reference(abs, item.libraryId, edition))
  }

  function matchCopies(libraryId, document, rows) {
    for (const row of rows) {
      const copies = document.books[row.row]?.mediaCopies
      if (!Array.isArray(copies) || copies.length > 2) continue
      const audio = row.positions?.audio || row.sessions?.some(session => session.sessionType === 'listen')
      const ids = new Set()
      for (const ref of copies) {
        if (audio && ref?.kind !== 'audio') continue
        if (typeof ref?.source !== 'string' || !/^[a-f0-9]{64}$/.test(ref.source)) continue
        if (typeof ref.version !== 'string') continue
        const stored = comparisons.exact.get(libraryId, ref.source, ref.version)
        if (stored && !stored.hidden) ids.add(stored.book)
      }
      if (ids.size) row.copyIds = [...ids]
    }
  }

  function plan(provider, edition, libraryId, destination, account, user) {
    const { summary, metadata, files, reason, chapters } = edition
    const { source, version } = reference(provider, libraryId, edition)
    const { id } = destination.library
    const alternate = edition.alternateId && fingerprint([provider.key, libraryId, edition.alternateId, summary.kind])
    const exact = comparisons.exact.get(id, source, version) ?? (alternate && comparisons.exact.get(id, alternate, version))
    const matches = !reason && !exact && comparisons.compare(id, source, formats.get(files[0].ext), metadata)
    const revise = found => fingerprint([source, version, metadata, user, account, destination.revision, exact, found, reason, chapters])
    const revision = revise(matches)
    let status = 'ready'
    let detail = ''
    if (reason) {
      status = 'unsupported'
      detail = reason
    } else if (exact) {
      status = 'copied'
      detail = exact.hidden ? 'This copy is hidden. Restore it from transfer history.' :
        exact.external ? 'This edition relies on a scanned folder. Keep that folder available.' :
        'This source version is already in this library.'
    } else if (matches) {
      status = comparisons.skipped.get(user, id, source, revision, Date.now()) ? 'skipped' : 'review'
      detail = matches.comparison.matches.some(row => row.hidden)
        ? 'A hidden edition matches. Identical files cannot be copied until the original is restored.'
        : 'A previous copy, title or edition identifier matches.'
    }
    const catalog = {}
    if (status === 'ready' || status === 'review') {
      for (const field of ['subtitle', 'seriesName', 'seriesNumber', 'publisher', 'publishedDate', 'language',
        'categories', 'tags', 'narrator', 'description', ...ratingKeys, ...Object.keys(creditRoles)]) {
        if (metadata[field] != null) catalog[field] = metadata[field]
      }
    }
    const markers = chapters === undefined ? {} : { chapterCount: chapters?.length ?? 0 }
    return { source, version, book: exact?.book, ready: matches && revise(undefined),
      row: { ...summary, ...markers, ...(Object.keys(catalog).length && { catalog }), revision, status, detail, ...(status === 'copied' && exact.hidden && { hidden: true }),
        ...(status === 'copied' && exact.external && { external: true }), ...(matches && { comparison: matches.comparison }) } }
  }

  function savedBatch(key) {
    const row = loadBatch.get(...key, expiresBefore())
    if (!row) return null
    return { version: row.version, updatedAt: new Date(row.updated).toISOString(), entries: JSON.parse(row.entries) }
  }

  function saveBatch(key, { version, entries }) {
    purgeBatches.run(expiresBefore())
    const current = savedBatch(key)
    check(version === (current?.version ?? null), 409, 'The saved selection changed. Preview again.')
    check(Array.isArray(entries) && entries.length <= 500, 400, 'Save at most 500 editions at a time.')
    const seen = new Set()
    const pages = new Set()
    const selection = entries.map(entry => {
      const page = integer(entry?.page, 0, 39999)
      const revision = entry.revision
      check(typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) && !seen.has(revision))
      seen.add(revision)
      pages.add(page)
      return { page, revision }
    })
    check(pages.size <= 20, 400, 'Save selections from up to 20 preview pages.')
    if (selection.length) {
      if (!current) check(db.prepare('SELECT count(*) AS n FROM local_media_batches WHERE owner=?').get(key[0]).n < 50,
        409, 'Discard an older selection before saving another batch.')
      writeBatch.run(...key, randomUUID(), JSON.stringify(selection), Date.now())
    } else removeBatch.run(...key)
    return { batch: savedBatch(key) }
  }

  function removeFromBatch(key, revision) {
    const batch = savedBatch(key)
    if (!batch) return
    const pending = batch.entries.filter(entry => entry.revision !== revision)
    if (!pending.length) removeBatch.run(...key)
    else if (pending.length !== batch.entries.length)
      writeBatch.run(...key, batch.version, JSON.stringify(pending), Date.now())
  }

  function start(client, action, body, cancel, verify) {
    const { source = 'audiobookshelf', libraryId, destinationId } = body ?? {}
    check(!shutdown.signal.aborted, 503, 'Migration is shutting down')
    const authorize = () => {
      verify()
      requireAdmin(client.user)
    }
    authorize()
    if (action === 'reader-options') {
      const destination = audience(integer(destinationId))
      check(body.audienceRevision === destination.revision, 409, changed)
      return readers.options(body, destination)
    }
    const provider = sources.get(source)
    check(provider, 404, 'This migration source is not configured.')
    integer(destinationId)
    const preview = action === 'preview'
    if (preview && body.verifyFiles !== undefined) check(typeof body.verifyFiles === 'boolean')
    const queued = action === 'queue'
    const copying = queued || action === 'copy'
    if (body.includeCovers !== undefined) {
      check(copying && typeof body.includeCovers === 'boolean')
      check(!body.includeCovers || covers, 400, 'Source cover copying requires FFmpeg.')
    }
    const continuing = action === 'copy' && body.runId !== undefined
    if (continuing) check(typeof body.runId === 'string' && body.runId.length === 36)
    const deciding = action === 'decision'
    if (deciding) check(typeof body.skip === 'boolean')
    const entries = queued ? body.entries : copying || deciding ? [body] : []
    if (queued) check(Array.isArray(entries) && entries.length > 0 && entries.length <= 500)
    const seen = new Set()
    for (const entry of entries) {
      check(typeof entry?.itemId === 'string' && entry.itemId.length <= 64 && ['audio', 'ebook'].includes(entry.kind) &&
        typeof entry.revision === 'string' && /^[a-f0-9]{64}$/.test(entry.revision))
      const key = entry.kind + ':' + entry.itemId
      check(!seen.has(key) && !seen.has(entry.revision), 400, 'Select each edition once.')
      seen.add(key).add(entry.revision)
    }
    const copied = new Set()
    const page = preview ? integer(body.page ?? 0, 0, 39999) : 0
    check(!active.has(client.user) && active.size < 2, 429, 'A migration is already running.')
    const work = new AbortController()
    const signals = [work.signal, shutdown.signal]
    if (queued) signals.push(AbortSignal.timeout(12 * 3600000))
    if (!copying) signals.push(cancel, AbortSignal.timeout(preview && body.verifyFiles ? 30 * 60000 : 60000))
    const signal = AbortSignal.any(signals)
    const remote = provider.open(client, body, signal, entries.map(entry => entry.itemId))
    active.add(client.user)
    const job = copying && { id: randomUUID(), runId: continuing ? body.runId : randomUUID(), state: 'copying',
      transferred: 0, bytes: 0, ...(queued && { source, total: entries.length, results: [], stopping: false }) }
    if (queued) queues.set(client.sessionId, { work, connection: body.connection, job })
    const run = (queued ? copyQueue() : transfer(body, !continuing)).finally(async () => {
      work.abort()
      if (queued) {
        queues.delete(client.sessionId)
        await provider.disconnect?.(client, body.connection)
      }
      await remote.release?.()
      active.delete(client.user)
      pending.delete(run)
    })
    pending.add(run)
    if (!copying) return run
    jobs.delete(client.user)
    if (jobs.size >= 64) {
      for (const [id, entry] of jobs) if (entry.state !== 'copying') {
        jobs.delete(id)
        break
      }
    }
    jobs.set(client.user, job)
    run.then(result => Object.assign(job, { state: 'completed' }, result), error => {
      const expected = error instanceof HTTPError
      Object.assign(job, { state: 'failed', status: expected ? error.status : 500,
        message: expected ? error.message : 'Transfer interrupted. Preview again to check what was saved.' })
    })
    return { id: job.id, runId: job.runId }

    async function copyQueue() {
      for (const entry of entries) {
        if (job.stopping) return { state: 'stopped' }
        signal.throwIfAborted()
        authorize()
        Object.assign(job, { transferred: 0, bytes: 0, title: '' })
        const result = await transfer(entry, job.results.length === 0)
        job.results.push({ revision: entry.revision, title: job.title, ...result })
      }
    }

    async function transfer({ itemId, kind, revision }, first) {
      const account = await remote.identity()
      authorize()
      const key = [client.user, destinationId, fingerprint([provider.key, libraryId, account.id])]
      const granting = action === 'reader-grant-preview' || action === 'reader-grant-apply'
      if (action === 'readers' || action === 'reader-link' || granting) {
        check(account.canCompare, 403, 'Sign in as a source administrator to compare reader access.')
        const roster = sourceReaders(provider.id, await remote.readers(), libraryId)
        check(fingerprint(await remote.identity()) === fingerprint(account), 409, changed)
        authorize()
        const destination = audience(destinationId)
        check(body.audienceRevision === destination.revision, 409, changed)
        signal.throwIfAborted()
        const report = readers.compare(key, roster, destination, body, action === 'reader-link')
        return granting ? grants.grant(client, provider.id, key[2], destination, report, body, action === 'reader-grant-apply') : report
      }
      if (action === 'batch') {
        audience(destinationId)
        return saveBatch(key, body)
      }
      if (preview) {
        const { rows, total } = await remote.page(page, size)
        const { bavail, bsize } = await statfs(directory)
        authorize()
        const destination = audience(destinationId)
        const reportScope = fingerprint([key, account, destination.revision])
        const planned = rows.map(row => plan(provider, row, libraryId, destination, account, client.user))
        if (body.verifyFiles) {
          for (const { book, row } of planned) {
            if (row.status === 'copied' && !row.external) row.integrity = await transfers.verifyFiles([book], signal, authorize)
          }
          signal.throwIfAborted()
          authorize()
          check(audience(destinationId).revision === destination.revision, 409, changed)
          for (const [i, edition] of rows.entries()) {
            const current = plan(provider, edition, libraryId, destination, account, client.user)
            check(current.row.revision === planned[i].row.revision && current.row.status === planned[i].row.status, 409, changed)
          }
        }
        return { reportScope, canCopyCovers: Boolean(covers), batch: savedBatch(key), source: { name: account.name, username: account.username, canCompare: account.canCompare },
          destination: { name: destination.library.name, audienceRevision: destination.revision, readerCount: destination.readers.length,
            readers: destination.readers.slice(0, 10).map(row => row.username), invitationCount: destination.invitations.length,
            availableBytes: Math.max(0, bavail * bsize - uploads.reserveBytes) },
          page, pages: Math.max(1, Math.ceil(total / size)), total,
          items: planned.map(entry => entry.row) }
      }

      function validateEdition(rows, deferrable) {
        const edition = rows.find(entry => entry.summary.kind === kind && entry.summary.itemId === itemId)
        check(edition, 409, changed)
        const destination = audience(destinationId)
        const { source, version, ready, row } = plan(provider, edition, libraryId, destination, account, client.user)
        if (deferrable && row.status === 'review' && ready === revision && row.comparison.total === row.comparison.matches.length &&
          row.comparison.matches.every(match => !match.hidden && copied.has(match.bookId))) return { review: row }
        check(row.revision === revision && (deciding ? row.status === (body.skip ? 'review' : 'skipped') :
          ['ready', 'review'].includes(row.status)), 409, changed)
        return { edition, destination, source, version }
      }
      if (deciding) {
        const rows = await remote.current(itemId)
        check(fingerprint(await remote.identity()) === fingerprint(account), 409, changed)
        authorize()
        return transaction(db, () => {
          const { edition, destination, source } = validateEdition(rows)
          comparisons.decide(client.user, destinationId, source, revision, body.skip)
          if (body.skip) removeFromBatch(key, revision)
          const { row } = plan(provider, edition, libraryId, destination, account, client.user)
          return { item: row, batch: savedBatch(key) }
        })
      }
      const current = async (deferrable = false) => validateEdition(await remote.current(itemId), deferrable)
      if (!first) transfers.validate(job.runId, key)
      const initial = await current(queued)
      if (initial.review) return { review: true, title: initial.review.title, revision, kind, itemId }
      const { edition, destination, source, version } = initial
      const { metadata, files } = edition
      job.bytes = edition.summary.bytes
      if (queued) job.title = edition.summary.title
      const fileName = fileStem(metadata.title) + ' - ' + fingerprint([source, version]).slice(0, 12) + '.' + files[0].ext
      let coverStatus
      async function loadCover() {
        if (!body.includeCovers) return
        if (edition.summary.supplementary) {
          coverStatus = 'supplementary'
          return
        }
        authorize()
        signal.throwIfAborted()
        try {
          const bytes = await remote.cover(itemId, kind)
          if (!bytes) {
            coverStatus = 'missing'
            return
          }
          const jpeg = await covers.artwork(bytes, kind === 'audio', signal)
          coverStatus = jpeg ? 'copied' : 'unavailable'
          return jpeg
        } catch (error) {
          signal.throwIfAborted()
          if ([401, 403, 409].includes(error.status)) throw error
          coverStatus = 'unavailable'
        }
      }
      const saved = await uploads.importMedia(client, {
        libraryId: destinationId, fileName, files, progress: bytes => { job.transferred += bytes },
        async download(file) {
          authorize()
          const response = await remote.download(file, itemId)
          const length = response.headers.get('content-length')
          if (length !== null && Number(length) !== file.bytes) {
            await response.body.cancel()
            check(false, 409, changed)
          }
          return Readable.fromWeb(response.body, { signal })
        },
        inbox: { metadata, chapters: edition.chapters, loadCover, signal, revision: fingerprint(destination.library),
          async verify() {
            authorize()
            check(fingerprint(await remote.identity()) === fingerprint(account), 409, changed)
            await current()
          },
          accept(bookId, created) {
            authorize()
            check(audience(destinationId).revision === destination.revision, 409, changed)
            transfers.record(job.runId, key, provider.id, bookId, created, first)
            comparisons.remember(client.user, destinationId, source, version)
            record.run(source, version, bookId)
            removeFromBatch(key, revision)
          },
        },
      })
      if (!saved.duplicate) {
        copied.add(saved.bookId)
        notify(destinationId)
      }
      return { bookId: saved.bookId, duplicate: Boolean(saved.duplicate),
        ...(body.includeCovers && { coverStatus: saved.duplicate ? 'unchanged' : coverStatus }),
        ...(!saved.duplicate && edition.chapters !== undefined && { chapterCount: saved.chapterCount ?? 0 }) }
    }
  }

  function status(user, jobId) {
    requireAdmin(user)
    const job = jobs.get(user)
    check(job && job.id === jobId, 404, 'Transfer status expired. Preview again to check what was saved.')
    return job
  }

  function stop(user, jobId) {
    const job = status(user, jobId)
    check(job.results, 409, 'This is an individual transfer.')
    if (job.state === 'copying') job.stopping = true
    return { stopping: job.stopping }
  }

  function endSession(id) {
    queues.get(id)?.work.abort()
    for (const provider of sources.values()) provider.endSession?.(id)
  }

  function close() {
    shutdown.abort()
    return Promise.allSettled([...pending, ...[...sources.values()].map(provider => provider.close?.())])
  }

  function list(user) {
    requireAdmin(user)
    const queue = jobs.get(user)
    return { sources: [...sources.values()].map(({ id, name, origin }) => ({ id, name, origin })),
      ...(queue?.results && { queue }) }
  }

  async function connect(client, body, signal, verify) {
    requireAdmin(client.user)
    const provider = sources.get(body?.source)
    check(provider?.connect, 404, 'Choose a configured library server.')
    return provider.connect(client, body, AbortSignal.any([signal, shutdown.signal]), () => {
      verify()
      requireAdmin(client.user)
    })
  }

  async function disconnect(client, body) {
    requireAdmin(client.user)
    const queue = queues.get(client.sessionId)
    if (queue?.connection && queue.connection === body?.connection) queue.job.stopping = true
    await Promise.all([...sources.values()].map(provider => provider.disconnect?.(client, body?.connection)))
  }

  return { start, status, stop, endSession, close, references, matchCopies, list, connect, disconnect, busy: user => active.has(user) }
}
