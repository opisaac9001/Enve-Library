import { check, integer } from './common.mjs'

const statuses = { IN_PROGRESS: 'running', COMPLETED: 'completed', ERROR: 'failed', CANCELLED: 'cancelled' }
const terminal = new Set(['completed', 'failed', 'cancelled'])
const strings = { title: 300, subtitle: 300, publisher: 240, seriesName: 240, description: 10000 }
const lists = { authors: 'authors', tags: 'tags', genres: 'categories' }
const supported = [...Object.keys(strings), ...Object.keys(lists), 'seriesNumber', 'seriesTotal']
const proposalLimit = 25
const listLimit = 50
const refreshLimit = 5
const taskId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0
const plain = (value) => typeof value === 'string' ? value.normalize('NFC').replace(/<[^>]*>/g, '').trim() : ''
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u

function candidate(metadata) {
  const result = {}
  for (const [key, max] of Object.entries(strings)) {
    const value = plain(metadata?.[key])
    if (value && [...value].length <= max && !control.test(value)) result[key] = value
  }
  const { seriesNumber, seriesTotal } = metadata ?? {}
  if (Number.isFinite(seriesNumber) && seriesNumber >= 0 && seriesNumber <= 100000) result.seriesNumber = seriesNumber
  if (Number.isInteger(seriesTotal) && seriesTotal > 0 && seriesTotal <= 1000000) result.seriesTotal = seriesTotal
  for (const [key, upstream] of Object.entries(lists)) {
    const source = metadata?.[upstream]
    if (!Array.isArray(source)) continue
    const items = []
    const seen = new Set()
    for (const item of source) {
      const value = plain(item)
      const limit = key === 'tags' ? 100 : 120
      if (!value || [...value].length > limit || /[\r\n\t]/.test(value) || control.test(value)) continue
      if (key === 'tags' && value.includes(',')) continue
      if (seen.has(value.toLowerCase())) continue
      seen.add(value.toLowerCase())
      items.push(value)
      if (items.length === 80) break
    }
    if (items.length) result[key] = items
  }
  return result
}

export function metadataJobs(db, catalog, editMetadata, libraryRevision) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS metadata_jobs(
      id TEXT PRIMARY KEY, user INTEGER NOT NULL, kind TEXT NOT NULL, target INTEGER NOT NULL, library INTEGER,
      review INTEGER NOT NULL, status TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS metadata_jobs_user ON metadata_jobs(user, createdAt);
    CREATE TABLE IF NOT EXISTS metadata_reviews(
      job TEXT NOT NULL, proposal INTEGER NOT NULL, book INTEGER NOT NULL, decision TEXT NOT NULL, fields TEXT NOT NULL,
      decidedAt TEXT NOT NULL, PRIMARY KEY(job, proposal)
    );
  `)
  const insert = db.prepare(
    'INSERT INTO metadata_jobs(id,user,kind,target,library,review,status,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?)',
  )
  const owned = db.prepare('SELECT * FROM metadata_jobs WHERE id=? AND user=?')
  const recent = db.prepare('SELECT * FROM metadata_jobs WHERE user=? ORDER BY createdAt DESC, rowid DESC LIMIT ?')
  const progress = db.prepare('UPDATE metadata_jobs SET status=?, completed=?, total=?, updatedAt=? WHERE id=?')
  const reviewed = db.prepare('SELECT decision, fields FROM metadata_reviews WHERE job=? AND proposal=?')
  const decide = db.prepare(
    'INSERT OR REPLACE INTO metadata_reviews(job,proposal,book,decision,fields,decidedAt) VALUES (?,?,?,?,?,?)',
  )
  const reviewing = new Set()

  async function account(client) {
    const me = await client.get('users/me')
    check(me.id === client.user, 401)
    check(me.permissions?.admin && !me.permissions.demoUser, 403)
    return me.permissions
  }

  function row(client, id) {
    check(typeof id === 'string' && taskId.test(id), 404, 'Metadata job not found')
    const job = owned.get(id, client.user)
    check(job, 404, 'Metadata job not found')
    return job
  }

  async function upstream(client, job) {
    let task
    try {
      task = (await client.metadataTask(job.id))?.task
    } catch (error) {
      if (error.status !== 404) throw error
      return null
    }
    check(task?.id === job.id && task.initiatedBy === client.user, 404, 'Metadata job not found')
    return task
  }

  function track(job, task) {
    if (!task) return job
    const reported = statuses[task.status] ?? job.status
    const status = reported === 'running' && (job.status === 'cancelling' || job.status === 'cancelled') ? 'cancelling' : reported
    const next = { ...job, status, completed: count(task.completed), total: count(task.totalBooks), updatedAt: new Date().toISOString() }
    progress.run(next.status, next.completed, next.total, next.updatedAt, job.id)
    return next
  }

  function summary(job) {
    return {
      id: job.id,
      target: job.kind === 'library' ? { libraryId: job.target } : { bookId: job.target, libraryId: job.library },
      review: job.review === 1,
      status: job.status,
      progress: { completed: Math.min(job.completed, job.total), total: job.total },
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    }
  }

  function detail(job, task) {
    const pending = (task?.proposals ?? []).filter((proposal) =>
      proposal?.taskId === job.id && proposal.status === 'FETCHED' && Number.isSafeInteger(proposal.proposalId) &&
      Number.isSafeInteger(proposal.bookId))
    return {
      ...summary(job),
      proposals: {
        remaining: pending.length,
        items: pending.slice(0, proposalLimit).map((proposal) => ({
          proposalId: proposal.proposalId,
          bookId: proposal.bookId,
          fetchedAt: typeof proposal.fetchedAt === 'string' ? proposal.fetchedAt : null,
          candidate: candidate(proposal.metadataJson),
        })),
      },
    }
  }

  async function policy(client, libraryId) {
    const settings = await client.get('settings')
    const options = settings?.libraryMetadataRefreshOptions?.find((entry) => entry?.libraryId === libraryId) ??
      settings?.defaultMetadataRefreshOptions
    check(options, 403)
    return options.reviewBeforeApply === true
  }

  async function start(client, permissions, body) {
    const keys = Object.keys(body)
    let kind, target, library, options
    if (Object.hasOwn(body, 'libraryId')) {
      check(keys.every((key) => key === 'libraryId' || key === 'revision'), 400, 'Start one library or one book')
      check(permissions.canBulkAutoFetchMetadata, 403, 'Bulk metadata refresh is not allowed for this account')
      library = target = integer(body.libraryId)
      let found
      try {
        found = await client.get('libraries/' + target)
      } catch (error) {
        if (error.status === 403 || error.status === 404) check(false, 404, 'Library not found')
        throw error
      }
      check(found?.id === target, 404, 'Library not found')
      kind = 'library'
      options = { refreshType: 'LIBRARY', libraryId: target }
    } else {
      check(Object.hasOwn(body, 'bookId') && keys.every((key) => key === 'bookId' || key === 'revision'), 400,
        'Start one library or one book')
      target = integer(body.bookId)
      const book = await catalog.detail(client, target)
      library = book.libraryId
      check(Number.isSafeInteger(library), 502)
      kind = 'book'
      options = { refreshType: 'BOOKS', bookIds: [target] }
    }
    if (body.revision !== undefined) {
      check(typeof body.revision === 'string' && libraryRevision, 400)
      check(body.revision === await libraryRevision(client, library), 409, 'Library metadata settings changed. Reload before refreshing.')
    }
    const review = await policy(client, library)
    const result = await client.post('tasks/start', { taskType: 'REFRESH_METADATA_MANUAL', options })
    check(result?.status === 'ACCEPTED' && typeof result.taskId === 'string' && taskId.test(result.taskId), 502)
    const now = new Date().toISOString()
    insert.run(result.taskId, client.user, kind, target, library, review ? 1 : 0, 'queued', now, now)
    return summary(owned.get(result.taskId, client.user))
  }

  async function list(client) {
    const jobs = recent.all(client.user, listLimit)
    const active = jobs.filter((job) => !terminal.has(job.status)).slice(0, refreshLimit)
    const fresh = new Map(await Promise.all(active.map(async (job) => [job.id, track(job, await upstream(client, job))])))
    return { items: jobs.map((job) => summary(fresh.get(job.id) ?? job)) }
  }

  async function cancel(client, job) {
    const task = await upstream(client, job)
    const current = track(job, task)
    if (terminal.has(current.status)) return detail(current, task)
    const response = await client.request('tasks/' + job.id + '/cancel', undefined, undefined, 'DELETE')
    await response.body?.cancel()
    check(response.ok || response.status === 404, response.status === 403 ? 403 : 502, 'Grimmory declined the request')
    const after = await upstream(client, job)
    const next = track(current, after)
    if (!response.ok || terminal.has(next.status)) return detail(next, after)
    const status = after ? 'cancelling' : 'cancelled'
    const now = new Date().toISOString()
    progress.run(status, next.completed, next.total, now, job.id)
    return detail({ ...next, status, updatedAt: now }, after)
  }

  async function review(client, job, body) {
    const keys = Object.keys(body)
    check(keys.every((key) => ['proposalId', 'decision', 'fields'].includes(key)), 400, 'Unsupported review option')
    const proposalId = integer(body.proposalId)
    check(body.decision === 'accept' || body.decision === 'reject', 400, 'Choose accept or reject')
    check(body.fields === undefined || body.decision === 'accept', 400, 'Fields apply only when accepting')
    if (body.fields !== undefined)
      check(Array.isArray(body.fields) && body.fields.length > 0 && body.fields.every((field) => supported.includes(field)) &&
        new Set(body.fields).size === body.fields.length, 400, 'Choose supported metadata fields')

    const key = job.id + ':' + proposalId
    check(!reviewing.has(key), 409, 'This proposal is already being reviewed')
    reviewing.add(key)
    try {
      const task = await upstream(client, job)
      check(task, 404, 'Metadata job not found')
      const proposal = task.proposals?.find((item) => item?.proposalId === proposalId && item.taskId === job.id)
      if (!proposal || proposal.status !== 'FETCHED') {
        const prior = reviewed.get(job.id, proposalId)
        check(prior, 404, 'Proposal not found')
        const fields = JSON.parse(prior.fields)
        check(prior.decision === body.decision && (body.fields === undefined ||
          (body.fields.length === fields.length && body.fields.every((field) => fields.includes(field)))),
        409, 'This proposal was already reviewed')
        return detail(track(job, task), task)
      }
      const prior = reviewed.get(job.id, proposalId)
      const bookId = integer(proposal.bookId)
      if (prior) {
        const fields = JSON.parse(prior.fields)
        check(prior.decision === body.decision && (body.fields === undefined ||
          (body.fields.length === fields.length && body.fields.every((field) => fields.includes(field)))),
        409, 'This proposal was already reviewed')
        await catalog.detail(client, bookId)
      } else if (body.decision === 'accept') {
        const proposed = candidate(proposal.metadataJson)
        const fields = body.fields ?? Object.keys(proposed)
        check(fields.length > 0 && fields.every((field) => Object.hasOwn(proposed, field)), 400, 'Nothing to apply from this proposal')
        await editMetadata(client, catalog, bookId, Object.fromEntries(fields.map((field) => [field, proposed[field]])))
        decide.run(job.id, proposalId, bookId, body.decision, JSON.stringify(fields), new Date().toISOString())
      } else {
        await catalog.detail(client, bookId)
        decide.run(job.id, proposalId, bookId, body.decision, '[]', new Date().toISOString())
      }
      await client.metadataTask(job.id, proposalId, body.decision === 'accept' ? 'ACCEPTED' : 'REJECTED')
      const after = await upstream(client, job)
      return detail(track(job, after), after)
    } finally {
      reviewing.delete(key)
    }
  }

  return async function handle(client, method, id, action, body) {
    const permissions = await account(client)
    if (id === undefined) {
      check(action === undefined, 404)
      if (method === 'GET') return list(client)
      check(method === 'POST', 405)
      check(body && typeof body === 'object' && !Array.isArray(body))
      return start(client, permissions, body)
    }
    const job = row(client, id)
    if (action === undefined) {
      check(method === 'GET', 405)
      const task = await upstream(client, job)
      return detail(track(job, task), task)
    }
    check(action === 'cancel' || action === 'review', 404)
    check(method === 'POST', 405)
    if (action === 'cancel') return cancel(client, job)
    check(body && typeof body === 'object' && !Array.isArray(body))
    return review(client, job, body)
  }
}
