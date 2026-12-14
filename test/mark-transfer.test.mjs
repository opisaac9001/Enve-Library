import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { markTransfer, readPortableMarks } from '../lib/mark-transfer.mjs'
import { marks } from '../lib/marks.mjs'
import { exportPositionProof, positionFingerprintBudget, readPositionTransfer, verifyPositionTransfer } from '../lib/position-transfer.mjs'

const time = '2024-01-12T12:00:00.000Z'
const locator = { href: 'chapter.xhtml', type: 'application/xhtml+xml', locations: { position: 5, progression: 0.6 } }
const createBook = id => ({ id, title: 'Harbor', authors: ['A Reader'], files: [
  { id: id * 10, version: 'text-' + id, format: 'epub', filename: 'harbor.epub', kind: 'EPUB' },
  { id: id * 10 + 1, version: 'audio-' + id, format: 'mp3', filename: 'tracks', kind: 'AUDIOBOOK', folder: true },
] })

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const handle = marks(db)
  const transfer = markTransfer(db)
  const oldBook = createBook(1)
  const newBook = createBook(2)
  const client = { user: 1 }
  const mark = (book, kind, method, body = {}, id = null, user = client) =>
    handle(user, book, kind, id, method, new URLSearchParams(), body, 'web')
  return { db, transfer, mark, oldBook, newBook, client }
}

test('exports only live marks for this account, restores exact locations, and leaves a later edit intact', t => {
  const { transfer, mark, oldBook, newBook, client } = fixture(t)
  const original = mark(oldBook, 'annotations', 'POST', { bookFileId: 10, locator, note: 'source note',
    text: 'A passage', style: 'underline', color: '#aabbcc' })
  const trashed = mark(oldBook, 'annotations', 'POST', { bookFileId: 10, locator, text: 'Trashed',
    style: 'highlight', color: '#bbaa44' })
  mark(oldBook, 'annotations', 'DELETE', {}, trashed.id)
  mark(oldBook, 'annotations', 'POST', { bookFileId: 10, locator, text: 'Foreign', style: 'highlight', color: '#bbaa44' }, null, { user: 2 })
  mark(oldBook, 'bookmarks', 'POST', { bookFileId: 10, locator, title: 'Come back' })
  mark(oldBook, 'audio', 'POST', { clientId: 'marker', title: 'A sound', positionMs: 2000 })
  mark(newBook, 'bookmarks', 'POST', { bookFileId: 20, locator, title: 'Keep this title' })
  const exported = transfer.exported(client.user, oldBook, 30)
  assert.equal(exported.length, 3)
  assert.doesNotMatch(JSON.stringify(exported), /Foreign|Trashed/)
  const source = readPortableMarks(exported)
  const proof = { reading: [{ sourceId: 10, file: newBook.files[0] }],
    audio: { sourceId: 11, media: { assets: [{ fileId: 21 }], totalDurationMs: 3000 } } }
  const [highlight, bookmark, audio] = source.items.map(item => transfer.restore(client.user, newBook, item, proof))
  assert.deepEqual([highlight.status, bookmark.status, audio.status], ['annotations', 'duplicate', 'audio'])
  assert.equal(mark(newBook, 'bookmarks', 'GET')[0].title, 'Keep this title')
  const [saved] = mark(newBook, 'annotations', 'GET')
  assert.equal(saved.createdAt, original.createdAt)
  assert.equal(saved.origin, 'imported')
  assert.equal(saved.bookFileId, 20)
  assert.deepEqual(saved.locator, locator)
  assert.equal(saved.note, 'source note')
  assert.deepEqual(mark(newBook, 'annotations', 'GET', {}, null, { user: 2 }), [])
  assert.equal(mark(newBook, 'audio', 'GET')[0].positionMs, 2000)
  assert.equal(transfer.restore(1, newBook, source.items[0], proof).status, 'duplicate')
  mark(newBook, 'annotations', 'PATCH', { note: 'Edited after import' }, saved.id)
  assert.equal(transfer.undo(1, newBook, highlight.record), 0)
  assert.equal(transfer.undo(1, newBook, audio.record), 1)
  assert.equal(mark(newBook, 'annotations', 'GET')[0].note, 'Edited after import')
  assert.deepEqual(mark(newBook, 'audio', 'GET'), [])
})

test('keeps separate notes on repeated unplaced quotes and skips bookmarks without usable evidence', t => {
  const { transfer, mark, newBook } = fixture(t)
  const values = [
    { kind: 'annotations', fileId: 10, format: 'epub', locator, text: 'Quote', note: 'First note', createdAt: time },
    { kind: 'annotations', fileId: 10, format: 'epub', locator: { ...locator, href: 'another.xhtml' },
      text: 'Quote', note: 'Second note', createdAt: time },
    { kind: 'bookmarks', fileId: 10, format: 'epub', title: 'Return', locator },
    { kind: 'audio', fileId: 11, format: 'mp3', title: 'Audio', positionMs: 4000 },
    { kind: 'bookmarks', fileId: 10, format: 'epub', title: 'Broken', locator: { ...locator, href: 'https://untrusted.test' } },
  ]
  const parsed = readPortableMarks(values)
  assert.equal(parsed.rejected, 1)
  const results = parsed.items.map(item => transfer.restore(1, newBook, item, { reading: [],
    audio: { sourceId: 11, media: { assets: [{ fileId: 21 }], totalDurationMs: 3000 } } }))
  assert.deepEqual(results.map(item => item.status), ['unplaced', 'unplaced', 'skipped', 'skipped'])
  const highlights = mark(newBook, 'annotations', 'GET')
  assert.deepEqual(highlights.map(item => item.note).sort(), ['First note', 'Second note'])
  assert.ok(highlights.every(item => item.locator === undefined))
  const [first] = highlights.filter(item => item.note === 'First note')
  mark(newBook, 'annotations', 'DELETE', {}, first.id)
  assert.equal(transfer.restore(1, newBook, parsed.items[0]).status, 'duplicate')
  assert.deepEqual(mark(newBook, 'bookmarks', 'GET'), [])
  assert.deepEqual(mark(newBook, 'audio', 'GET'), [])
})

test('marks alone carry edition proofs without creating a resume write', async () => {
  const book = createBook(2)
  const assets = [{ fileId: 21, format: 'mp3', durationMs: 100, trackIndex: 0 }]
  const player = { manifest: async () => ({ assets, revision: 'audio-fixture', totalDurationMs: 100 }) }
  const client = { user: 1, request: async path => new Response(path) }
  const hash = () => positionFingerprintBudget(client, AbortSignal.timeout(2000))
  const marks = [{ kind: 'bookmarks', fileId: 20, format: 'epub', title: 'Later', locator },
    { kind: 'audio', fileId: 21, format: 'mp3', title: 'Cue', positionMs: 40 }]
  const proof = await exportPositionProof(client, book, { positions: [], audioPosition: null }, player, hash(), marks)
  assert.equal(proof.reading.length, 1)
  assert.equal(proof.audio.fileId, 21)
  const portable = readPositionTransfer({ positionProof: proof }, marks)
  assert.equal(portable.proven, 0)
  const checked = await verifyPositionTransfer(client, book, portable, player, hash())
  assert.deepEqual(checked.reading[0].writes, [])
  assert.equal(checked.audio.sequence, undefined)
  assert.equal(checked.audio.sourceId, 21)
  assert.equal(checked.rejected, 0)
})


test('comic bookmarks transfer only to a verified issue and an existing page', t => {
  const { transfer, mark, oldBook, newBook, client } = fixture(t)
  for (const book of [oldBook, newBook])
    Object.assign(book.files[0], { format: 'cbz', kind: 'CBX', comic: { count: 3 } })
  mark(oldBook, 'bookmarks', 'POST', { bookFileId: 10, title: 'Endpaper', page: 2 })
  const [item] = readPortableMarks(transfer.exported(client.user, oldBook, 10)).items
  const restore = (data, reading) => transfer.restore(client.user, newBook, data, { reading }).status
  const proof = [{ sourceId: 10, file: newBook.files[0] }]
  assert.equal(restore(item, []), 'skipped')
  assert.equal(restore({ ...item, page: 3 }, proof), 'skipped')
  assert.equal(restore(item, proof), 'bookmarks')
  const [saved] = mark(newBook, 'bookmarks', 'GET')
  assert.equal(saved.bookFileId, 20)
  assert.equal(saved.page, 2)
})

test('ink survives portable export only on a verified PDF', t => {
  const { transfer, mark, oldBook, newBook } = fixture(t)
  for (const book of [oldBook, newBook]) Object.assign(book.files[0], { kind: 'PDF', format: 'pdf' })
  const geometry = { strokes: [[[25, 30], [44, 60]]], width: 1.5 }
  const ink = { kind: 'annotations', format: 'pdf', fileId: 10, text: 'Ink drawing on page 1', page: 0, geometry }
  const proof = book => ({ reading: [{ sourceId: 10, file: book.files[0] }] })
  assert.equal(transfer.restore(1, oldBook, ink, proof(oldBook)).status, 'annotations')
  const [drawing] = readPortableMarks(JSON.parse(JSON.stringify(transfer.exported(1, oldBook, 10)))).items
  assert.equal(transfer.restore(1, newBook, drawing).status, 'skipped')
  assert.equal(transfer.restore(1, newBook, drawing, proof(newBook)).status, 'annotations')
  assert.deepEqual(mark(newBook, 'annotations', 'GET')[0].geometry, geometry)
})
