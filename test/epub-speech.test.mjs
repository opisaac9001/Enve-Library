import assert from 'node:assert/strict'
import test from 'node:test'
import { passagePage, speechIndex } from '../lib/speech-passages.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const chapter = body => speechIndex(Buffer.from('<!DOCTYPE html><html><body>' + body + '</body></html>'), 'en')
const order = [{ href: 'a.xhtml', type: 'application/xhtml+xml' }]

test('passages respect inline markup, hidden content, repeated sentences and section offsets', () => {
  const index = chapter('<h2>Morning</h2><p>Go <i>west</i>. Go west.</p><script>silent</script>' +
    '<p hidden="">Secret</p><p aria-hidden="true">Hidden</p><p style="display: none">Hide</p><p>North &amp; south.</p>')
  const page = passagePage(index, order, 0, { anchor: { text: { before: 'west. ', highlight: 'Go west.' } } })
  assert.equal(page.target, 2)
  assert.deepEqual(page.items.map(row => row.locator.text.highlight), ['Morning', 'Go west.', 'Go west.', 'North & south.'])
  assert.equal(page.items[2].locator.href, 'a.xhtml')
  assert.equal(passagePage(index, order, 0, { anchor: page.items[2].locator }).target, 2)
  assert.equal(passagePage(index, order, 0, { from: -1 }).target, 3)
  assert.equal(passagePage(chapter('<br/>'), order, 0, {}).count, 0)
  assert.throws(() => passagePage(index, order, 0, { anchor: { href: 'other.xhtml' } }))
  assert.throws(() => chapter('<p>Malformed'))
})

test('speech paginates long chapters and never cuts a surrogate pair in the spoken text', () => {
  const text = 'x'.repeat(319) + '🌊'.repeat(650)
  const index = chapter('<p>' + text + '</p>' + '<p>Look.</p>'.repeat(100))
  const start = passagePage(index, order, 0, {})
  assert.equal(start.items.length, 32)
  const split = start.items.map(row => row.locator.text.highlight).filter(value => value !== 'Look.')
  assert.ok(split.every(value => value.length <= 320 && value.isWellFormed()))
  assert.equal(split.join(''), text)
  const next = passagePage(index, order, 0, { from: 34 })
  assert.equal(next.target, 34)
  assert.equal(next.items[0].sentence, 32)
  const { locator } = next.items[15]
  assert.equal(passagePage(index, order, 0, { anchor: locator }).target, 47)
  for (const item of start.items) assert.ok(Object.values(item.locator.text).every(text => text.isWellFormed()))
})

test('speech follows file grants, verifies the source, and resumes independently across restarts', async t => {
  const { start, stop, api, login, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const bookId = await managedEdition(url(), token, 'Almanac.epub', epub)
  const book = 'books/' + bookId
  const fileId = (await api(book, { token })).files[0].id
  const path = book + '/files/' + fileId + '/speech'
  await api(path, { status: 401 })
  const { version, voices, revision } = await api(path, { token })
  assert.equal(revision, 0)
  const features = (await api('enve')).features
  assert.ok(features.includes('epub-speech-v1'))
  const { routes } = await api('enve/endpoints', { token })
  const template = 'books/{bookId}/files/{fileId}/speech'
  assert.ok(routes.GET.includes(template) && routes.PUT.includes(template))
  assert.ok(routes.POST.includes(template + '/audio') && routes.POST.includes(template + '/passages'))
  assert.equal(features.includes('speech-audio-v1'), voices.length > 0)
  const passages = body => ({ token, method: 'POST', body: { section: 0, version, ...body } })
  const page = await api(path + '/passages', passages())
  assert.equal(page.items[0].locator.text.highlight, 'The harbor opens at dawn.')
  await api(path + '/passages', { ...passages({ section: 1 }), status: 400 })
  await api(path + '/passages', { ...passages({ version: 'old' }), status: 412 })
  const position = { section: 0, sentence: 0, stamp: page.stamp }
  const body = { version, revision, speed: 1.25, voice: 'device:local', position }
  const put = { token, method: 'PUT', body }
  for (const invalid of [{ speed: 3 }, { voice: 'server:unknown' }, { position: { ...position, sentence: 1 } }])
    await api(path, { ...put, body: { ...body, ...invalid }, status: 400 })
  await api(path, { ...put, body: { ...body, position: { ...position, stamp: 'stale' } }, status: 412 })
  const saved = await api(path, put)
  assert.deepEqual(saved, { ...body, revision: 1 })
  await api(path, { ...put, status: 409 })
  assert.deepEqual((await api('reading-progress?fileId=' + fileId, { token })).items, [{ fileId, percentage: 0, text: {}, narration: {} }])
  const audio = { version, position, voice: 'server:en-us' }
  const render = { token, method: 'POST', body: audio }
  await api(path + '/audio', { ...render, body: { version, text: 'Arbitrary input' }, status: 400 })
  if (voices.length) {
    assert.ok(voices.some(voice => voice.id === audio.voice))
    await api(path + '/audio', { ...render, body: { ...audio, voice: 'server:unknown' }, status: 400 })
    const response = await fetch(url() + path + '/audio', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(audio),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'audio/wav')
    const wav = Buffer.from(await response.arrayBuffer())
    assert.equal(wav.readUInt32LE(4), wav.length - 8)
    assert.equal(wav.readUInt32LE(40), wav.length - 44)
    assert.ok(wav.length > 10000)
  } else await api(path + '/audio', { ...render, status: 503 })

  const other = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Other' }, status: 201 })
  const account = await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1] } })
  const reader = await login('reader')
  await api(book, { token: reader })
  assert.equal((await api(path, { token: reader })).position, null)
  await api('enve/admin/accounts/' + account.id, { token, method: 'PATCH',
    body: { revision: account.revision, libraryIds: [other.id] } })
  for (const [suffix, options] of [['', {}], ['', put], ['/passages', passages()], ['/audio', render]])
    await api(path + suffix, { ...options, token: reader, status: 404 })
  await stop()
  await start()
  const admin = await login('admin')
  assert.deepEqual((await api(path, { token: admin })).position, position)
  const competing = await Promise.all([1, 1.5].map(speed => fetch(url() + path, {
    method: 'PUT', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, revision: 1, voice: saved.voice, speed }),
  })))
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409])
  const latest = await api(path, { token: admin })
  assert.equal(latest.revision, 2)
  assert.deepEqual(latest.position, position)
  const reset = await api(path, { ...put, token: admin, body: { ...saved, revision: 2, position: null } })
  assert.equal(reset.position, null)
})
