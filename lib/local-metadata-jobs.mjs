import { randomUUID } from 'node:crypto'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { localKinds } from './local-formats.mjs'
import { check, digest, integer, transaction } from './common.mjs'
import { localMetadataSchedule } from './local-metadata-schedule.mjs'
import { bookMatcher } from './book-matcher.mjs'
import { editionSearch, metadataSources, sourcesFor } from './metadata-sources.mjs'

const now = () => new Date().toISOString()
const retryTime = until => until > Date.now() ? new Date(until).toISOString() : null
const active = job => job.status === 'running' || job.status === 'queued'

export function localMetadataJobs(db, policies, plugins, changed, readMetadata, { artwork, fetchArtwork, editableBook }) {
  const match = metadataSources(plugins, readMetadata, fetchArtwork)
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_refresh_jobs (
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL, library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
      book INTEGER, automatic INTEGER NOT NULL, revision TEXT NOT NULL, review INTEGER NOT NULL, status TEXT NOT NULL,
      total INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, failed INTEGER DEFAULT 0, unmatched INTEGER DEFAULT 0,
      applied INTEGER DEFAULT 0, message TEXT, created TEXT NOT NULL, updated TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS local_refresh_work ON local_refresh_jobs(status,created);
    CREATE INDEX IF NOT EXISTS local_refresh_owner ON local_refresh_jobs(owner,created);
    CREATE TABLE IF NOT EXISTS local_refresh_items (
      job TEXT NOT NULL REFERENCES local_refresh_jobs(id) ON DELETE CASCADE, book INTEGER NOT NULL,
      proposal TEXT, version TEXT, PRIMARY KEY(job,book)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS local_refresh_covers(
      job TEXT NOT NULL, book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      jpeg BLOB NOT NULL, PRIMARY KEY(job,book),
      FOREIGN KEY(job,book) REFERENCES local_refresh_items(job,book) ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS local_refresh_reviews ON local_refresh_items(job,book) WHERE proposal IS NOT NULL;
    CREATE INDEX IF NOT EXISTS local_refresh_pending ON local_refresh_items(job,book) WHERE proposal IS NULL;
    CREATE TABLE IF NOT EXISTS local_refresh_failures (
      job TEXT NOT NULL REFERENCES local_refresh_jobs(id) ON DELETE CASCADE, book INTEGER NOT NULL,
      version TEXT NOT NULL, title TEXT NOT NULL, providers TEXT NOT NULL, retained TEXT NOT NULL,
      retry_at INTEGER NOT NULL, retry TEXT REFERENCES local_refresh_jobs(id) ON DELETE SET NULL,
      PRIMARY KEY(job,book)
    ) WITHOUT ROWID;
    CREATE UNIQUE INDEX IF NOT EXISTS local_refresh_retry ON local_refresh_failures(retry,book) WHERE retry IS NOT NULL;
    UPDATE local_refresh_jobs SET status='queued' WHERE status='running';
  `)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('local_refresh_jobs') WHERE name='scheduled'").get())
    db.exec('ALTER TABLE local_refresh_jobs ADD COLUMN scheduled INTEGER NOT NULL DEFAULT 0')
  if (!db.prepare("SELECT 1 FROM pragma_table_info('local_refresh_jobs') WHERE name='quick'").get())
    db.exec('ALTER TABLE local_refresh_jobs ADD COLUMN quick TEXT')
  const create = db.prepare("INSERT INTO local_refresh_jobs(id,owner,library,book,automatic,revision,review,status,created,updated) " +
    "VALUES(?,?,?,?,?,?,?,'queued',?,?)")
  const get = db.prepare('SELECT * FROM local_refresh_jobs WHERE id=?')
  const findBook = db.prepare('SELECT * FROM visible_local_books WHERE id=?')
  const queue = db.prepare('INSERT INTO local_refresh_items(job,book) VALUES(?,?)')
  const failedLookup = db.prepare('INSERT INTO local_refresh_failures(job,book,version,title,providers,retained,retry_at) VALUES(?,?,?,?,?,?,?)')
  const previous = db.prepare('SELECT job,version,retained FROM local_refresh_failures WHERE retry=? AND book=?')
  const forget = db.prepare('DELETE FROM local_refresh_failures WHERE job=? AND book=?')
  const busy = db.prepare("SELECT 1 FROM local_refresh_jobs WHERE library=? AND status IN ('queued','running') AND automatic=0")
  const pending = db.prepare('SELECT book,version FROM local_refresh_items WHERE job=? AND proposal IS NULL ORDER BY book LIMIT 1')
  const remove = db.prepare('DELETE FROM local_refresh_items WHERE job=? AND book=?')
  const save = db.prepare('UPDATE local_books SET metadata=? WHERE id=?')
  const stop = db.prepare('UPDATE local_refresh_jobs SET status=?,message=?,updated=? WHERE id=?')
  const clearPending = db.prepare('DELETE FROM local_refresh_items WHERE job=? AND proposal IS NULL')
  const increment = db.prepare('UPDATE local_refresh_jobs SET completed=completed+1, applied=applied+?, failed=failed+?, unmatched=unmatched+?, updated=? WHERE id=?')
  const next = db.prepare("SELECT * FROM local_refresh_jobs WHERE status='queued' ORDER BY created,rowid LIMIT 1")
  const waiting = db.prepare("SELECT id FROM local_refresh_jobs WHERE automatic=1 AND owner=? AND library=? AND revision=? AND status='queued' LIMIT 1")
  const proposalById = db.prepare('SELECT * FROM local_refresh_items WHERE job=? AND book=? AND proposal IS NOT NULL')
  const staged = db.prepare('SELECT jpeg FROM local_refresh_covers WHERE job=? AND book=?')
  const stage = db.prepare('INSERT INTO local_refresh_covers(job,book,jpeg) VALUES(?,?,?)')
  const stagedSize = db.prepare('SELECT coalesce(sum(length(jpeg)),0) AS bytes FROM local_refresh_covers')
  const propose = db.prepare('UPDATE local_refresh_items SET proposal=?,version=? WHERE job=? AND book=?')
  const schedules = localMetadataSchedule(db, policies, create, wake)
  const checkpoint = db.prepare('UPDATE local_refresh_schedules SET cursor=? WHERE library=? AND owner=? AND policy=?')
  let running
  let controller
  let current
  let closing = false

  function summary(row) {
    return {
      id: row.id, target: { libraryId: row.library, ...(row.book && { bookId: row.book }) },
      ...(row.quick && { quick: JSON.parse(row.quick) }),
      review: Boolean(row.review), automatic: Boolean(row.automatic), scheduled: Boolean(row.scheduled), status: row.status,
      progress: { completed: row.completed, total: row.total, failed: row.failed, applied: row.applied, unmatched: row.unmatched },
      createdAt: row.created, updatedAt: row.updated, message: row.message,
    }
  }

  function detail(row) {
    const count = db.prepare('SELECT count(*) AS n FROM local_refresh_items WHERE job=? AND proposal IS NOT NULL').get(row.id)
    const proposals = db.prepare('SELECT book,proposal FROM local_refresh_items WHERE job=? AND proposal IS NOT NULL ORDER BY book LIMIT 25')
    const { remaining, until, partial } = db.prepare(`SELECT count(*) AS remaining, max(f.retry_at) AS until, count(i.book) AS partial
      FROM local_refresh_failures f LEFT JOIN local_refresh_items i ON i.job=f.job AND i.book=f.book
      WHERE f.job=? AND f.retry IS NULL`).get(row.id)
    const recovery = remaining ? {
      remaining, partial, retryAt: retryTime(until),
      items: db.prepare(`SELECT f.book, f.title, f.providers, f.retry_at, i.proposal IS NOT NULL AS partial
        FROM local_refresh_failures f LEFT JOIN local_refresh_items i ON i.job=f.job AND i.book=f.book
        WHERE f.job=? AND f.retry IS NULL ORDER BY f.book LIMIT 10`).all(row.id).map(item => ({
        bookId: item.book, title: item.title, retryAt: retryTime(item.retry_at), providers: JSON.parse(item.providers), partial: Boolean(item.partial),
      })),
    } : undefined
    return { ...summary(row), recovery, proposals: { remaining: count.n, items: proposals.all(row.id).map(item => ({
      bookId: item.book, proposalId: item.book, ...JSON.parse(item.proposal),
    })) } }
  }

  function finish(job, status, message) {
    transaction(db, () => {
      db.prepare('UPDATE local_refresh_failures SET retry=NULL WHERE retry=?').run(job.id)
      clearPending.run(job.id)
      stop.run(status, message ?? null, now(), job.id)
    })
  }

  function valid(job) {
    policies.requireAdmin(job.owner)
    const policy = policies.policy(job.library)
    check(policy.revision === job.revision, 409, 'Metadata settings changed. Start a new refresh.')
    if (job.quick) {
      const { provider, overrideDetails, overrideCover } = JSON.parse(job.quick)
      policy.providers = policy.providers.filter(row => row.id === provider)
      if (!overrideDetails) {
        policy.settings.replaceMode = 'REPLACE_MISSING'
        policy.settings.mergeCategories = false
      }
      if (!overrideCover && policy.settings.coverMode === 'replace') policy.settings.coverMode = 'missing'
    }
    return policy
  }

  function version(book, settings) {
    const identity = [book.id, book.library, book.hash, book.metadata]
    if (settings.coverMode !== 'off') identity.push(artwork.state(book).revision)
    return digest(JSON.stringify(identity))
  }

  function eligibleCover(book, settings) {
    if (settings.coverMode === 'off' || !fetchArtwork) return
    const metadata = JSON.parse(book.metadata)
    if (metadata.allMetadataLocked || (book.type === 'AUDIOBOOK' ? metadata.audiobookCoverLocked : metadata.coverLocked)) return
    const state = artwork.state(book)
    if (settings.coverMode === 'missing' && (state.original || state.custom)) return
    return { ...state, identical(jpeg) {
      const saved = state.custom && artwork.image(book.id)
      return saved && jpeg.equals(saved)
    } }
  }

  function apply(book, values, jpeg) {
    const metadata = JSON.parse(book.metadata)
    for (const [field, value] of Object.entries(values)) {
      check(!metadata.allMetadataLocked && !metadata[field + 'Locked'], 409, 'A metadata lock changed')
      if (field === 'cover' || field === 'audiobookCover') {
        check(jpeg && (field === 'audiobookCover') === (book.type === 'AUDIOBOOK'), 409, 'Refresh the artwork again.')
        artwork.replace(book, artwork.state(book).revision, jpeg)
      } else metadata[field] = value
    }
    save.run(JSON.stringify(metadata), book.id)
  }

  async function processJob(job, signal) {
    db.prepare("UPDATE local_refresh_jobs SET status='running',updated=? WHERE id=?").run(now(), job.id)
    while (!closing && !signal.aborted) {
      const { settings, providers } = valid(job)
      const item = pending.get(job.id)
      if (!item) {
        const totals = get.get(job.id)
        finish(job, totals.failed && totals.failed === totals.total ? 'failed' : 'completed',
          totals.failed ? 'Some sources were unavailable or books changed. Refresh changed books separately.' : null)
        return
      }
      const book = findBook.get(item.book)
      const prior = previous.get(job.id, item.book)
      let result
      const before = book && version(book, settings)
      if (book?.library === job.library && (!item.version || item.version === before) && (!prior || prior.version === before)) {
        const cover = eligibleCover(book, settings)
        const options = cover ? settings : { ...settings, coverMode: 'off' }
        const sources = sourcesFor(options, providers, Boolean(job.book), book.type)
        result = await match(book, options, sources, signal, () => valid(job), prior && JSON.parse(prior.retained), cover, Boolean(job.quick))
      }
      if (closing || signal.aborted) return
      valid(job)
      const latest = findBook.get(item.book)
      const stale = !result || !latest || version(latest, settings) !== before
      const update = !stale && Object.keys(result.candidate).length > 0
      const automatic = update && !job.review && !result.review
      transaction(db, () => {
        if (job.scheduled) checkpoint.run(item.book, job.library, job.owner, job.revision)
        if (prior) {
          remove.run(prior.job, item.book)
          forget.run(prior.job, item.book)
        }
        if (!stale && result.failed) {
          failedLookup.run(job.id, item.book, before, JSON.parse(book.metadata).title,
            JSON.stringify(result.failures), JSON.stringify(result.retained), result.retryAt)
        }
        if (update && !automatic) {
          if (result.jpeg) {
            check(stagedSize.get().bytes + result.jpeg.length <= 256 * 1024 * 1024, 507, 'Review pending covers to free preview space.')
            stage.run(job.id, item.book, result.jpeg)
          }
          const { candidate, current, sources, uncertain, reasons, editions } = result
          current.title ??= JSON.parse(book.metadata).title
          propose.run(JSON.stringify({ candidate, current, sources, uncertain, reasons, editions, fetchedAt: now() }), before, job.id, item.book)
        } else {
          if (automatic) apply(book, result.candidate, result.jpeg)
          remove.run(job.id, item.book)
        }
        increment.run(Number(automatic), Number(stale || result.failed), Number(!stale && result.unmatched), now(), job.id)
      })
      if (automatic) changed(job.library)
      if (pending.get(job.id)) await yieldTurn()
    }
  }

  async function drain() {
    await yieldTurn()
    while (!closing && (current = next.get())) {
      controller = new AbortController()
      try {
        await processJob(current, controller.signal)
      } catch (error) {
        if (!controller.signal.aborted) {
          finish(current, 'failed', [409, 507].includes(error.status) ? error.message : 'Could not complete the refresh.')
          if (!error.status) console.error('Metadata refresh failed', error.code ?? error.name)
        }
      } finally {
        current = controller = undefined
      }
    }
  }

  function wake() {
    if (!closing) running ??= drain().catch(error => console.error('Metadata queue failed', error.code ?? error.name))
      .finally(() => { running = undefined })
  }

  function enqueue(owner, policy, book, automatic) {
    const library = policy.library.id
    const id = automatic && waiting.get(owner, library, policy.revision)?.id
    const key = id || randomUUID()
    const date = now()
    if (!id) create.run(key, owner, library, automatic ? null : book, Number(automatic), policy.revision,
      Number(policy.settings.reviewBeforeApply), date, date)
    let count = 1
    if (book) queue.run(key, book)
    else {
      const types = localKinds.filter(type =>
        sourcesFor(policy.settings, policy.providers, false, type).length)
      count = db.prepare(`INSERT INTO local_refresh_items(job,book) SELECT ?,id FROM visible_local_books
        WHERE library=? AND type IN (SELECT value FROM json_each(?))`).run(key, library, JSON.stringify(types)).changes
    }
    db.prepare('UPDATE local_refresh_jobs SET total=total+? WHERE id=?').run(count, key)
    wake()
    return key
  }

  function added(library, id) {
    const owner = policies.automaticOwner(library)
    if (!owner) return
    const policy = policies.policy(library)
    const type = db.prepare('SELECT type FROM local_books WHERE id=?').get(id).type
    if (sourcesFor(policy.settings, policy.providers, false, type).length) enqueue(owner, policy, id, true)
  }

  function quickMatch(user, body) {
    const { libraryId, revision, bookIds, provider, overrideDetails, overrideCover } = body
    check(Object.keys(body).every(key => ['libraryId', 'revision', 'bookIds', 'provider', 'overrideDetails', 'overrideCover'].includes(key)))
    check(Array.isArray(bookIds) && bookIds.length > 0 && bookIds.length <= 50 && new Set(bookIds).size === bookIds.length,
      400, 'Choose up to 50 distinct books')
    check(typeof overrideDetails === 'boolean' && typeof overrideCover === 'boolean')
    const policy = policies.policy(integer(libraryId))
    check(revision === policy.revision, 409, 'Reload metadata settings before matching')
    const { settings, providers } = policy
    check(!overrideDetails || settings.replaceMode === 'REPLACE_WHEN_PROVIDED', 400, 'This library only fills missing fields')
    check(!overrideCover || (settings.coverMode === 'replace' && settings.coverOrder.includes(provider)),
      400, 'Cover replacement is unavailable for this source')
    check(!busy.get(libraryId), 409, 'A refresh is already running for this library')
    const id = randomUUID()
    const date = now()
    const quick = JSON.stringify({ provider, overrideDetails, overrideCover })
    transaction(db, () => {
      create.run(id, user, libraryId, null, 0, revision, Number(settings.reviewBeforeApply), date, date)
      db.prepare('UPDATE local_refresh_jobs SET quick=?, total=? WHERE id=?').run(quick, bookIds.length, id)
      const insert = db.prepare('INSERT INTO local_refresh_items(job,book,version) VALUES(?,?,?)')
      for (const key of bookIds) {
        const book = findBook.get(integer(key))
        check(book?.library === libraryId, 404, 'Choose books from one library')
        check(['AUDIOBOOK', 'EPUB', 'PDF'].includes(book.type) &&
          sourcesFor(settings, providers, false, book.type).some(row => row.id === provider),
          400, 'Choose an enabled batch provider for every selected format')
        insert.run(id, key, version(book, settings))
      }
    })
    wake()
    return summary(get.get(id))
  }

  function start(user, body) {
    if (Object.hasOwn(body, 'bookIds')) return quickMatch(user, body)
    check(Object.keys(body).every(key => ['bookId', 'libraryId', 'revision'].includes(key)) &&
      Object.hasOwn(body, 'bookId') !== Object.hasOwn(body, 'libraryId'), 400, 'Choose one book or one library')
    const book = body.bookId === undefined ? null : findBook.get(integer(body.bookId))
    check(body.bookId === undefined || book, 404, 'Book unavailable')
    const policy = policies.policy(book?.library ?? integer(body.libraryId))
    check(body.revision === policy.revision, 409, 'Reload metadata settings before refreshing')
    check(sourcesFor(policy.settings, policy.providers, Boolean(book), book?.type).length, 400,
      book ? 'Choose an enabled provider for this format in the field priorities.'
        : 'Choose an enabled library-wide provider in the field priorities.')
    check(!busy.get(policy.library.id), 409, 'A refresh is already running for this library')
    const id = transaction(db, () => enqueue(user, policy, book?.id ?? null, false))
    return summary(get.get(id))
  }

  function retry(job, body) {
    check(Object.keys(body).every(key => key === 'bookId'))
    const book = body.bookId === undefined ? null : integer(body.bookId)
    check(!active(job) && !busy.get(job.library), 409, 'A refresh is already running for this library')
    valid(job)
    const id = randomUUID()
    const date = now()
    transaction(db, () => {
      create.run(id, job.owner, job.library, job.book, 0, job.revision, 1, date, date)
      const { changes } = db.prepare(`UPDATE local_refresh_failures SET retry=?
        WHERE job=? AND retry IS NULL AND (? IS NULL OR book=?)`).run(id, job.id, book, book)
      check(changes, 409, 'No failed lookups remain for this selection.')
      const { until } = db.prepare('SELECT max(retry_at) AS until FROM local_refresh_failures WHERE retry=?').get(id)
      check(until <= Date.now(), 409, 'A provider requested a delay. Check the retry time for this selection.')
      db.prepare('INSERT INTO local_refresh_items(job,book) SELECT retry,book FROM local_refresh_failures WHERE retry=?').run(id)
      db.prepare('UPDATE local_refresh_jobs SET total=?,quick=? WHERE id=?').run(changes, job.quick, id)
    })
    wake()
    return summary(get.get(id))
  }

  function review(job, body) {
    check(Object.keys(body).every(key => ['proposalId', 'fields', 'decision'].includes(key)))
    check(body.decision === 'accept' || body.fields === undefined)
    const proposal = proposalById.get(job.id, integer(body.proposalId))
    check(proposal, 409, 'This match is no longer pending')
    check(!db.prepare('SELECT retry FROM local_refresh_failures WHERE job=? AND book=?').get(job.id, proposal.book)?.retry,
      409, 'This match is being retried.')
    check(['accept', 'reject'].includes(body.decision))
    const accept = body.decision === 'accept'
    transaction(db, () => {
      if (accept) {
        const { settings } = valid(job)
        const book = findBook.get(proposal.book)
        check(book && version(book, settings) === proposal.version, 409, 'This book changed. Dismiss the match and refresh again.')
        const { candidate } = JSON.parse(proposal.proposal)
        const keys = body.fields === undefined ? Object.keys(candidate) : body.fields
        check(Array.isArray(keys) && keys.length && keys.length === new Set(keys).size &&
          keys.every(key => typeof key === 'string' && Object.hasOwn(candidate, key)), 400, 'Select fields from this match')
        const cover = keys.includes('cover') || keys.includes('audiobookCover')
        apply(book, Object.fromEntries(keys.map(key => [key, candidate[key]])), cover && staged.get(job.id, book.id)?.jpeg)
        db.prepare('UPDATE local_refresh_jobs SET applied=applied+1,updated=? WHERE id=?').run(now(), job.id)
      }
      forget.run(job.id, proposal.book)
      remove.run(job.id, proposal.book)
    })
    if (accept) changed(job.library)
  }

  function handle(client, method, id, action, body, query) {
    const user = client.user
    policies.requireAdmin(user)
    if (!id) {
      if (method === 'POST') return start(user, body)
      check(method === 'GET', 405)
      const page = integer(Number(query.get('page') ?? 0), 0, 1000000)
      const rows = db.prepare(`SELECT j.*, (SELECT count(*) FROM local_refresh_items i
        WHERE i.job=j.id AND i.proposal IS NOT NULL) AS waiting FROM local_refresh_jobs j
        WHERE owner=? ORDER BY created DESC,rowid DESC LIMIT 51 OFFSET ?`).all(user, page * 50)
      return { page, more: rows.length > 50, items: rows.slice(0, 50).map(row => ({ ...summary(row), waiting: row.waiting })) }
    }
    const job = get.get(id)
    check(job?.owner === user, 404, 'Metadata refresh not found')
    if (action) {
      check(method === 'POST', 405)
      if (action === 'retry') return retry(job, body)
      if (action === 'review') review(job, body)
      else if (active(job)) {
        if (current?.id === job.id) controller.abort()
        finish(job, 'cancelled')
      }
    } else check(method === 'GET', 405)
    return detail(get.get(id))
  }

  function schedule(user, library, method, body) {
    const result = schedules.manage(user, library, method, body)
    return method === 'POST' ? summary(get.get(result)) : result
  }

  function preview(user, id, bookId) {
    policies.requireAdmin(user)
    const job = get.get(id)
    check(job?.owner === user, 404)
    const proposal = proposalById.get(id, bookId)
    const book = findBook.get(bookId)
    check(proposal && book?.library === job.library, 404)
    const { settings } = valid(job)
    check(version(book, settings) === proposal.version, 409, 'The current cover or book has changed.')
    const image = staged.get(id, bookId)
    check(image, 404)
    return image.jpeg
  }

  const matcher = bookMatcher(db, { policies, changed, editableBook, version, eligibleCover, apply,
    search: editionSearch(plugins, readMetadata), fetchArtwork })
  return { handle, added, schedule, preview, matcher,
    listen() {
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS discard_owner_previews AFTER DELETE ON local_accounts
        BEGIN
          DELETE FROM local_refresh_covers WHERE job IN (SELECT id FROM local_refresh_jobs WHERE owner=OLD.id);
        END`)
      schedules.listen()
      wake()
    },
    async close() {
      closing = true
      schedules.close()
      controller?.abort()
      await running
    },
  }
}
