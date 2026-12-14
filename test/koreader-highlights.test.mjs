import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { marks } from '../lib/marks.mjs'
import { annotations } from '../lib/annotations.mjs'
import { koreader } from '../lib/koreader.mjs'
import { koreaderHighlights } from '../lib/koreader-highlights.mjs'
import { xpointerForQuote, quoteForRange, findPassages } from '../lib/koreader-xpointer.mjs'

const href = 'chapter.xhtml'
const type = 'application/xhtml+xml'
const xml = '<html><body><p>Listen to the <em>waves</em> crash.</p><p>Blue   skies above us.</p></body></html>'
const root = '/body/DocFragment[1]/body/'
const sample = {
  key: '1'.repeat(32), start: root + 'p[1]/text()[1].10', finish: root + 'p[1]/em/text().5',
  text: 'the waves', note: 'Find this again', color: '#FFE122', style: 'underline', chapter: 'Coast',
}

async function lab(t, enable = true) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE device_keys(id INTEGER PRIMARY KEY, user INTEGER, kind TEXT, expires INTEGER);
    INSERT INTO device_keys VALUES (1,7,'koreader',9999999999999),(2,7,'koreader',9999999999999)`)
  const file = { id: 12, kind: 'EPUB', format: 'epub', filename: 'Tides.epub', version: 'a' }
  const book = { id: 9, files: [file], authors: ['A.B.'], title: 'Tides' }
  const catalog = { detail: async () => book, batch: async () => new Map([[9, book]]) }
  const user = {
    user: 7, syncKey: 1,
    get: async path => path === 'users/me'
      ? { id: 7, permissions: { canDownload: true } }
      : { spine: [{ href, mediaType: type }] },
    request: async () => new Response(xml),
  }
  const ko = koreader(db, catalog, {})
  const mark = marks(db)
  const notebook = annotations(db, catalog)
  const exchange = koreaderHighlights(db, ko.resolve, { publish() {} })
  const { document } = await ko.link(user, 9, 12, { method: 'filename' })
  const [link] = await ko.list(user, 9, 12)
  const share = highlights => ko.share(user, 9, 12, link.id, { highlights })
  if (enable) await share(true)
  const send = (body, syncKey = 1) => exchange({ ...user, syncKey }, document, body)
  const browser = (method = 'GET', id, body) => mark(user, book, 'annotations', id, method, new URLSearchParams(), body, 'web')
  return { user, db, file, browser, notebook, send, ko, link, share }
}

test('KOReader range matches across inline text and uses exact end offsets', () => {
  const match = quoteForRange(xml, sample.start, sample.finish, sample.text)
  assert.equal(match.quote.highlight, sample.text)
  assert.deepEqual(xpointerForQuote(xml, 1, match.quote, true), { start: sample.start, finish: sample.finish })
  const start = root + 'p[2]/text().0'
  const finish = root + 'p[2]/text().10'
  const quote = quoteForRange(xml, start, finish, 'Blue skies').quote
  assert.equal(quote.highlight, 'Blue   skies')
  assert.deepEqual(xpointerForQuote(xml, 1, quote, true), { start, finish })
  assert.equal(quoteForRange(xml, finish, start, 'Blue skies'), null)
  assert.equal(quoteForRange(xml, start, finish, 'other text'), null)
})

test('sharing requires opt-in for the current edition and is revoked even during a chapter lookup', async t => {
  const { share, send, file, user, ko, browser } = await lab(t, false)
  await assert.rejects(send({ hello: true }), { status: 403 })
  await share(true)
  assert.equal((await send({ hello: true })).scope.length, 64)
  user.request = async () => {
    await share(false)
    await share(true)
    return new Response(xml)
  }
  await assert.rejects(send({ changes: [sample] }), { status: 409 })
  assert.equal(browser().length, 0)
  file.version = 'b'
  await assert.rejects(send({ after: 0 }), { status: 412 })
  await ko.link(user, 9, 12, { method: 'filename' })
  await assert.rejects(send({ after: 0 }), { status: 403 })
})

test('a lost upload reply, note edits and per-key acknowledgements preserve one Notebook highlight', async t => {
  const { send, browser } = await lab(t)
  const first = await send({ changes: [sample] })
  assert.equal(first.results[0].status, 'saved')
  assert.deepEqual(await send({ changes: [sample] }), first)
  const [mark] = browser()
  assert.equal(browser().length, 1)
  assert.equal(mark.origin, 'koreader')
  assert.equal(mark.locator.text.highlight, 'the waves')
  assert.deepEqual((await send({ after: 0 })).items, [])
  const copy = (await send({ after: 0 }, 2)).items[0]
  assert.equal(copy.finish, sample.finish)
  await send({ ack: [copy] }, 2)
  browser('PATCH', mark.id, { note: 'Edited on web' })
  const conflict = await send({ changes: [{ ...copy, note: 'old offline note' }] }, 2)
  assert.equal(conflict.results[0].status, 'conflict')
  const remote = (await send({ after: 0 }, 2)).items[0]
  assert.equal(remote.note, 'Edited on web')
  await send({ ack: [copy] }, 2)
  assert.deepEqual((await send({ after: 0 }, 2)).items, [remote])
  await send({ ack: [remote] }, 2)
  assert.deepEqual((await send({ after: 0 }, 2)).items, [])
  assert.deepEqual((await send({ after: 0 }, 1)).items, [remote])
  const edit = { ...remote, note: 'From KOReader', color: '#FF1122' }
  assert.equal((await send({ changes: [edit] }, 2)).results[0].status, 'saved')
  assert.equal(browser()[0].note, edit.note)
  assert.equal(browser()[0].color, edit.color)
})

test('tracked deletions repeat until acknowledged, restore sends the passage and purge retains a tombstone', async t => {
  const { send, browser, notebook, user } = await lab(t)
  const first = (await send({ changes: [sample] })).results[0]
  const [mark] = browser()
  await send({ after: 0 }, 2)
  const change = { key: sample.key, deleted: true, revision: first.revision }
  const removed = await send({ changes: [change] })
  assert.equal(removed.results[0].status, 'saved')
  assert.deepEqual(await send({ changes: [change] }), removed)
  assert.deepEqual(browser(), [])
  const gone = (await send({ after: 0 }, 2)).items[0]
  assert.equal(gone.deleted, true)
  assert.deepEqual((await send({ after: 0 }, 2)).items, [gone])
  await send({ ack: [gone] }, 2)
  assert.deepEqual((await send({ after: 0 }, 2)).items, [])
  await notebook.mutate(user, { ids: [mark.id], action: 'restore' })
  const restored = (await send({ after: 0 }, 2)).items[0]
  assert.equal(restored.key, gone.key)
  assert.equal(restored.text, sample.text)
  browser('DELETE', mark.id)
  await notebook.mutate(user, { ids: [mark.id], action: 'purge' }, true)
  assert.equal((await send({ after: 0 }, 2)).items[0].deleted, true)
  assert.equal((await send({ changes: [sample] })).results[0].status, 'conflict')
})

test('unmatched notes stay searchable without a false jump, and stale uploads cannot erase a valid location', async t => {
  const { send, browser, notebook, user } = await lab(t)
  const missing = { ...sample, finish: root + 'p[3]/text().7' }
  const result = await send({ changes: [missing] })
  assert.equal(result.results[0].status, 'approximate')
  const [unplaced] = browser()
  assert.equal(unplaced.locator, undefined)
  const item = await notebook.get(user, unplaced.id)
  assert.equal(item.positionStatus, 'approximate')
  assert.equal(item.note, sample.note)
  assert.equal((await send({ after: 0 }, 2)).skipped, 1)
  const fixed = (await send({ changes: [{ ...sample, revision: result.results[0].revision }] })).results[0]
  assert.equal(fixed.status, 'saved')
  assert.equal((await send({ changes: [{ ...missing, revision: fixed.revision }] })).results[0].status, 'conflict')
  assert.equal(browser()[0].locator.text.highlight, sample.text)
})

test('browser highlights page in stable order and the second device receives its own full set', async t => {
  const { browser, send, user } = await lab(t)
  const lines = Array.from({ length: 24 }, (_, i) => 'Entry ' + i + '.')
  user.request = async () => new Response('<html><body>' + lines.map(line => '<p>' + line + '</p>').join('') + '</body></html>')
  for (const line of lines) browser('POST', null, {
    text: line, bookFileId: 12, color: '#123456', style: 'highlight', locator: { href, type, text: { highlight: line } },
  })
  const received = []
  let after = 0
  do {
    const page = await send({ after })
    assert.ok(page.items.length <= 10)
    received.push(...page.items.map(item => item.text))
    await send({ ack: page.items })
    after = page.next
  } while (after)
  assert.deepEqual(received, lines)
  assert.equal((await send({ after: 0 }, 2)).items.length, 10)
  await assert.rejects(send({ changes: [sample, sample] }), { status: 400 })
  await assert.rejects(send({ changes: [{ ...sample, deleted: true }] }), { status: 400 })
  await assert.rejects(send({ after: -1 }), { status: 400 })
})

test('recovery proves the upload came from this device and still matches the latest edit', async t => {
  const { send, browser, db } = await lab(t)
  const recover = { recover: [sample.key] }
  assert.equal((await send(recover)).results[0].status, 'missing')
  const { results } = await send({ changes: [sample] })
  assert.deepEqual((await send(recover)).results, results)
  assert.equal((await send(recover, 2)).results[0].status, 'conflict')
  browser('PATCH', browser()[0].id, { note: 'Changed on web' })
  assert.equal((await send(recover)).results[0].status, 'conflict')
  db.exec('DELETE FROM device_keys WHERE id=1')
  await assert.rejects(send(recover), { status: 401 })
})

test('revoking a device during mapping prevents the pending write', async t => {
  const { send, db, user, browser } = await lab(t)
  user.request = async () => {
    db.exec('DELETE FROM device_keys WHERE id=1')
    return new Response(xml)
  }
  await assert.rejects(send({ changes: [sample] }), { status: 401 })
  assert.deepEqual(browser(), [])
})

test('a repaired KOReader note keeps its original key and sends the chosen inline passage back', async t => {
  const { send, browser, notebook, user } = await lab(t)
  const missing = { ...sample, finish: root + 'p[3]/text().7' }
  const saved = (await send({ changes: [missing] })).results[0]
  const [before] = browser()
  await notebook.mutate(user, { ids: [before.id], action: 'star' })
  const page = await notebook.passages(user, before.id)
  const [choice] = page.items
  assert.equal(choice.highlight, sample.text)
  assert.equal(choice.before, 'Listen to ')
  const repaired = await notebook.passages(user, before.id, null, { ...choice, expectedUpdatedAt: page.updatedAt })
  assert.equal(repaired.positionStatus, 'exact')
  assert.ok(repaired.starredAt)
  assert.equal(browser().length, 1)
  for (const field of ['id', 'createdAt', 'origin', 'text', 'note', 'color', 'style'])
    assert.equal(repaired[field], before[field])
  const [remote] = (await send({ after: 0 })).items
  assert.equal(remote.key, sample.key)
  assert.equal(remote.finish, sample.finish)
  assert.equal(remote.start, sample.start)
  assert.notEqual(remote.revision, saved.revision)
  const stale = await send({ changes: [{ ...missing, note: 'Offline', revision: saved.revision }] })
  assert.equal(stale.results[0].status, 'conflict')
  assert.equal(browser()[0].note, sample.note)
})

test('review pages keep DOM whitespace and distinguish repeated quotes across chapters', async t => {
  const { send, browser, notebook, user } = await lab(t)
  await send({ changes: [{ ...sample, text: 'Café waves' }] })
  const [{ id }] = browser()
  const spine = Array.from({ length: 8 }, (_, i) => ({ href: i + '.xhtml', mediaType: type }))
  user.get = async () => ({ spine, toc: { children: [{ label: 'Harbor', href: '6.xhtml#here' }] } })
  user.request = async path => {
    if (path.includes('0.xhtml')) return new Response('bad xml')
    if (path.includes('1.xhtml')) return new Response('', { headers: { 'Content-Length': 3 * 1024 * 1024 } })
    if (!path.includes('6.xhtml')) return new Response(xml)
    const lines = Array.from({ length: 13 }, (_, i) => '<p>' + i + '. Cafe\u0301  <i>waves</i>!</p>')
    return new Response('<html><body><p hidden="">Café waves</p>' + lines.join('') + '</body></html>')
  }
  const first = await notebook.passages(user, id)
  assert.equal(first.skipped, 2)
  assert.equal(first.items.length, 0)
  const second = await notebook.passages(user, id, first.nextCursor)
  assert.equal(second.items.length, 10)
  const last = await notebook.passages(user, id, second.nextCursor)
  assert.equal(last.items.length, 3)
  assert.equal(last.nextCursor, null)
  const choice = last.items.at(-1)
  assert.equal(choice.chapterTitle, 'Harbor')
  const result = await notebook.passages(user, id, null, { ...choice, expectedUpdatedAt: last.updatedAt })
  assert.equal(result.locator.href, '6.xhtml')
  assert.equal(result.text, 'Café waves')
  assert.equal(result.locator.text.highlight, 'Cafe\u0301  waves')
  assert.match(result.locator.text.before, /12\. $/)
})

test('review refuses changed chapters, revoked editions and concurrent edits without losing a note', async t => {
  const { send, browser, notebook, user, file } = await lab(t)
  await send({ changes: [{ ...sample, finish: root + 'p[3]/text().7' }] })
  const [{ id }] = browser()
  const page = await notebook.passages(user, id)
  const choice = { ...page.items[0], expectedUpdatedAt: page.updatedAt }
  const attach = () => notebook.passages(user, id, null, choice)
  user.request = async () => new Response(xml.replace('crash', 'roll'))
  await assert.rejects(attach, { status: 409 })
  user.request = async () => new Response('', { status: 403 })
  await assert.rejects(attach, { status: 403 })
  user.request = async () => {
    browser('PATCH', id, { note: 'New note' })
    return new Response(xml)
  }
  await assert.rejects(attach, { status: 409 })
  assert.equal(browser()[0].note, 'New note')
  assert.equal(browser()[0].locator, undefined)
  user.request = async () => {
    file.version = 'replaced'
    return new Response(xml)
  }
  await assert.rejects(() => notebook.passages(user, id), { status: 404 })
})

test('passage review skips indistinguishable occurrences and hidden text without guessing', () => {
  const same = 'a'.repeat(270) + 'waves' + 'b'.repeat(270)
  const body = '<html><body><p hidden="">waves</p><p>' + same + same + '</p><p>🌊 waves crash</p></body></html>'
  const result = findPassages(body, 'waves', 0, 10)
  assert.equal(result.ambiguous, 2)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].quote.after, ' crash')
  assert.ok(result.items[0].quote.before.endsWith('🌊 '))
  assert.equal(findPassages(body, 'absent', 0, 10).items.length, 0)
  assert.equal(findPassages(body, 'waves', 0, 10).next, null)
})
