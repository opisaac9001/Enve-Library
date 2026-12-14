import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const asin = 'B012345678'
const region = 'us'
const provider = {
  asin, region, runtimeLengthMs: 17000, isAccurate: true, brandIntroDurationMs: 3000, brandOutroDurationMs: 2000,
  chapters: ['Intro', 'Opening', 'Bridge', 'Finale', 'Credits'].map((title, i) =>
    ({ title, startOffsetMs: [0, 3000, 7754, 12200, 15000][i] })),
}
const settings = 'enve/admin/metadata/libraries/1'

async function setup(t, respond = () => Response.json(provider)) {
  const f = await fixture(t)
  const calls = []
  await f.start({ username: 'admin', password, metadataFetch: (address, init) => {
    calls.push({ address, init })
    return respond()
  } })
  const token = await f.login('admin')
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=12', '-metadata',
    'asin=' + asin, '-metadata', 'title=Island', '-f', 'mp3', 'pipe:1'])
  const id = await managedEdition(f.url(), token, 'Island.mp3', audio)
  const path = 'audiobooks/' + id + '/'
  const read = (tail, as = token) => f.api(path + tail, { token: as })
  const detail = (as = token) => f.api('books/' + id, { token: as })
  const before = await read('manifest')
  const allow = async allowChapterSearch => f.api(settings, { token, method: 'PATCH',
    body: { revision: (await f.api(settings, { token })).revision, allowChapterSearch } })
  const lookup = (fields = {}, status = 200, as = token) => f.api(path + 'chapters/lookup', {
    method: 'POST', token: as, status, body: { asin, region, chapterRevision: before.chapterRevision, ...fields },
  })
  const edit = (chapters, revision = before.chapterRevision) => f.api(path + 'chapters', { method: 'PUT', token,
    body: { chapters, chapterRevision: revision } })
  return { ...f, calls, token, path, before, allow, lookup, edit, read, detail }
}

test('lookup previews both editions, retains exact times and only the chapter editor writes', async t => {
  const { api, token, before, path, detail, calls, allow, lookup, read, edit } = await setup(t)
  assert.ok((await api('enve')).features.includes('audiobook-chapter-lookup-v1'))
  assert.ok((await api('enve/endpoints')).routes.POST.includes('audiobooks/{bookId}/chapters/lookup'))
  assert.equal((await api(settings, { token })).settings.allowChapterSearch, false)
  assert.equal((await detail()).chapterLookup, undefined)
  await lookup({}, 403)
  await allow(true)
  assert.deepEqual((await detail()).chapterLookup, { asin, region })
  const saved = await api(path + 'playback-state', { token, method: 'PUT', body: {
    assetId: before.assets[0].assetId, positionMs: 5100, baseRevision: 0, manifestRevision: before.revision,
    operationId: crypto.randomUUID(), capturedAt: new Date().toISOString(),
  } })
  await api(path + 'bookmarks', { token, method: 'POST', body: { clientId: 'reader', positionMs: 4836, title: 'Water' } })
  const marks = await read('bookmarks')
  assert.equal(calls.length, 0)
  const match = await lookup({ asin: asin.toLowerCase() })
  assert.deepEqual(match.variants.map(v => [v.trimmed, v.runtimeMs, v.canUseTimings]), [[false, 17000, false], [true, 12000, true]])
  assert.deepEqual(match.variants[1].chapters, [
    { title: 'Opening', startMs: 0 }, { title: 'Bridge', startMs: 4754 }, { title: 'Finale', startMs: 9200 },
  ])
  assert.deepEqual(await read('manifest'), before)
  assert.deepEqual(await lookup(), match)
  assert.equal(calls.length, 1)
  const [{ address, init }] = calls
  assert.equal(address, 'https://api.audnex.us/books/B012345678/chapters?region=us')
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  assert.deepEqual(Object.keys(init.headers).sort(), ['accept', 'user-agent'])
  const after = await edit(match.variants[1].chapters)
  assert.equal(after.revision, before.revision)
  assert.deepEqual(after.chapters, match.variants[1].chapters)
  await lookup({}, 409)
  assert.deepEqual((await edit(null, after.chapterRevision)).chapters, before.chapters)
  assert.deepEqual(await read('playback-state'), saved)
  assert.deepEqual(await read('bookmarks'), marks)
})

test('chapter lookup respects editor grants, current library policy and account access even for cached answers', async t => {
  const { api, login, token, calls, allow, lookup, detail } = await setup(t)
  const other = await api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Other' } })
  await allow(true)
  for (const [username, canEditMetadata, library] of [['reader', false, 1], ['outside', true, other.id], ['editor', true, 1]]) {
    await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: { username, password,
      email: username + '@example.invalid', permissions: { canEditMetadata }, libraryIds: [library] } })
  }
  const reader = await login('reader')
  assert.equal((await detail(reader)).chapterLookup, undefined)
  await lookup({}, 403, reader)
  await lookup({}, 404, await login('outside'))
  const editor = await login('editor')
  for (const invalid of [{ asin: 'bad' }, { region: 'us&update=1' }, { url: 'https://example.org' }, { asin: [] }])
    await lookup(invalid, 400, editor)
  assert.equal(calls.length, 0)
  await lookup({}, 200, editor)
  await allow(false)
  await lookup({}, 403, editor)
  assert.equal(calls.length, 1)
})

test('lookup rechecks the library and the chapter revision after the provider responds', async t => {
  for (const status of [403, 409, 401]) {
    const f = await setup(t, async () => {
      if (status === 403) await f.allow(false)
      if (status === 409) await f.edit([{ title: 'Changed', startMs: 0 }])
      if (status === 401) {
        const db = new DatabaseSync(join(f.data, 'native.sqlite'))
        try { db.exec('DELETE FROM sessions') } finally { db.close() }
      }
      return Response.json(provider)
    })
    await f.allow(true)
    await f.lookup({}, status)
    assert.equal(f.calls.length, 1)
  }
})

test('unreliable or mismatched chapter data never enables replacing recording times', async t => {
  const data = { ...provider, isAccurate: false, brandIntroDurationMs: 1000, brandOutroDurationMs: 4000 }
  const f = await setup(t, () => Response.json(data))
  await f.allow(true)
  const { variants } = await f.lookup()
  assert.deepEqual(variants[1].chapters.map(c => c.startMs), [0, 2000, 6754, 11200])
  assert.equal(variants[1].canUseTimings, false)
  assert.equal(variants[0].canUseTimings, false)
})

test('failed providers, mismatched editions and malformed timelines never change saved chapters', async t => {
  for (const [status, respond] of [
    [422, () => new Response(null, { status: 404 })],
    [422, () => Response.json({ ...provider, chapters: [] })],
    [429, () => new Response(null, { status: 429, headers: { 'Retry-After': '90' } })],
    [502, () => new Response(' '.repeat(1024 * 1024 + 1))],
    [502, () => { throw new Error('provider offline') }],
    [502, () => Response.json({ ...provider, asin: 'B099999999' })],
    [502, () => Response.json({ ...provider, region: 'uk' })],
    [502, () => Response.json({ ...provider, chapters: [provider.chapters[0], provider.chapters[0]] })],
    [502, () => Response.json({ ...provider, brandOutroDurationMs: 14000 })],
  ]) {
    const f = await setup(t, respond)
    await f.allow(true)
    await f.lookup({}, status)
    if (status === 429) await f.lookup({}, 429)
    assert.equal(f.calls.length, 1)
    assert.deepEqual(await f.read('manifest'), f.before)
  }
})

test('the region follows library configuration and repeated clicks cannot start two provider requests', async t => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const f = await setup(t, () => {
    started.resolve()
    return finish.promise
  })
  await f.allow(true)
  const admin = 'enve/admin/metadata'
  const { token } = f
  await f.api(admin + '/providers', { method: 'PATCH', token, body: {
    id: 'Audible', enabled: false, domain: 'co.uk', revision: (await f.api(admin, { token })).revision,
  } })
  assert.equal((await f.detail()).chapterLookup.region, 'uk')
  const pending = f.lookup({ region: 'uk' })
  await Promise.race([started.promise, pending])
  try {
    await f.lookup({ region: 'uk' }, 429)
  } finally {
    finish.resolve(Response.json({ ...provider, region: 'uk' }))
  }
  assert.equal((await pending).region, 'uk')
  assert.equal(f.calls[0].address, 'https://api.audnex.us/books/B012345678/chapters?region=uk')
  assert.equal(f.calls.length, 1)
})
