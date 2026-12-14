import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const hex = /^[0-9a-f]{64}$/
const audio = { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }
const encode = id => encodeURIComponent(Buffer.from(id).toString('base64'))
const ids = list => list.map(item => item.id)
const sorted = list => [...list].sort()

async function setup(t) {
  const f = await fixture(t)
  await f.start({ username: 'owner', password, absClients: true })
  const token = await f.login('owner')
  const other = (await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })).id
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  async function call(path, { access, body, method = body ? 'POST' : 'GET', status = 200 } = {}) {
    const res = await fetch(new URL(path, f.url()), {
      method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json',
        ...(access && { Authorization: 'Bearer ' + access }) },
    })
    assert.equal(res.status, status, path + ' returned ' + res.status + ' instead of ' + status)
    return res.json()
  }
  const login = async username => (await call('/login', { body: { username, password } })).user.accessToken
  const owner = await login('owner')
  const reader = await login('reader')
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  async function add(title, metadata, library = 1, bytes) {
    const id = await managedEdition(f.url(), token, title + (bytes ? '.mp3' : '.pdf'),
      bytes ?? Buffer.from('%PDF-1.5\n' + title + '\n%%EOF'), library)
    await patch(id, { title, ...metadata })
    return String(id)
  }
  const get = (path, access = owner, status = 200) => call('/api' + path, { access, status })
  return { f, token, other, call, owner, reader, add, patch, get }
}

async function filtered(get, library, facet, id, access) {
  const page = await get('/libraries/' + library + '/items?limit=50&filter=' + facet + '.' + encode(id), access)
  assert.equal(page.results.length, page.total)
  return sorted(ids(page.results))
}

test('Audiobookshelf authors keep same-name credits apart with stable ids across lists, filters, items and detail', async t => {
  const { f, token, other, owner, reader, add, get } = await setup(t)
  const harbor = n => ({ seriesName: 'Harbor', seriesNumber: n })
  const tides = await add('Tides', { authors: ['Avery Lane'], ...harbor(10) })
  const storms = await add('Storms', { authors: ['Avery Lane', 'Zoe Lake'], ...harbor(2) })
  const rivers = await add('Rivers', { authors: ['Avery Lane'], ...harbor(1.5) })
  const notes = await add('Notes', { authors: ['Avery Lane'] })
  const verses = await add('Verses', { authors: ['Avery Lane'] })
  const hidden = await add('Hidden', { authors: ['Avery Lane', 'Private Author'], ...harbor(3) }, other)

  assert.ok((await f.api('enve')).features.includes('audiobookshelf-directory-v1'))
  const [person] = (await f.api('enve/contributors?q=Avery&role=author&libraryId=1', { token })).items
  const profile = await f.api('enve/contributors/' + person.id + '?role=author&libraryId=1', { token })
  await f.api('enve/contributors/' + person.id + '/assign', { token, method: 'POST', body: {
    page: profile.page, size: profile.size, revision: profile.revision, role: 'author', libraryId: 1,
    credits: [{ bookId: +verses, role: 'author' }], label: 'Poet',
  } })

  const body = await get('/libraries/1/authors')
  assert.deepEqual(Object.keys(body), ['authors'])
  const { authors } = body
  for (const author of authors) {
    assert.match(author.id, hex)
    assert.equal(author.libraryId, '1')
  }
  assert.equal(new Set(ids(authors)).size, authors.length)
  assert.ok(!authors.some(author => author.name === 'Private Author'))
  const same = authors.filter(author => author.name.startsWith('Avery Lane'))
  assert.equal(same.length, 2)
  const avery = same.find(author => author.name === 'Avery Lane')
  const poet = same.find(author => author !== avery)
  const poetry = await search(get, 1, 'Poet', reader)
  assert.deepEqual(ids(poetry.authors), [poet.id])
  assert.deepEqual(books(poetry), [verses])
  const zoe = authors.find(author => author.name === 'Zoe Lake')
  assert.deepEqual([avery.numBooks, poet.numBooks, zoe.numBooks], [4, 1, 1])
  assert.equal(authors.length, 3)
  assert.deepEqual(await get('/libraries/1/authors', reader), body)

  const filterdata = await get('/libraries/1/filterdata')
  assert.deepEqual(sorted(ids(filterdata.authors)), sorted(ids(authors)))
  for (const entry of filterdata.authors) assert.equal(entry.name, authors.find(author => author.id === entry.id).name)
  const series = filterdata.series.find(entry => entry.name === 'Harbor')
  assert.match(series.id, hex)

  const credits = async item => ids((await get('/items/' + item)).media.metadata.authors)
  assert.deepEqual(await credits(storms), [avery.id, zoe.id])
  assert.deepEqual(await credits(verses), [poet.id])
  const [expanded] = (await get('/items/' + rivers)).media.metadata.series
  assert.deepEqual(expanded, { id: series.id, name: 'Harbor', sequence: '1.5' })

  assert.deepEqual(await filtered(get, 1, 'authors', avery.id), sorted([tides, storms, rivers, notes]))
  assert.deepEqual(await filtered(get, 1, 'authors', poet.id), [verses])
  assert.deepEqual(await filtered(get, 1, 'authors', zoe.id, reader), [storms])
  assert.deepEqual(await filtered(get, 1, 'authors', '0'.repeat(64)), [])

  const plain = await get('/authors/' + avery.id, reader)
  assert.equal(plain.id, avery.id)
  assert.equal(plain.name, 'Avery Lane')
  assert.equal(plain.libraryItems, undefined)
  const detail = await get('/authors/' + avery.id + '?include=items,series', reader)
  assert.deepEqual(sorted(ids(detail.libraryItems)), sorted([tides, storms, rivers, notes]))
  assert.ok(!ids(detail.libraryItems).includes(hidden))
  assert.equal(detail.series.length, 1)
  const [group] = detail.series
  assert.equal(group.id, series.id)
  assert.equal(group.name, 'Harbor')
  assert.deepEqual(ids(group.items), [rivers, storms, tides])
  assert.deepEqual(group.items.map(item => item.media.metadata.series.sequence), ['1.5', '2', '10'])
  for (const item of group.items) assert.equal(item.media.metadata.series.id, series.id)
  assert.deepEqual(ids((await get('/authors/' + poet.id + '?include=items', reader)).libraryItems), [verses])

  const secret = (await get('/libraries/' + other + '/authors')).authors.find(author => author.name === 'Private Author')
  assert.match(secret.id, hex)
  await get('/authors/' + secret.id, reader, 404)
  await get('/authors/' + secret.id + '?include=items,series', reader, 404)
  assert.deepEqual(await filtered(get, 1, 'authors', secret.id, reader), [])
  await get('/libraries/' + other + '/authors', reader, 404)
  await get('/libraries/999/authors', owner, 404)
  await get('/authors/not-an-author', owner, 404)
  await get('/libraries/1/authors', null, 401)
  await get('/authors/' + avery.id, null, 401)

  await f.stop()
  await f.start({})
  assert.ok(!(await f.api('enve')).features.includes('audiobookshelf-directory-v1'))
  await get('/libraries/1/authors', owner, 404)
  await get('/authors/' + avery.id, owner, 404)
})

test('Audiobookshelf series page by library, label separated groups and order volumes by natural sequence', async t => {
  const { f, token, other, owner, reader, add, get } = await setup(t)
  const harbor = n => ({ authors: ['Avery Lane'], seriesName: 'Harbor', seriesNumber: n })
  const tides = await add('Tides', harbor(10))
  const storms = await add('Storms', harbor(2))
  const rivers = await add('Rivers', harbor(1.5))
  const shoals = await add('Shoals', harbor(1))
  const atlas = await add('Atlas', { seriesName: 'Beacon', seriesNumber: 1 })
  const compass = await add('Compass', { seriesName: 'Coves', seriesNumber: 1 })
  const wrecks = await add('Wrecks', harbor(3), other)
  await add('Secret', { seriesName: 'Vault', seriesNumber: 1 }, other)

  const volumes = await f.api('books/series/volumes?series=Harbor', { token })
  await f.api('books/series/assign?series=Harbor', { token, method: 'POST',
    body: { bookIds: [+shoals], label: 'Inland', revision: volumes.revision } })

  async function walk(access) {
    const results = []
    for (let page = 0; page <= 2; page++) {
      const body = await get('/libraries/1/series?limit=2&page=' + page, access)
      assert.equal(body.total, 4)
      assert.equal(body.limit, 2)
      assert.equal(body.page, page)
      assert.equal(body.results.length, page < 2 ? 2 : 0)
      results.push(...body.results)
    }
    return results
  }
  const all = await walk(owner)
  assert.deepEqual(await walk(reader), all)
  for (const entry of all) assert.match(entry.id, hex)
  assert.equal(new Set(ids(all)).size, 4)
  assert.deepEqual(sorted(all.map(entry => entry.name)), ['Beacon', 'Coves', 'Harbor', 'Harbor (Inland)'])
  const named = name => all.find(entry => entry.name === name)
  const main = named('Harbor')
  const inland = named('Harbor (Inland)')
  assert.deepEqual(ids(main.books), [rivers, storms, tides])
  assert.deepEqual(ids(inland.books), [shoals])
  const namedSeries = await search(get, 1, 'Inland', reader)
  assert.deepEqual(namedSeries.series.map(row => row.series.id), [inland.id])
  assert.deepEqual(books(namedSeries), [shoals])
  assert.deepEqual(ids(named('Beacon').books), [atlas])
  assert.deepEqual(ids(named('Coves').books), [compass])
  await get('/libraries/1/series?limit=201&page=0', owner, 400)

  const filterdata = await get('/libraries/1/filterdata', reader)
  assert.deepEqual(sorted(filterdata.series.map(entry => entry.id + ':' + entry.name)),
    sorted(all.map(entry => entry.id + ':' + entry.name)))
  const expanded = async item => (await get('/items/' + item, reader)).media.metadata.series
  assert.deepEqual(await expanded(storms), [{ id: main.id, name: 'Harbor', sequence: '2' }])
  assert.deepEqual(await expanded(shoals), [{ id: inland.id, name: 'Harbor (Inland)', sequence: '1' }])
  assert.deepEqual(await filtered(get, 1, 'series', main.id, reader), sorted([tides, storms, rivers]))
  assert.deepEqual(await filtered(get, 1, 'series', inland.id, reader), [shoals])

  for (const path of ['/series/' + main.id, '/libraries/1/series/' + main.id]) {
    const plain = await get(path, reader)
    assert.equal(plain.id, main.id)
    assert.equal(plain.name, 'Harbor')
    assert.equal(plain.progress, undefined)
    const { progress } = await get(path + '?include=progress', reader)
    assert.deepEqual(sorted(progress.libraryItemIds), sorted([tides, storms, rivers]))
    assert.ok(!progress.libraryItemIds.includes(wrecks))
    assert.deepEqual(progress.libraryItemIdsFinished, [])
    assert.equal(progress.isFinished, false)
  }
  const label = await get('/series/' + inland.id + '?include=progress', reader)
  assert.equal(label.name, 'Harbor (Inland)')
  assert.deepEqual(label.progress.libraryItemIds, [shoals])

  const hidden = (await get('/libraries/' + other + '/series?limit=10&page=0')).results
  assert.deepEqual(ids(hidden.find(entry => entry.name === 'Harbor').books), [wrecks])
  const vault = hidden.find(entry => entry.name === 'Vault')
  for (const path of ['/series/' + vault.id, '/libraries/1/series/' + vault.id, '/series/' + vault.id + '?include=progress'])
    await get(path, reader, 404)
  await get('/libraries/1/series/' + vault.id, owner, 404)
  assert.deepEqual(await filtered(get, 1, 'series', vault.id, reader), [])
  await get('/libraries/' + other + '/series?limit=10&page=0', reader, 404)
  await get('/libraries/' + other + '/series/' + main.id, reader, 404)
  await get('/series/not-a-series', owner, 404)
  await get('/libraries/1/series?limit=2&page=0', null, 401)
  await get('/series/' + main.id, null, 401)
  await get('/libraries/1/series/' + main.id, null, 401)
})

test('Audiobookshelf narrators list naturally with opaque ids that filter only visible audiobooks', audio, async t => {
  const { other, owner, reader, add, get } = await setup(t)
  const tone = frequency => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=' + frequency + ':duration=1', '-f', 'mp3', 'pipe:1'])
  const gulls = await add('Gulls', { narrators: ['Mara Quill', 'Ben Ode', 'Voice 2'] }, 1, tone(440))
  const terns = await add('Terns', { narrators: ['Voice 10', 'Mara Quill'] }, 1, tone(550))
  await add('Shadow', { narrators: ['Mara Quill', 'Secret Voice'] }, other, tone(660))

  const body = await get('/libraries/1/narrators')
  assert.deepEqual(Object.keys(body), ['narrators'])
  const { narrators } = body
  assert.deepEqual(narrators.map(n => n.name), ['Ben Ode', 'Mara Quill', 'Voice 2', 'Voice 10'])
  assert.deepEqual(narrators.map(n => n.numBooks), [1, 2, 1, 1])
  for (const narrator of narrators) assert.match(narrator.id, hex)
  assert.equal(new Set(ids(narrators)).size, 4)
  assert.deepEqual(await get('/libraries/1/narrators', reader), body)
  const named = name => narrators.find(n => n.name === name)

  assert.deepEqual(sorted((await get('/libraries/1/filterdata', reader)).narrators), sorted(narrators.map(n => n.name)))
  assert.deepEqual(sorted((await get('/items/' + gulls, reader)).media.metadata.narrators), ['Ben Ode', 'Mara Quill', 'Voice 2'])
  assert.deepEqual(await filtered(get, 1, 'narrators', named('Mara Quill').id, reader), sorted([gulls, terns]))
  assert.deepEqual(await filtered(get, 1, 'narrators', named('Voice 10').id, reader), [terns])

  const secret = (await get('/libraries/' + other + '/narrators')).narrators.find(n => n.name === 'Secret Voice')
  assert.match(secret.id, hex)
  assert.deepEqual(await filtered(get, 1, 'narrators', secret.id, reader), [])
  await get('/libraries/' + other + '/narrators', reader, 404)
  await get('/libraries/1/narrators', null, 401)
})

const search = (get, library, q, access) => get('/libraries/' + library + '/search?q=' + encodeURIComponent(q), access)
const books = result => sorted(result.book.map(entry => entry.libraryItem.id))

test('Audiobookshelf search matches directory series and authors plus tags and genres inside one library', async t => {
  const { other, owner, reader, add, get } = await setup(t)
  const lighthouse = await add('Lighthouse', { authors: ['Avery Lane'], seriesName: 'Harbor', seriesNumber: 2,
    tags: ['Coastal'], genres: ['Maritime'] })
  const orchard = await add('Orchard', { authors: ['Zoe Lake'], tags: ['Upland'], genres: ['Pastoral'] })
  const hidden = await add('Hidden', { authors: ['Avery Secret'], seriesName: 'Harbor Vault', seriesNumber: 1,
    tags: ['Coastal Vault'], genres: ['Maritime Vault'] }, other)

  const { authors } = await get('/libraries/1/authors')
  const avery = authors.find(author => author.name === 'Avery Lane')
  const [harbor] = (await get('/libraries/1/series?limit=10&page=0')).results

  for (const access of [owner, reader]) {
    const bySeries = await search(get, 1, 'harbor', access)
    assert.deepEqual(sorted(Object.keys(bySeries)), ['authors', 'book', 'genres', 'narrators', 'series', 'tags'])
    assert.deepEqual(books(bySeries), [lighthouse])
    assert.equal(bySeries.series.length, 1)
    const [{ series, books: members }] = bySeries.series
    assert.equal(series.id, harbor.id)
    assert.equal(series.name, 'Harbor')
    assert.equal(series.libraryId, '1')
    assert.equal(series.books, undefined)
    assert.deepEqual(ids(members), [lighthouse])

    const byAuthor = await search(get, 1, 'AVERY', access)
    assert.deepEqual(ids(byAuthor.authors), [avery.id])
    assert.equal(byAuthor.authors[0].libraryId, '1')
    assert.deepEqual(books(byAuthor), [lighthouse])
    const [{ libraryItem }] = byAuthor.book
    assert.deepEqual(libraryItem.media.metadata.authors, [{ id: avery.id, name: 'Avery Lane' }])
    assert.deepEqual(libraryItem.media.metadata.series, [{ id: harbor.id, name: 'Harbor', sequence: '2' }])

    const byTag = await search(get, 1, 'coastal', access)
    assert.deepEqual(byTag.tags, [{ name: 'Coastal', numItems: 1 }])
    assert.deepEqual(byTag.genres, [])
    assert.deepEqual(books(byTag), [lighthouse])

    const byGenre = await search(get, 1, 'pastoral', access)
    assert.deepEqual(byGenre.genres, [{ name: 'Pastoral', numItems: 1 }])
    assert.deepEqual(byGenre.tags, [])
    assert.deepEqual(books(byGenre), [orchard])

    const vault = await search(get, 1, 'vault', access)
    for (const key of ['book', 'series', 'authors', 'narrators', 'tags', 'genres']) assert.deepEqual(vault[key], [])
    const secret = await search(get, 1, 'secret', access)
    assert.deepEqual([secret.book, secret.authors], [[], []])
  }

  const owned = await search(get, other, 'vault', owner)
  assert.deepEqual(books(owned), [hidden])
  assert.deepEqual(owned.series.map(entry => entry.series.name), ['Harbor Vault'])
  assert.notEqual(owned.series[0].series.id, harbor.id)
  assert.deepEqual(owned.tags, [{ name: 'Coastal Vault', numItems: 1 }])
  assert.deepEqual(owned.genres, [{ name: 'Maritime Vault', numItems: 1 }])
  assert.deepEqual(owned.authors, [])

  await get('/libraries/' + other + '/search?q=vault', reader, 404)
  await get('/libraries/999/search?q=harbor', owner, 404)
  await get('/libraries/1/search', owner, 400)
  await get('/libraries/1/search?q=' + 'x'.repeat(257), owner, 400)
  await get('/libraries/1/search?q=harbor', null, 401)
})

const playable = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

test('Audiobookshelf narrator search and play sessions expose directory ids in expanded metadata', playable, async t => {
  const { other, owner, reader, add, get, call } = await setup(t)
  const tone = frequency => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=' + frequency + ':duration=1', '-f', 'mp3', 'pipe:1'])
  const gulls = await add('Gulls', { authors: ['Avery Lane', 'Zoe Lake'], narrators: ['Mara Quill', 'Ben Ode'],
    seriesName: 'Harbor', seriesNumber: 1.5 }, 1, tone(440))
  const terns = await add('Terns', { authors: ['Avery Lane'], narrators: ['Mara Quill'] }, 1, tone(550))
  const shadow = await add('Shadow', { authors: ['Avery Lane'], narrators: ['Mara Hidden'], seriesName: 'Harbor',
    seriesNumber: 1 }, other, tone(660))

  const { narrators } = await get('/libraries/1/narrators')
  const mara = narrators.find(narrator => narrator.name === 'Mara Quill')
  for (const access of [owner, reader]) {
    const found = await search(get, 1, 'mara', access)
    assert.deepEqual(found.narrators, [{ id: mara.id, name: 'Mara Quill', numBooks: 2 }])
    assert.deepEqual(books(found), sorted([gulls, terns]))
  }

  const { authors } = await get('/libraries/1/authors')
  const author = name => authors.find(entry => entry.name === name).id
  const [harbor] = (await get('/libraries/1/series?limit=10&page=0')).results
  const hiddenHarbor = (await get('/libraries/' + other + '/series?limit=10&page=0')).results[0]
  assert.notEqual(hiddenHarbor.id, harbor.id)

  const play = (item, access, status) => call('/api/items/' + item + '/play', { access, body: {}, status })
  for (const access of [owner, reader]) {
    const session = await play(gulls, access)
    const { mediaMetadata, libraryItem } = session
    assert.equal(session.libraryItemId, gulls)
    assert.equal(session.libraryId, '1')
    assert.deepEqual(mediaMetadata.authors, [
      { id: author('Avery Lane'), name: 'Avery Lane' }, { id: author('Zoe Lake'), name: 'Zoe Lake' }])
    assert.deepEqual(mediaMetadata.series, [{ id: harbor.id, name: 'Harbor', sequence: '1.5' }])
    assert.deepEqual(sorted(mediaMetadata.narrators), ['Ben Ode', 'Mara Quill'])
    for (const name of mediaMetadata.narrators) assert.ok(narrators.some(narrator => narrator.name === name))
    assert.deepEqual(libraryItem.media.metadata, mediaMetadata)
    assert.deepEqual(mediaMetadata, (await get('/items/' + gulls, access)).media.metadata)
    assert.deepEqual(await filtered(get, 1, 'series', mediaMetadata.series[0].id, access), [gulls])
    assert.deepEqual(await filtered(get, 1, 'authors', mediaMetadata.authors[1].id, access), [gulls])

    const solo = (await play(terns, access)).mediaMetadata
    assert.deepEqual(solo.authors, [{ id: author('Avery Lane'), name: 'Avery Lane' }])
    assert.deepEqual(solo.series, [])
    assert.deepEqual(solo.narrators, ['Mara Quill'])
  }

  const owned = (await play(shadow, owner)).mediaMetadata
  assert.deepEqual(owned.series, [{ id: hiddenHarbor.id, name: 'Harbor', sequence: '1' }])
  await play(shadow, reader, 404)
  await play(gulls, null, 401)
})

test('Audiobookshelf series filters keep whole volumes together and use only the current account’s progress', audio, async t => {
  const { f, token, owner, reader, add, call, get } = await setup(t)
  const tone = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=333:duration=6', '-f', 'mp3', 'pipe:1'])
  const first = await add('Fog', { authors: ['Arden'], seriesName: 'Coast', seriesNumber: 1 }, 1, tone)
  const last = await add('Surf', { authors: ['Jo'], seriesName: 'Coast', seriesNumber: 2, tags: ['Tide'] })
  const series = async (name, value, access = owner) => {
    const page = await get('/libraries/1/series?filter=' + name + '.' + encode(value), access)
    assert.equal(page.total, page.results.length)
    return page.results.flatMap(row => ids(row.books))
  }
  const both = [first, last]
  assert.deepEqual(await series('authors', 'Arden'), both)
  assert.deepEqual(await series('tags', 'Tide'), both)
  assert.deepEqual(await series('tags', 'Other'), [])
  assert.deepEqual(await series('progress', 'not-started'), both)
  const update = body => call('/api/me/progress/' + first, { access: owner, method: 'PATCH', body })
  await update({ currentTime: 1.25 })
  assert.deepEqual(await filtered(get, 1, 'progress', 'in-progress', owner), [first])
  assert.deepEqual(await series('progress', 'in-progress'), both)
  assert.deepEqual(await series('progress', 'not-started'), [])
  assert.deepEqual(await series('progress', 'in-progress', reader), [])
  await update({ isFinished: true })
  assert.deepEqual(await series('progress', 'finished'), [])
  assert.deepEqual(await series('progress', 'not-finished'), both)
  assert.deepEqual(await filtered(get, 1, 'progress', 'finished', owner), [first])
  await f.api('books/' + last + '/status', { token, method: 'PATCH', body: { status: 'read' }, status: 204 })
  assert.deepEqual(await series('progress', 'finished'), both)
  assert.deepEqual(await series('progress', 'not-finished'), [])
  assert.deepEqual(await series('progress', 'not-started', reader), both)
  const path = '/series/' + (await get('/libraries/1/series')).results[0].id + '?include=progress'
  assert.deepEqual((await get(path)).progress.libraryItemIdsFinished, both)
  assert.deepEqual((await get(path, reader)).progress.libraryItemIdsFinished, [])
  await get('/libraries/1/series?filter=progress.' + encode('invalid'), owner, 400)
})

test('Audiobookshelf search previews the first ten volumes and retains unrelated results', async t => {
  const { add, get } = await setup(t)
  const volumes = []
  for (let i = 11; i > 0; i--) volumes.unshift(await add('Volume ' + i, { seriesName: 'North', seriesNumber: i }))
  const other = await add('North Wind', { authors: ['Hana North'] })
  const result = await search(get, 1, 'North')
  assert.equal(result.series[0].series.numBooks, volumes.length)
  assert.deepEqual(ids(result.series[0].books), volumes.slice(0, 10))
  assert.ok(books(result).includes(other))
  assert.equal(result.authors[0].name, 'Hana North')
  assert.deepEqual(ids((await get('/libraries/1/series')).results[0].books), volumes)
})
