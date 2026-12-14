import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grimmoryProgress } from '../lib/grimmory-progress.mjs'
import { readPositionTransfer } from '../lib/position-transfer.mjs'

const read = '2025-03-04T05:06:07.123456789Z'
const at = '2025-03-04T05:06:07.123Z'
const pdf = { id: 11, kind: 'PDF', format: 'pdf', role: 'primary' }
const epub = { id: 12, kind: 'EPUB', format: 'epub', role: 'alternative' }
const cbz = { id: 13, kind: 'CBX', format: 'cbz', role: 'primary' }
const audio = { id: 14, kind: 'AUDIOBOOK', format: 'm4b', role: 'primary' }
const book = (...files) => ({ id: 7, files })
const raw = fields => ({ id: 7, lastReadTime: read, ...fields })

test('keeps an exact PDF page with the original read time', () => {
  const result = grimmoryProgress(raw({ pdfProgress: { page: 42, percentage: 12.5 } }), book(pdf))
  assert.deepEqual(result, {
    positions: [{ fileId: 11, textUpdatedAt: at, percentage: 12.5, pageNumber: 42 }], audio: null, skipped: 0,
  })
})

test('keeps one-based comic pages and rejects page zero', () => {
  assert.equal(grimmoryProgress(raw({ cbxProgress: { page: 1, percentage: 4 } }), book(cbz)).positions[0].pageNumber, 1)
  assert.deepEqual(grimmoryProgress(raw({ cbxProgress: { page: 0, percentage: 0 } }), book(cbz)),
    { positions: [], audio: null, skipped: 1 })
})

test('skips EPUB locations without an independent chapter path and chapter progress', () => {
  for (const epubProgress of [
    { cfi: 'epubcfi(/6/4!/4/2:0)', href: 'OEBPS/ch1.xhtml', percentage: 30 },
    { href: 'Text/ch1.xhtml', percentage: 30 },
    { href: '../bad', contentSourceProgressPercent: 40, percentage: 30 },
    { href: 'Text/ch1.xhtml', contentSourceProgressPercent: 110, percentage: 30 },
  ]) {
    assert.deepEqual(grimmoryProgress(raw({ epubProgress }), book(epub)), { positions: [], audio: null, skipped: 1 })
  }
  assert.deepEqual(grimmoryProgress(raw({ epubProgress: { percentage: 30 } }), book(epub)),
    { positions: [], audio: null, skipped: 0 })
})

test('ignores a percentage-only EPUB entry beside the PDF that was read', () => {
  const result = grimmoryProgress(raw({ epubProgress: { percentage: 55 }, pdfProgress: { page: 9, percentage: 55 } }),
    book(epub, pdf))
  assert.deepEqual(result.positions, [{ fileId: 11, textUpdatedAt: at, percentage: 55, pageNumber: 9 }])
})

test('skips every text position when the read time cannot be attributed to one file', () => {
  const result = grimmoryProgress(raw({
    epubProgress: { cfi: 'epubcfi(/6/2!/4)', percentage: 10 }, pdfProgress: { page: 3, percentage: 10 },
  }), book(epub, pdf))
  assert.deepEqual(result, { positions: [], audio: null, skipped: 2 })
  const both = grimmoryProgress(raw({ pdfProgress: { page: 3, percentage: 1 }, cbxProgress: { page: 2, percentage: 1 } }),
    book(pdf, cbz))
  assert.deepEqual(both, { positions: [], audio: null, skipped: 2 })
})

test('requires one file of the progress kind', () => {
  const second = { ...pdf, id: 15, role: 'alternative' }
  assert.equal(grimmoryProgress(raw({ pdfProgress: { page: 3, percentage: 1 } }), book(pdf, second)).skipped, 1)
  assert.equal(grimmoryProgress(raw({ pdfProgress: { page: 3, percentage: 1 } }), book(epub)).skipped, 1)
})

test('requires a valid page, percentage and read time', () => {
  for (const pdfProgress of [{ page: '3', percentage: 1 }, { page: 3 }, { page: 3, percentage: 101 }, { page: 1.5, percentage: 1 }]) {
    assert.equal(grimmoryProgress(raw({ pdfProgress }), book(pdf)).skipped, 1)
  }
  for (const lastReadTime of [undefined, 1741064767, '2025-03-04', '2025-03-04T05:06:07']) {
    const result = grimmoryProgress({ id: 7, lastReadTime, pdfProgress: { page: 3, percentage: 1 } }, book(pdf))
    assert.deepEqual(result, { positions: [], audio: null, skipped: 1 })
  }
})

test('keeps single-file and first-track audio positions as global milliseconds', () => {
  assert.deepEqual(grimmoryProgress(raw({ audiobookProgress: { positionMs: 3723000, percentage: 20 } }), book(audio)),
    { positions: [], audio: { fileId: 14, globalPositionMs: 3723000, capturedAt: at }, skipped: 0 })
  assert.equal(grimmoryProgress(raw({ audiobookProgress: { positionMs: 5000, trackIndex: 0, percentage: 1 } }),
    book(audio)).audio.globalPositionMs, 5000)
})

test('skips track-relative audio without offsets', () => {
  assert.deepEqual(grimmoryProgress(raw({ audiobookProgress: { positionMs: 5000, trackIndex: 3, percentage: 40 } }), book(audio)),
    { positions: [], audio: null, skipped: 1 })
  assert.equal(grimmoryProgress(raw({ audiobookProgress: { positionMs: -1, percentage: 0 } }), book(audio)).skipped, 1)
})

test('treats audio progress as the latest file and skips older text positions', () => {
  const result = grimmoryProgress(raw({
    pdfProgress: { page: 8, percentage: 30 }, audiobookProgress: { positionMs: 1000, percentage: 30 },
  }), book(pdf, audio))
  assert.deepEqual(result.positions, [])
  assert.equal(result.audio.globalPositionMs, 1000)
  assert.equal(result.skipped, 1)
})

test('skips positions when a device sync disagrees with them', () => {
  const position = { pdfProgress: { page: 8, percentage: 30 } }
  assert.equal(grimmoryProgress(raw({ ...position, koreaderProgress: { percentage: 30.1 } }), book(pdf)).positions.length, 1)
  assert.equal(grimmoryProgress(raw({ ...position, koreaderProgress: { percentage: 64 } }), book(pdf)).skipped, 1)
  assert.equal(grimmoryProgress(raw({ ...position, koboProgress: { percentage: 64 } }), book(pdf)).skipped, 1)
  const listened = raw({ audiobookProgress: { positionMs: 1000 }, koreaderProgress: { percentage: 5 } })
  assert.equal(grimmoryProgress(listened, book(audio)).audio, null)
})

test('rejects progress for another book', () => {
  assert.throws(() => grimmoryProgress({ id: 8, pdfProgress: { page: 1, percentage: 1 } }, book(pdf)), { status: 409 })
})

test('produces writes that the position transfer accepts', () => {
  const { positions } = grimmoryProgress(raw({ cbxProgress: { page: 6, percentage: 25 } }), book(cbz))
  const transfer = readPositionTransfer({
    positions, positionProof: { reading: [{ fileId: 13, format: 'cbz', sha256: 'a'.repeat(64), bytes: 1000 }] },
  })
  assert.deepEqual(transfer.reading[0].writes, [{ kind: 'text', editedAt: at, percentage: 25, text: { page: 6 } }])
  assert.equal(transfer.proven, 1)
})
