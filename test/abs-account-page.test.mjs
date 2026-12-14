import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { audio, options, setup } from './abs-fixture.mjs'
import { managedEdition, password } from './standalone-fixture.mjs'

const progressPdf = Buffer.from('%PDF-1.5\n%%EOF')

function seedReads(f, write) {
  const db = new DatabaseSync(join(f.data, 'native.sqlite'), { timeout: 5000 })
  try {
    const insert = db.prepare(`INSERT INTO local_books(library,name,extension,type,bytes,hash,metadata,info,added)
      SELECT coalesce(:library,library),:name,extension,type,bytes,:hash,metadata,info,added FROM local_books WHERE id=:source`)
    const mark = db.prepare(`INSERT INTO reader_state(user,book,status,statusUpdatedAt) VALUES(?,?,'read',?)
      ON CONFLICT(user,book) DO UPDATE SET status='read',statusUpdatedAt=excluded.statusUpdatedAt`)
    const clone = (source, n, library = null) =>
      Number(insert.run({ source, name: 'Clone ' + n + '.pdf', hash: 'clone-' + n, library }).lastInsertRowid)
    const read = (user, book, at) => mark.run(user, book, new Date(at).toISOString())
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = write({ clone, read })
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}

function readShelf(f, owner, source) {
  const base = Date.parse('2024-03-01T00:00:00.000Z')
  return seedReads(f, ({ clone, read }) => {
    const ids = [Number(source)]
    for (let n = 1; n < 205; n++) ids.push(clone(source, n))
    return ids.map((id, i) => {
      const at = base + (i % 4) * 1000
      read(owner, id, at)
      return { id, at }
    })
  })
}

const newestFirst = seeds => seeds.toSorted((a, b) => b.at - a.at || a.id - b.id).map(seed => String(seed.id))

test('progress lists every ebook position past 200 newest first with numeric id ties and bounded pages', async t => {
  const { f, call, token, access } = await setup(t)
  const owner = (await f.api('auth/me', { token })).id
  const source = await managedEdition(f.url(), token, 'Tideline.pdf', progressPdf)
  const seeds = readShelf(f, owner, source)
  const ids = seeds.map(seed => seed.id)
  assert.equal(new Set(ids).size, 205)
  assert.ok(String(Math.min(...ids)).length < String(Math.max(...ids)).length)
  const at = new Map(seeds.map(seed => [String(seed.id), seed.at]))
  const expected = newestFirst(seeds)

  const listed = (await call('/api/me/progress', { access })).mediaProgress
  assert.equal(listed.length, 205)
  assert.deepEqual(listed.map(entry => entry.id), expected)
  for (const entry of listed) {
    assert.equal(entry.libraryItemId, entry.id)
    assert.equal(entry.isFinished, true)
    assert.equal(entry.lastUpdate, at.get(entry.id))
    assert.equal(entry.finishedAt, at.get(entry.id))
    assert.equal(entry.ebookProgress, 0)
    assert.equal(entry.ebookLocation, null)
    assert.equal(entry.currentTime, 0)
  }
  assert.deepEqual((await call('/api/me', { access })).mediaProgress, listed)

  const paged = (query, status = 200) => call('/api/me/progress?' + query, { access, status })
  const third = await paged('limit=100&page=2')
  assert.equal(third.total, 205)
  assert.equal(third.page, 2)
  assert.equal(third.limit, 100)
  assert.deepEqual(third.mediaProgress.map(entry => entry.id), expected.slice(200))
  for (const limit of [100, 7, 200]) {
    const walked = []
    for (let page = 0; page * limit <= 205; page++) {
      const body = await paged('limit=' + limit + '&page=' + page)
      assert.equal(body.total, 205)
      assert.equal(body.limit, limit)
      assert.equal(body.page, page)
      assert.equal(body.mediaProgress.length, Math.max(0, Math.min(limit, 205 - page * limit)))
      walked.push(...body.mediaProgress)
    }
    assert.deepEqual(walked, listed)
  }
  assert.deepEqual((await paged('limit=100&page=3')).mediaProgress, [])
  assert.deepEqual((await paged('limit=200&page=1')).mediaProgress.map(entry => entry.id), expected.slice(200))
  await paged('limit=201&page=0', 400)
  await paged('limit=201&page=2', 400)
  await call('/api/me/progress?limit=100&page=0', { status: 401 })
})

test('progress lists stay private to each account and library grant with same-timestamp ties by id', async t => {
  const { f, call, login, token, access } = await setup(t)
  const next = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const owner = (await f.api('auth/me', { token })).id
  const reader = (await f.api('auth/me', { token: await f.login('reader') })).id
  const source = await managedEdition(f.url(), token, 'Tideline.pdf', progressPdf)
  const seeds = readShelf(f, owner, source)
  const expected = newestFirst(seeds)
  const byId = seeds.toSorted((a, b) => a.id - b.id)
  const picks = [byId.at(-1).id, byId[100].id, byId[0].id]
  const later = Date.parse('2024-06-01T00:00:00.000Z')
  const hidden = seedReads(f, ({ clone, read }) => {
    const id = clone(source, 'hidden', next.id)
    read(reader, id, later + 1000)
    for (const pick of picks) read(reader, pick, later)
    return id
  })

  const mine = (await call('/api/me/progress', { access })).mediaProgress
  assert.equal(mine.length, 205)
  assert.deepEqual(mine.map(entry => entry.id), expected)
  assert.ok(!mine.some(entry => entry.id === String(hidden)))
  for (const pick of picks) {
    const seed = seeds.find(entry => entry.id === pick)
    assert.equal((await call('/api/me/progress/' + pick, { access })).lastUpdate, seed.at)
  }
  assert.equal((await call('/api/me/progress?limit=100&page=0', { access })).total, 205)

  const theirs = (await login('reader')).accessToken
  const get = (path, status = 200) => call(path, { access: theirs, status })
  const listed = (await get('/api/me/progress')).mediaProgress
  assert.deepEqual(listed.map(entry => entry.id), picks.toSorted((a, b) => a - b).map(String))
  for (const entry of listed) {
    assert.equal(entry.lastUpdate, later)
    assert.equal(entry.finishedAt, later)
    assert.equal(entry.isFinished, true)
  }
  assert.deepEqual((await get('/api/me')).mediaProgress, listed)
  const pages = []
  for (let page = 0; page <= 2; page++) {
    const body = await get('/api/me/progress?limit=2&page=' + page)
    assert.equal(body.total, 3)
    assert.equal(body.limit, 2)
    assert.equal(body.page, page)
    assert.equal(body.mediaProgress.length, [2, 1, 0][page])
    pages.push(...body.mediaProgress)
  }
  assert.deepEqual(pages, listed)
  await get('/api/me/progress/' + hidden, 404)
  const unread = seeds.find(seed => !picks.includes(seed.id)).id
  await get('/api/me/progress/' + unread, 404)
  await get('/api/me/progress?limit=201&page=0', 400)
})

test('audio bookmark listings stay complete, page newest marks first and stay private beyond 2000 marks', audio, async t => {
  const { f, id, call, login, access, token } = await setup(t, 1)
  const tide = join(f.media, 'Tide')
  await mkdir(tide)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=6:frequency=900',
    '-metadata', 'album=Tide', join(tide, '1.mp3')])
  await f.rescan(token)
  const books = (await f.query(token)).items.map(item => String(item.id))
  assert.equal(books.length, 2)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = (await login('reader')).accessToken
  for (const book of books) await call('/api/me/item/' + book + '/bookmark', { access, body: { time: 1, title: 'Seed' } })
  await call('/api/me/item/' + id + '/bookmark', { access: reader, body: { time: 2, title: 'Reader' } })
  await f.stop()
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  let expected
  try {
    const seeds = db.prepare("SELECT * FROM marks WHERE kind='audio' ORDER BY id LIMIT 2").all()
    assert.equal(seeds[0].user, seeds[1].user)
    assert.notEqual(seeds[0].book, seeds[1].book)
    const insert = db.prepare('INSERT INTO marks(user,book,kind,edition,identity,data) VALUES(?,?,?,?,?,?)')
    db.exec('BEGIN')
    for (let i = 0; i < 2200; i++) {
      const seed = seeds[i % 2]
      const data = { ...JSON.parse(seed.data), positionMs: 2001 + i, title: 'Mark ' + i }
      insert.run(seed.user, seed.book, seed.kind, seed.edition, 'seed-' + i, JSON.stringify(data))
    }
    db.exec('COMMIT')
    expected = db.prepare("SELECT book, data FROM marks WHERE kind='audio' AND user=? ORDER BY id DESC").all(seeds[0].user)
      .map(row => [String(row.book), JSON.parse(row.data).positionMs / 1000])
  } finally {
    db.close()
  }
  assert.equal(expected.length, 2202)
  await f.start({ ...options, folders: f.folders })
  const shape = list => list.map(mark => [mark.libraryItemId, mark.time])
  const get = (query = '', as = access, status = 200) => call('/api/me/bookmarks' + query, { access: as, status })
  assert.deepEqual(shape((await get()).bookmarks), expected)
  assert.deepEqual(shape((await call('/api/me', { access })).bookmarks), expected)
  const page = await get('?limit=200&page=10')
  assert.deepEqual([page.total, page.page, page.limit], [2202, 10, 200])
  assert.deepEqual(shape(page.bookmarks), expected.slice(2000, 2200))
  assert.deepEqual(shape((await get('?limit=200&page=0')).bookmarks), expected.slice(0, 200))
  assert.deepEqual(shape((await get('?limit=200&page=11')).bookmarks), expected.slice(2200))
  assert.deepEqual((await get('?limit=200&page=12')).bookmarks, [])
  assert.deepEqual(shape((await get('', reader)).bookmarks), [[String(id), 2]])
  assert.deepEqual(shape((await call('/api/me', { access: reader })).bookmarks), [[String(id), 2]])
  const own = await get('?limit=200&page=0', reader)
  assert.equal(own.total, 1)
  assert.deepEqual(shape(own.bookmarks), [[String(id), 2]])
  for (const query of ['?limit=0&page=0', '?limit=201&page=0', '?limit=x&page=0', '?limit=-1&page=0', '?limit=200&page=-1']) {
    await get(query, access, 400)
  }
  await call('/api/me/bookmarks', { status: 401 })
  await call('/api/me/bookmarks?limit=200&page=0', { status: 401 })
})

test('mixed resume pages keep the global order and hide stale editions, finishes and resets', audio, async t => {
  const { f, call, token, access, id } = await setup(t, 2)
  const pdf = await managedEdition(f.url(), token, 'Low.pdf', progressPdf)
  const other = await managedEdition(f.url(), token, 'High.pdf', Buffer.from('%PDF-1.5\nHigh\n%%EOF'))
  const update = (book, body) => call('/api/me/progress/' + book, { access, method: 'PATCH', body })
  const time = Date.now() - 10000
  await update(pdf, { ebookProgress: 0.1, lastUpdate: time })
  await update(id, { currentTime: 1.25, lastUpdate: time })
  await update(other, { ebookProgress: 0.6, lastUpdate: time + 1000 })
  await update(id, { hideFromContinueListening: true })
  const get = (kind, page) => call('/api/me/' + kind + '?limit=1&page=' + page, { access })
  for (const [index, book] of [other, id, pdf].entries()) {
    const item = await get('items-in-progress', index)
    const saved = await get('progress', index)
    assert.equal(item.total, 3)
    assert.equal(saved.total, 3)
    assert.equal(item.libraryItems[0].id, String(book))
    assert.deepEqual(item.libraryItems[0].userMediaProgress, saved.mediaProgress[0])
    assert.equal(saved.mediaProgress[0].hideFromContinueListening, book === id)
  }
  await update(other, { isFinished: true })
  await call('/api/me/progress/' + id, { access, method: 'DELETE' })
  const active = await get('items-in-progress', 0)
  assert.equal(active.total, 1)
  assert.equal(active.libraryItems[0].id, String(pdf))
  assert.equal((await get('progress', 0)).total, 3)
  await call('/api/me/item/' + id + '/bookmark', { access, body: { time: 2, title: 'Before replacement' } })
  assert.equal((await get('bookmarks', 0)).total, 1)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.prepare('UPDATE local_books SET bytes=bytes+2048 WHERE id IN (?,?)').run(id, pdf)
  } finally {
    db.close()
  }
  assert.equal((await get('progress', 0)).total, 1)
  assert.equal((await get('bookmarks', 0)).total, 0)
  assert.equal((await get('items-in-progress', 0)).total, 0)
})
