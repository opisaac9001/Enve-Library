import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, password } from './standalone-fixture.mjs'
import { archive } from './epub-fixture.mjs'
import { metadataReader } from '../lib/metadata-sources.mjs'

const jobs = 'enve/admin/metadata/jobs'
const policy = 'enve/admin/metadata/libraries/1'
const titles = ['Clear Water', 'Harbor', 'Open Sea']

async function setup(t, titlesToScan = titles) {
  const { api, media, data, start, stop, folders, login, rescan, query } = await fixture(t)
  const calls = []
  const providers = ['atlas', 'charts']
  const state = { offline: true }
  const options = {
    origins: providers.map(name => 'http://' + name + '.test').join(','),
    async fetcher(address, { signal }) {
      const url = new URL(address)
      const key = url.hostname.split('.')[0]
      if (url.pathname === '/provider/info') return Response.json({ name: key, key, version: '1', capabilities: ['search'] })
      const title = url.searchParams.get('query')
      calls.push(key + '/' + title)
      const match = { title, authors: ['Avery Lane'], id: 'book' }
      if (key === 'atlas') return Response.json({ matches: title === 'Open Sea' ? [] : [{ ...match, publisher: 'Atlas Press' }] })
      if (state.wait) {
        state.wait.resolve()
        await delay(5000, null, { signal })
      }
      if (state.offline && title !== 'Clear Water') return new Response('private provider error', { status: state.code ?? 500, headers: state.headers })
      return Response.json({ matches: [{ ...match, description: 'Navigation', publisher: 'Chart House' }] })
    },
  }
  for (const title of titlesToScan) {
    await writeFile(join(media, title + '.epub'), archive([
      ['mimetype', 'application/epub+zip'],
      ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'],
      ['book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>' + title +
        '</dc:title><dc:creator>Avery Lane</dc:creator></metadata><manifest><item id="s" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="s"/></spine></package>'],
      ['a.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body>Water</body></html>'],
    ]))
  }
  await start({ username: 'admin', password, folders }, options)
  const token = await login('admin')
  const get = path => api(path, { token })
  const post = (path, body, status = 200, as = token) => api(path, { token: as, body, method: 'POST', status })
  const patch = async changes => api(policy, { token, method: 'PATCH', body: { revision: (await get(policy)).revision, ...changes } })
  await rescan(token)
  for (const key of providers) await post('enve/admin/plugins', { baseUrl: 'http://' + key + '.test', enabled: true })
  const read = await get(policy)
  const [atlas, charts] = providers.map(key => read.providers.find(p => p.label === key).id)
  const { revision } = await patch({ reviewBeforeApply: false, fieldOrder: { publisher: [atlas, charts], description: [charts] } })
  const finish = async ({ id }) => {
    for (let i = 0; i < 200; i++) {
      const job = await get(jobs + '/' + id)
      if (!['running', 'queued'].includes(job.status)) return job
      await delay(15)
    }
    assert.fail('Refresh did not finish')
  }
  return { api, token, data, login, calls, state, post, get, patch, finish,
    refresh: async () => finish(await post(jobs, { revision, libraryId: 1 }, 202)),
    restart: async update => {
      await stop()
      if (update) {
        const db = new DatabaseSync(join(data, 'native.sqlite'))
        try { update(db) } finally { db.close() }
      }
      await start({ folders }, options)
    },
    books: async () => (await query(token)).items,
  }
}

test('retry after restart reuses positive and empty answers, leaves successful titles alone and requires review', async t => {
  const { api, login, data, calls, state, post, get, refresh, restart, finish, books } = await setup(t)
  assert.ok((await api('enve')).features.includes('metadata-recovery-v1'))
  const first = await refresh()
  assert.deepEqual(first.progress, { total: 3, completed: 3, applied: 1, failed: 2, unmatched: 0 })
  assert.equal(first.recovery.remaining, 2)
  const partial = first.recovery.items.find(item => item.partial)
  assert.equal(partial.title, 'Harbor')
  assert.deepEqual(partial.providers, ['charts'])
  assert.equal(first.proposals.items[0].candidate.publisher, 'Atlas Press')
  assert.equal(calls.length, 6)
  assert.ok(!JSON.stringify(first).includes('retained'))
  const path = jobs + '/' + first.id
  const retry = path + '/retry'
  for (const [username, admin, status] of [['reader', false, 403], ['other', true, 404]]) {
    await post('enve/admin/accounts', { username, admin, password, libraryIds: [1], email: username + '@example.invalid' }, 201)
    await post(retry, {}, status, await login(username))
  }
  await post(retry, { libraryId: 2 }, 400)
  await post(retry, { bookId: (await books()).find(b => b.title === 'Clear Water').id }, 409)
  await restart()
  assert.ok(!(await readFile(join(data, 'native.sqlite'))).includes('private provider error'))
  assert.deepEqual((await get(path)).recovery, first.recovery)
  state.offline = false
  const second = await finish(await post(retry, { bookId: partial.bookId }, 202))
  assert.notEqual(second.id, first.id)
  assert.equal(second.review, true)
  assert.deepEqual(second.progress, { total: 1, completed: 1, applied: 0, failed: 0, unmatched: 0 })
  assert.deepEqual(second.proposals.items[0].candidate, { description: 'Navigation', publisher: 'Atlas Press' })
  assert.equal((await get(path)).recovery.remaining, 1)
  const accept = { proposalId: partial.bookId, decision: 'accept', fields: ['description'] }
  await post(path + '/review', accept, 409)
  await post(jobs + '/' + second.id + '/review', accept)
  assert.equal((await get('books/' + partial.bookId)).description, 'Navigation')
  assert.equal((await get('books/' + partial.bookId)).publisher, null)
  const third = await finish(await post(retry, {}, 202))
  assert.equal(third.proposals.items[0].candidate.publisher, 'Chart House')
  assert.deepEqual(calls.slice(6), ['charts/Harbor', 'charts/Open Sea'])
  assert.equal((await get(path)).recovery, undefined)
  await post(retry, {}, 409)
})

test('cancellation releases the original partial review and repeated outages move recovery to the new job', async t => {
  const { calls, state, post, get, refresh, finish, patch } = await setup(t, ['Harbor'])
  const first = await refresh()
  const path = jobs + '/' + first.id
  const reject = { decision: 'reject', proposalId: first.proposals.items[0].proposalId }
  state.wait = Promise.withResolvers()
  const child = await post(path + '/retry', {}, 202)
  await state.wait.promise
  await post(path + '/retry', {}, 409)
  await post(path + '/review', reject, 409)
  await post(jobs + '/' + child.id + '/cancel', {})
  assert.deepEqual((await get(path)).recovery, first.recovery)
  state.wait = undefined
  const repeated = await finish(await post(path + '/retry', {}, 202))
  assert.equal(repeated.status, 'failed')
  assert.deepEqual(repeated.recovery, first.recovery)
  assert.equal((await get(path)).proposals.remaining, 0)
  assert.deepEqual(calls.filter(call => call.startsWith('atlas')), ['atlas/Harbor'])
  const followup = jobs + '/' + repeated.id
  await patch({ mergeCategories: true })
  await post(followup + '/retry', {}, 409)
  await post(followup + '/review', reject)
  assert.equal((await get(followup)).recovery, undefined)
})

test('edited books are skipped before contacting a failed provider', async t => {
  const { api, token, calls, state, post, refresh, finish } = await setup(t, ['Harbor'])
  const first = await refresh()
  const { bookId } = first.recovery.items[0]
  await api('books/' + bookId + '/metadata', { token, method: 'PATCH', body: { tags: ['Protected'] } })
  state.offline = false
  const next = await finish(await post(jobs + '/' + first.id + '/retry', {}, 202))
  assert.equal(next.progress.failed, 1)
  assert.equal(next.proposals.remaining, 0)
  assert.equal(next.recovery, undefined)
  assert.equal(calls.length, 2)
})

test('plugin throttling suppresses repeated calls, limits recovery previews and survives restart', async t => {
  const { get, post, state, refresh, calls, restart } = await setup(t, Array.from({ length: 12 }, (_, i) => 'Tide ' + i))
  state.code = 429
  state.headers = { 'Retry-After': '120' }
  const before = Date.now()
  const first = await refresh()
  assert.equal(first.recovery.remaining, 12)
  assert.equal(first.recovery.items.length, 10)
  assert.equal(first.recovery.partial, 12)
  assert.equal(first.recovery.items[0].retryAt, first.recovery.retryAt)
  assert.ok(Date.parse(first.recovery.retryAt) >= before + 120000)
  assert.equal(calls.filter(call => call.startsWith('charts')).length, 1)
  await restart()
  const path = jobs + '/' + first.id
  await post(path + '/retry', {}, 409)
  assert.equal((await get(path)).recovery.remaining, 12)
  assert.equal((await get(jobs)).items.length, 1)
})

test('built-in providers honor HTTP dates without sending the next query', async () => {
  const until = new Date(Date.now() + 120000).toUTCString()
  let calls = 0
  const read = metadataReader(async () => {
    calls++
    return new Response(null, { status: 503, headers: { 'Retry-After': until } })
  })
  for (const status of [502, 429]) {
    await assert.rejects(read('AppleBooks', new URL('https://itunes.apple.com/search'), new AbortController().signal, () => {}),
      error => error.status === status && error.retryAt === Date.parse(until))
  }
  assert.equal(calls, 1)
})

const schedule = policy + '/schedule'
async function scheduler(t) {
  const context = await setup(t)
  const { api, token, get, post, finish, restart } = context
  const revisions = async () => ({ revision: (await get(schedule)).revision, policyRevision: (await get(policy)).revision })
  const save = async (body = {}, status = 200) => api(schedule, { token, method: 'PATCH', status, body: {
    enabled: true, time: '05:45', batchSize: 2, ...await revisions(), ...body,
  } })
  const run = async (status = 202) => post(schedule, await revisions(), status)
  const due = async () => restart(db => db.exec('UPDATE local_refresh_schedules SET due=1'))
  return { ...context, revisions, save, run, due, batch: async () => finish(await run()) }
}

test('scheduled batches share a durable cursor, skip unresolved titles and hold even confident results', async t => {
  const { api, get, post, save, run, due, calls, state, finish, batch } = await scheduler(t)
  assert.ok((await api('enve')).features.includes('metadata-schedules-v1'))
  const initial = await get(schedule)
  assert.equal(initial.enabled, false)
  assert.equal(initial.nextRun, null)
  for (const invalid of [{ time: '24:00' }, { time: '9' }, { batchSize: 0 }, { batchSize: 501 }, { enabled: 1 }])
    await save(invalid, 400)
  const enabled = await save()
  assert.ok(enabled.nextRun.endsWith('T05:45:00.000Z'))
  await save({ revision: initial.revision }, 409)
  const first = await batch()
  assert.equal(first.progress.total, 2)
  assert.equal(first.scheduled, true)
  assert.equal(first.progress.applied, 0)
  assert.equal(first.review, true)
  assert.equal((await get(schedule)).nextRun, enabled.nextRun)
  assert.equal(calls.length, 4)
  await due()
  const jobsPage = await get(jobs)
  assert.equal(jobsPage.items.length, 2)
  const second = await finish(jobsPage.items[0])
  assert.equal(second.progress.total, 1)
  assert.equal(new Set(calls).size, 6)
  assert.ok(Date.parse((await get(schedule)).nextRun) > Date.now())
  await run(409)
  const clear = [...first.proposals.items, ...second.proposals.items].find(item => item.current.title === 'Clear Water')
  const source = first.proposals.items.includes(clear) ? first : second
  await post(jobs + '/' + source.id + '/review', { decision: 'reject', proposalId: clear.proposalId })
  state.offline = false
  const third = await batch()
  assert.equal(third.progress.total, 1)
  assert.equal(third.proposals.items[0].bookId, clear.bookId)
  assert.equal(calls.length, 8)
  const paused = await save({ enabled: false })
  assert.equal(paused.nextRun, null)
  await run(409)
})

test('daily refresh enforces ownership, opt-in, saved policy and admin grants before lookups', async t => {
  const { api, get, post, login, revisions, save, run, due, calls, patch, restart } = await scheduler(t)
  await save()
  for (const [username, admin, status] of [['reader', false, 403], ['other', true, 409]]) {
    await post('enve/admin/accounts', { username, password, admin, email: username + '@example.invalid', libraryIds: [1] }, 201)
    const as = await login(username)
    await post(schedule, await revisions(), status, as)
    if (!admin) await api(schedule, { token: as, status: 403 })
    else assert.equal((await api(schedule, { token: as })).owned, false)
  }
  const stale = await revisions()
  await patch({ mergeCategories: true })
  assert.equal((await get(schedule)).enabled, false)
  await post(schedule, stale, 409)
  await run(409)
  await due()
  assert.equal((await get(schedule)).nextRun, null)
  assert.equal(calls.length, 0)
  await save()
  const other = await login('other')
  await restart(db => db.exec("UPDATE local_accounts SET admin=0 WHERE username='admin'; UPDATE local_refresh_schedules SET due=1"))
  assert.equal((await api(schedule, { token: other })).enabled, false)
  assert.equal(calls.length, 0)
})

test('schedule does not overlap jobs or lose the unprocessed portion of a cancelled batch', async t => {
  const { save, run, state, post, calls, batch } = await scheduler(t)
  await save({ batchSize: 1 })
  state.wait = Promise.withResolvers()
  const first = await run()
  await state.wait.promise
  await run(409)
  await post(jobs + '/' + first.id + '/cancel', {})
  const original = calls[0].split('/')[1]
  state.wait = undefined
  state.offline = false
  const second = await batch()
  assert.equal(second.proposals.items[0].current.title, original)
})

test('a large library only queues the next eligible slice and rejects replay of a run', async t => {
  const { save, restart, revisions, post, finish, calls, state, batch } = await scheduler(t)
  state.offline = false
  await save({ batchSize: 30 })
  await restart(db => db.exec(`
    WITH RECURSIVE titles(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM titles WHERE n<10000)
    INSERT INTO local_books(library,name,extension,type,bytes,hash,metadata,added)
      SELECT 1,'Guide '||n||'.epub','epub','EPUB',512,printf('%064x',n),
        json_object('title','Guide '||n,'authors',json_array('Avery Lane')),datetime('now')
      FROM titles`))
  const initial = await revisions()
  const first = await finish(await post(schedule, initial, 202))
  assert.equal(first.progress.total, 30)
  assert.equal(first.proposals.remaining, 30)
  assert.equal(first.proposals.items.length, 25)
  await post(schedule, initial, 409)
  const second = await batch()
  assert.equal(second.proposals.remaining, 30)
  assert.equal(calls.length, 120)
  assert.equal(new Set(calls).size, 120)
})

test('a retry interrupted during a lookup resumes without losing previous provider answers', async t => {
  const { post, get, state, refresh, calls, restart, finish } = await setup(t, ['Harbor'])
  const original = await refresh()
  const path = jobs + '/' + original.id
  state.wait = Promise.withResolvers()
  const retry = await post(path + '/retry', {}, 202)
  await state.wait.promise
  state.wait = undefined
  state.offline = false
  await restart()
  const result = await finish(retry)
  assert.equal(result.status, 'completed')
  assert.equal(result.proposals.items[0].candidate.publisher, 'Atlas Press')
  assert.equal(result.proposals.items[0].candidate.description, 'Navigation')
  assert.equal((await get(path)).proposals.remaining, 0)
  assert.equal(calls.filter(call => call === 'atlas/Harbor').length, 1)
})
