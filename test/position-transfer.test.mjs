import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { audio } from '../lib/audio.mjs'
import { reading } from '../lib/reading.mjs'
import { mediaFingerprint } from '../lib/media-fingerprint.mjs'
import { exportPositionProof, positionFingerprintBudget, positionProbeBudget, readPositionTransfer, verifyPositionTransfer } from '../lib/position-transfer.mjs'
import { portableAudiobookshelf } from '../lib/audiobookshelf-source.mjs'

import { markTransfer, readPortableMarks } from '../lib/mark-transfer.mjs'
import { marks } from '../lib/marks.mjs'

const time = '2024-01-12T12:00:00.000Z'
const after = '2024-01-12T12:30:00.000Z'
const locator = { href: 'chapter.xhtml', type: 'application/xhtml+xml', locations: { position: 5, progression: 0.6 } }
const createBook = id => ({ id, title: 'Harbor', authors: ['A Reader'], files: [
  { id: id * 10, version: 'text-' + id, format: 'epub', filename: 'harbor.epub', kind: 'EPUB' },
  { id: id * 10 + 1, version: 'audio-' + id, format: 'mp3', filename: 'tracks', kind: 'AUDIOBOOK', folder: true },
] })

test('matches complete ordered media before rebinding three independent positions and undoing them', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const oldBook = createBook(1)
  const newBook = createBook(2)
  const tracks = [{ index: 0, fileName: 'part1.mp3', durationMs: 40000 }, { index: 1, fileName: 'part2.mp3', durationMs: 30000 }]
  const files = new Map([oldBook, newBook].flatMap(book => book.files.map(file => [file.id, { book, file }])))
  const media = new Map([1, 2].flatMap(id => [
    ['books/' + id + '/content?bookType=EPUB', 'EPUB fixture'],
    ['audiobooks/' + id + '/stream?bookType=AUDIOBOOK&trackIndex=0', 'first track bytes'],
    ['audiobooks/' + id + '/stream?bookType=AUDIOBOOK&trackIndex=1', 'second track bytes'],
  ]))
  const player = audio(db)
  const reader = reading(db, { byFiles: async (_client, ids) => ids.map(id => files.get(id)) }, player)
  const client = { user: 9,
    async request(path) { return new Response(media.get(path) ?? null, { status: media.has(path) ? 200 : 404 }) },
    async get(path) {
      const id = Number(path.split('/')[1])
      return { bookId: id, bookFileId: id * 10 + 1, tracks, folderBased: true }
    },
  }
  const hash = () => positionFingerprintBudget(client, new AbortController().signal)
  await reader.save(client, [{ fileId: 10, kind: 'text', text: { locator }, editedAt: time, percentage: 20 }])
  await reader.save(client, [{ fileId: 10, kind: 'narration', narration: { seconds: 14.5, sectionIndex: 0 },
    editedAt: after, percentage: 9 }])
  const original = await player.manifest(client, oldBook)
  player.save(9, oldBook, original, { operationId: randomUUID(), manifestRevision: original.revision,
    assetId: original.assets[1].assetId, positionMs: 1234, capturedAt: time, baseRevision: 0 })
  const source = reader.snapshot(9, oldBook)
  const proof = await exportPositionProof(client, oldBook, source, player, hash())
  assert.equal(proof.audio.sequence, 1)
  assert.equal(proof.audio.tracks.length, 2)
  const entries = readPositionTransfer({ positions: source.positions, audiobookPosition: source.audioPosition, positionProof: proof })
  assert.equal(entries.proven, 3)

  media.set('audiobooks/2/stream?bookType=AUDIOBOOK&trackIndex=0', 'second track bytes')
  const reordered = await verifyPositionTransfer(client, newBook, entries, player, hash())
  assert.equal(reordered.audio, undefined)
  assert.equal(reordered.rejected, 1)
  media.set('audiobooks/2/stream?bookType=AUDIOBOOK&trackIndex=0', 'first track bytes')
  entries.audio.tracks[0].durationMs += 51
  assert.equal((await verifyPositionTransfer(client, newBook, entries, player, hash())).rejected, 1)
  entries.audio.tracks[0].durationMs -= 3
  const verified = await verifyPositionTransfer(client, newBook, entries, player, hash())
  assert.equal(verified.rejected, 0)
  const [{ file, writes }] = verified.reading
  const logs = reader.importPositions(9, newBook, file, writes)
  const audioLog = player.importPosition(9, newBook, verified.audio)
  const restored = reader.snapshot(9, newBook)
  assert.deepEqual(restored.positions[0], { ...source.positions[0], fileId: 20 })
  assert.notEqual(restored.audioPosition.assetId, source.audioPosition.assetId)
  assert.equal(restored.audioPosition.currentFileId, 21)
  assert.equal(restored.audioPosition.globalPositionMs, 41234)
  assert.equal(restored.audioPosition.capturedAt, time)
  await reader.save(client, [{ fileId: 20, kind: 'text', text: { locator: { ...locator, locations: { position: 6 } } },
    editedAt: after, percentage: 31 }])
  assert.equal(reader.undoPositions(9, newBook, { fileId: file.id, version: file.version, saved: logs }), 1)
  assert.equal(reader.snapshot(9, newBook).positions[0].locator.locations.position, 6)
  assert.equal(reader.snapshot(9, newBook).positions[0].narrationUpdatedAt, undefined)
  assert.equal(player.undoPosition(9, newBook, audioLog), 1)
  assert.equal(player.read(9, newBook), undefined)
})

test('file fingerprints reject partial, truncated, and oversized streams', async () => {
  const signal = AbortSignal.timeout(2000)
  const client = response => ({ request: async () => response })
  assert.equal(await mediaFingerprint(client(new Response('abc', { status: 206 })), 'media', signal, 20), null)
  assert.equal(await mediaFingerprint(client(new Response('abc', { headers: { 'Content-Length': '4' } })), 'media', signal, 20), null)
  assert.equal(await mediaFingerprint(client(new Response('abc')), 'media', signal, 2), null)
  const valid = await mediaFingerprint(client(new Response('abc')), 'media', signal, 3)
  assert.equal(valid.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(valid.bytes, 3)
})


test('Audiobookshelf track metadata verifies ordered lengths and maps a global position across track boundaries', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const book = createBook(1)
  const tracks = [{ index: 1, fileName: 'one.mp3', durationMs: 39998 }, { index: 2, fileName: 'two.mp3', durationMs: 30005 }]
  const player = audio(db)
  let bytes = [152, 229]
  const client = {
    async request(path, range) {
      assert.equal(range, 'bytes=0-0')
      const index = +new URL('http://test/' + path).searchParams.get('trackIndex')
      return new Response('a', { status: 206, headers: { 'Content-Range': 'bytes 0-0/' + bytes[index - 1] } })
    },
    async get() { return { bookId: book.id, bookFileId: book.files[1].id, tracks, folderBased: true } },
  }
  const positions = readPositionTransfer({ audiobookPosition: { globalPositionMs: 41234, capturedAt: time },
    positionProof: { audio: { evidence: 'ordered-track-metadata-v1', fileId: 1, tracks: [
      { format: 'mp3', bytes: 152, durationMs: 40000 }, { format: 'mp3', bytes: 229, durationMs: 30000 },
    ] } } })
  const verify = () => verifyPositionTransfer(client, book, positions, player,
    () => assert.fail('Backup evidence should only probe sizes'), positionProbeBudget(client, AbortSignal.timeout(2000)))
  const verified = await verify()
  assert.equal(verified.audio.sequence, 1)
  assert.equal(verified.audio.positionMs, 1236)
  assert.equal(verified.rejected, 0)
  bytes = [229, 152]
  assert.deepEqual(await verify(), { reading: [], audio: undefined, rejected: 1 })
})

function audiobookshelfExport(count) {
  const seconds = i => 60 + (i % 9) * 0.125
  const total = Array.from({ length: count }, (_, i) => seconds(i)).reduce((sum, value) => sum + value, 0)
  const audioFiles = Array.from({ length: count }, (_, i) => ({ index: i + 1, duration: seconds(i),
    metadata: { ext: '.mp3', size: 1000 + i } }))
  const row = { id: 'li-1', itemId: 'item-1', title: 'Harbor', audioFiles: JSON.stringify(audioFiles) }
  const { document } = portableAudiobookshelf({ rows: [row], authors: new Map(), series: new Map(), memberships: new Map(),
    username: 'reader', libraryName: 'Audiobooks', missingSessions: 0, sessions: new Map(),
    progress: new Map([['li-1', [{ currentTime: total - 5.5, updatedAt: time }]]]),
    bookmarks: new Map([['item-1', [{ time: total - 30, title: 'Late clue', createdAt: after }]]]) })
  return { book: document.books[0], totalMs: total * 1000, durationMs: i => seconds(i) * 1000 }
}

function destination(book, count, durationMs, bytes = i => 1000 + i) {
  const tracks = Array.from({ length: count }, (_, i) => ({ index: i + 1, fileName: 'part' + (i + 1) + '.mp3', durationMs: durationMs(i) }))
  const probed = []
  return { probed, client: {
    async request(path, range) {
      assert.equal(range, 'bytes=0-0')
      const index = +new URL('http://test/' + path).searchParams.get('trackIndex')
      probed.push(index)
      return new Response('a', { status: 206, headers: { 'Content-Range': 'bytes 0-0/' + bytes(index - 1) } })
    },
    async get() { return { bookId: book.id, bookFileId: book.files[1].id, tracks, folderBased: true } },
  } }
}

const probeOnly = (client, player, book, positions) => verifyPositionTransfer(client, book, positions, player,
  () => assert.fail('Audiobookshelf evidence should only probe sizes'), positionProbeBudget(client, AbortSignal.timeout(5000)))

test('Audiobookshelf import proves 500 ordered tracks and maps progress and a bookmark onto the last track', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const player = audio(db)
  const book = createBook(1)
  const source = audiobookshelfExport(500)
  const lastStart = source.totalMs - source.durationMs(499)
  assert.equal(source.book.audiobookPosition.globalPositionMs, source.totalMs - 5500)
  assert.deepEqual(source.book.marks, [{ kind: 'audio', fileId: 1, format: 'mp3', title: 'Late clue',
    positionMs: source.totalMs - 30000, createdAt: after }])
  assert.equal(source.book.positionProof.audio.evidence, 'ordered-track-metadata-v1')
  assert.equal(source.book.positionProof.audio.tracks.length, 500)
  assert.deepEqual(source.book.positionProof.audio.tracks[499], { format: 'mp3', bytes: 1499, durationMs: source.durationMs(499) })

  const positions = readPositionTransfer(source.book, source.book.marks)
  assert.equal(positions.proven, 1)
  assert.equal(positions.unverified, 0)
  assert.equal(positions.audio.sourceId, 1)
  assert.equal(positions.audio.tracks.length, 500)

  const { client, probed } = destination(book, 500, source.durationMs)
  const verified = await probeOnly(client, player, book, positions)
  assert.equal(verified.rejected, 0)
  assert.equal(probed.length, 500)
  assert.deepEqual(probed, Array.from({ length: 500 }, (_, i) => i + 1))
  assert.equal(verified.audio.media.assets.length, 500)
  assert.equal(verified.audio.sequence, 499)
  assert.equal(verified.audio.positionMs, source.totalMs - 5500 - lastStart)
  assert.equal(verified.audio.capturedAt, time)
})

test('Audiobookshelf import fails closed for a late size mismatch and for 501 tracks', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const player = audio(db)
  const book = createBook(1)
  const source = audiobookshelfExport(500)
  const positions = readPositionTransfer(source.book, source.book.marks)
  const swapped = destination(book, 500, source.durationMs, i => 1000 + (i === 490 ? 491 : i === 491 ? 490 : i))
  assert.deepEqual(await probeOnly(swapped.client, player, book, positions), { reading: [], audio: undefined, rejected: 1 })
  assert.equal(swapped.probed.length, 491)

  const oversized = audiobookshelfExport(501)
  assert.equal(oversized.book.positionProof, undefined)
  assert.equal(oversized.book.marks.length, 1)
  const unproven = readPositionTransfer(oversized.book, oversized.book.marks)
  assert.deepEqual(unproven, { reading: [], audio: undefined, proven: 0, unverified: 1 })
  const longer = destination(book, 501, oversized.durationMs)
  assert.deepEqual(await probeOnly(longer.client, player, book, unproven), { reading: [], audio: undefined, rejected: 1 })
  assert.equal(longer.probed.length, 0)

  const forged = readPositionTransfer({ audiobookPosition: oversized.book.audiobookPosition,
    positionProof: { audio: { evidence: 'ordered-track-metadata-v1', fileId: 1, tracks: Array.from({ length: 501 },
      (_, i) => ({ format: 'mp3', bytes: 1000 + i, durationMs: oversized.durationMs(i) })) } } }, oversized.book.marks)
  assert.equal(forged.audio, undefined)
  assert.equal(forged.unverified, 1)
  assert.deepEqual(await probeOnly(longer.client, player, book, forged), { reading: [], audio: undefined, rejected: 1 })
  assert.equal(longer.probed.length, 0)
})

test('percentage-only reading progress transfers to a hash-matched file without locator, narration or audio', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const oldBook = createBook(1)
  const newBook = createBook(2)
  const files = new Map([oldBook, newBook].flatMap(book => book.files.map(file => [file.id, { book, file }])))
  const media = new Map([['books/1/content?bookType=EPUB', 'EPUB fixture'], ['books/2/content?bookType=EPUB', 'EPUB fixture']])
  const player = audio(db)
  const reader = reading(db, { byFiles: async (_client, ids) => ids.map(id => files.get(id)) }, player)
  const client = { user: 9,
    async request(path) { return new Response(media.get(path) ?? null, { status: media.has(path) ? 200 : 404 }) },
    async get() { assert.fail('Percentage-only transfer should not read manifests or EPUB metadata') },
  }
  const hash = () => positionFingerprintBudget(client, new AbortController().signal)
  await reader.save(client, [{ fileId: 10, kind: 'text', editedAt: time, percentage: 42 }])
  const source = reader.snapshot(9, oldBook)
  assert.equal(source.positions[0].locator, undefined)
  assert.equal(source.positions[0].pageNumber, undefined)
  assert.equal(source.audioPosition, null)

  const proof = await exportPositionProof(client, oldBook, source, player, hash())
  assert.equal(proof.audio, undefined)
  assert.equal(proof.reading.length, 1)
  assert.equal(proof.reading[0].fileId, 10)
  assert.equal(proof.reading[0].bytes, 12)

  const entries = readPositionTransfer({ positions: source.positions, audiobookPosition: source.audioPosition, positionProof: proof })
  assert.equal(entries.proven, 1)
  assert.equal(entries.unverified, 0)
  assert.equal(entries.audio, undefined)
  const [write] = entries.reading[0].writes
  assert.equal(entries.reading[0].writes.length, 1)
  assert.equal(write.kind, 'text')
  assert.equal(write.percentage, 42)
  assert.equal(write.editedAt, time)
  assert.equal(write.text?.locator, undefined)
  assert.equal(write.text?.page, undefined)
  assert.equal(write.narration, undefined)

  media.set('books/2/content?bookType=EPUB', 'EPUB fixturX')
  assert.deepEqual(await verifyPositionTransfer(client, newBook, entries, player, hash()), { reading: [], audio: undefined, rejected: 1 })
  media.set('books/2/content?bookType=EPUB', 'EPUB fixture')
  const verified = await verifyPositionTransfer(client, newBook, entries, player, hash())
  assert.equal(verified.rejected, 0)
  assert.equal(verified.audio, undefined)
  const [{ file, writes }] = verified.reading
  assert.equal(file.id, 20)
  reader.importPositions(9, newBook, file, writes)
  const [restored] = reader.snapshot(9, newBook).positions
  assert.equal(restored.fileId, 20)
  assert.equal(restored.percentage, 42)
  assert.equal(restored.textUpdatedAt, time)
  assert.equal(restored.locator, undefined)
  assert.equal(restored.pageNumber, undefined)
  assert.equal(restored.narrationUpdatedAt, undefined)
  assert.equal(restored.positionSeconds, undefined)
  assert.equal(player.read(9, newBook), undefined)
})

test('Audiobookshelf ebook percentage beside audio proves the EPUB by size only and grants no mark placement', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  marks(db)
  const player = audio(db)
  const reader = reading(db, {}, player)
  const transfer = markTransfer(db)
  const audioFiles = [{ index: 1, duration: 60, metadata: { ext: '.mp3', size: 1000 } },
    { index: 2, duration: 30, metadata: { ext: '.mp3', size: 1001 } }]
  const row = { id: 'li-1', itemId: 'item-1', title: 'Harbor', audioFiles: JSON.stringify(audioFiles),
    ebookFile: JSON.stringify({ metadata: { size: 1234, ext: '.epub' } }) }
  const { document } = portableAudiobookshelf({ rows: [row], authors: new Map(), series: new Map(), memberships: new Map(),
    username: 'reader', libraryName: 'Library', missingSessions: 0, sessions: new Map(), bookmarks: new Map(),
    progress: new Map([['li-1', [{ currentTime: 12.5, ebookProgress: 0.55, updatedAt: time }]]]) })
  const [listen, ebook] = document.books
  assert.deepEqual([listen.editionKind, ebook.editionKind], ['audio', 'ebook'])
  assert.equal(listen.audiobookPosition.globalPositionMs, 12500)
  assert.equal(listen.positions, undefined)
  assert.equal(listen.positionProof.reading, undefined)
  assert.equal(ebook.audiobookPosition, undefined)
  assert.equal(ebook.positionProof, undefined)
  assert.deepEqual(ebook.ebookPosition, { percentage: 55, capturedAt: time, bytes: 1234, format: 'epub' })

  const positions = readPositionTransfer(ebook, ebook.marks ?? [])
  assert.equal(positions.proven, 1)
  assert.equal(positions.unverified, 0)
  assert.equal(positions.audio, undefined)
  assert.equal(positions.reading.length, 1)
  assert.equal(positions.reading[0].bytes, 1234)
  assert.equal(positions.reading[0].sha256, undefined)
  const [write] = positions.reading[0].writes
  assert.equal(positions.reading[0].writes.length, 1)
  assert.equal(write.kind, 'text')
  assert.equal(write.editedAt, time)
  assert.equal(write.text?.locator, undefined)
  assert.equal(write.text?.page, undefined)
  assert.equal(write.narration, undefined)

  const book = createBook(2)
  let size = 1234
  const probed = []
  const client = { user: 9,
    async request(path, range) {
      assert.equal(range, 'bytes=0-0')
      probed.push(path)
      return new Response('a', { status: 206, headers: { 'Content-Range': 'bytes 0-0/' + size } })
    },
    async get() { assert.fail('Probe-only ebook evidence should not read manifests or EPUB metadata') },
  }
  const verified = await probeOnly(client, player, book, positions)
  assert.equal(verified.rejected, 0)
  assert.equal(verified.audio, undefined)
  assert.equal(verified.reading.length, 1)
  assert.equal(verified.reading[0].file.id, 20)
  assert.deepEqual(probed, ['books/2/content?bookType=EPUB'])

  size = 1235
  assert.deepEqual(await probeOnly(client, player, book, positions), { reading: [], audio: undefined, rejected: 1 })

  const { items: [bookmark] } = readPortableMarks([{ kind: 'bookmarks', fileId: 20, format: 'epub',
    title: 'Probe only', locator, createdAt: time }])
  assert.equal(transfer.restore(9, book, bookmark, verified).status, 'skipped')

  reader.importPositions(9, book, verified.reading[0].file, verified.reading[0].writes)
  const [restored] = reader.snapshot(9, book).positions
  assert.equal(restored.fileId, 20)
  assert.ok(Math.abs(restored.percentage - 55) < 1e-9)
  assert.equal(restored.locator, undefined)
  assert.equal(restored.pageNumber, undefined)
  assert.equal(restored.narrationUpdatedAt, undefined)
  assert.equal(player.read(9, book), undefined)
})
