import { test } from 'node:test'
import assert from 'node:assert/strict'
import { grimmoryPdfMarks } from '../lib/grimmory-pdf.mjs'
import { readPortableMarks } from '../lib/mark-transfer.mjs'

const created = '2024-03-02T10:00:00.000Z'
const rect = (x, y, width, height) => ({ origin: { x, y }, size: { width, height } })
const stored = annotations => JSON.stringify({ format: 'embedpdf', version: 1, annotations })

test('maps EmbedPDF markup, ink and notes to private PDF annotations with exact page geometry', () => {
  const { marks, skipped } = grimmoryPdfMarks(stored([
    { annotation: { type: 9, pageIndex: 0, id: 'a', rect: rect(10, 20, 200, 30), color: '#FFCD45', opacity: 0.4,
      segmentRects: [rect(10, 20, 200, 14), rect(10, 36, 120, 14)], contents: 'Worth rereading', created } },
    { annotation: { type: 10, pageIndex: 2, rect: rect(5, 6, 7, 8), strokeColor: '#112233' } },
    { annotation: { type: 11, pageIndex: 3, rect: rect(1, 2, 3, 4), segmentRects: [] } },
    { annotation: { type: 12, pageIndex: 4, segmentRects: [rect(9, 9, 9, 9)] } },
    { annotation: { type: 15, pageIndex: 1, strokeWidth: 2.5, color: '#000000',
      inkList: [{ points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, { points: [{ x: 5, y: 6 }, { x: 7, y: 8 }] }] } },
    { annotation: { type: 1, pageIndex: 5, rect: rect(40, 50, 24, 24), contents: 'Sticky' } },
    { annotation: { type: 3, pageIndex: 6, contents: 'Typed box' } },
  ]), 77)
  assert.equal(skipped, 0)
  assert.deepEqual(marks, [
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 0, text: 'Highlight on page 1', note: 'Worth rereading',
      style: 'highlight', color: '#FFCD45', createdAt: created, geometry: { rects: [[10, 20, 200, 14], [10, 36, 120, 14]] } },
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 2, text: 'Underline on page 3', note: undefined,
      style: 'underline', color: '#112233', createdAt: undefined, geometry: { rects: [[5, 6, 7, 8]] } },
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 3, text: 'Squiggly underline on page 4', note: undefined,
      style: 'squiggly', color: undefined, createdAt: undefined, geometry: { rects: [[1, 2, 3, 4]] } },
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 4, text: 'Strikethrough on page 5', note: undefined,
      style: 'strikethrough', color: undefined, createdAt: undefined, geometry: { rects: [[9, 9, 9, 9]] } },
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 1, text: 'Ink drawing on page 2', note: undefined,
      style: undefined, color: '#000000', createdAt: undefined, geometry: { strokes: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]], width: 2.5 } },
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 5, text: 'Note on page 6', note: 'Sticky',
      style: undefined, color: undefined, createdAt: undefined, geometry: { rects: [[40, 50, 24, 24]] } },
    { kind: 'annotations', fileId: 77, format: 'pdf', page: 6, text: 'Text box on page 7', note: 'Typed box',
      style: undefined, color: undefined, createdAt: undefined },
  ])
  const portable = readPortableMarks(marks)
  assert.equal(portable.rejected, 0)
  assert.deepEqual(portable.items.map(item => [item.page, item.note]),
    [[0, 'Worth rereading'], [2, null], [3, null], [4, null], [1, null], [5, 'Sticky'], [6, 'Typed box']])
})

test('copies only known fields from Grimmory annotations', () => {
  const { marks } = grimmoryPdfMarks(stored([{
    ctx: { data: 'AAAA', _dataEncoding: 'base64' }, extra: true,
    annotation: { type: 9, pageIndex: 0, rect: rect(1, 1, 1, 1), author: 'someone', flags: ['print'], id: 'x',
      custom: { secret: 1 }, opacity: 0.6, bookId: 9, userId: 4 },
  }]), 1)
  assert.deepEqual(Object.keys(marks[0]).sort(),
    ['color', 'createdAt', 'fileId', 'format', 'geometry', 'kind', 'note', 'page', 'style', 'text'])
  assert.deepEqual(Object.keys(marks[0].geometry), ['rects'])
})

test('counts unsupported, corrupt and unplaced entries as skipped without inventing positions', () => {
  const { marks, skipped } = grimmoryPdfMarks(stored([
    null, 'text', [], {}, { annotation: null },
    { annotation: { type: 13, pageIndex: 0, rect: rect(1, 1, 1, 1) } },
    { annotation: { type: 5, pageIndex: 0, rect: rect(1, 1, 1, 1) } },
    { annotation: { type: '9', pageIndex: 0, rect: rect(1, 1, 1, 1) } },
    { annotation: { type: 9, rect: rect(1, 1, 1, 1) } },
    { annotation: { type: 9, pageIndex: -1, rect: rect(1, 1, 1, 1) } },
    { annotation: { type: 9, pageIndex: 1.5, rect: rect(1, 1, 1, 1) } },
    { annotation: { type: 9, pageIndex: 0 } },
    { annotation: { type: 10, pageIndex: 0, segmentRects: [rect(1, 1, 1, 1), null] } },
    { annotation: { type: 12, pageIndex: 0, rect: { origin: [1, 1], size: { width: 1, height: 1 } } } },
    { annotation: { type: 1, pageIndex: 0, rect: 'here' } },
    { annotation: { type: 15, pageIndex: 0, strokeWidth: 1 } },
    { annotation: { type: 15, pageIndex: 0, strokeWidth: 1, inkList: [] } },
    { annotation: { type: 15, pageIndex: 0, strokeWidth: 1, inkList: [{ points: [{ x: 1, y: 1 }, [2, 2]] }] } },
    { annotation: { type: 15, pageIndex: 0, strokeWidth: 1, inkList: [{ bezier: [1, 2, 3, 4] }] } },
    { annotation: { type: 9, pageIndex: 0, rect: rect(1, 1, 1, 1) } },
  ]), 3)
  assert.equal(marks.length, 1)
  assert.equal(skipped, 19)
})

test('treats empty, legacy and unreadable stores as skipped data', () => {
  assert.deepEqual(grimmoryPdfMarks(null, 1), { marks: [], skipped: 0 })
  assert.deepEqual(grimmoryPdfMarks('', 1), { marks: [], skipped: 0 })
  assert.deepEqual(grimmoryPdfMarks('[]', 1), { marks: [], skipped: 0 })
  assert.deepEqual(grimmoryPdfMarks(JSON.stringify([
    { annotationType: 9, pageIndex: 0, rect: [1, 2, 3, 4] }, { annotationType: 15, paths: [] },
  ]), 1), { marks: [], skipped: 2 })
  assert.deepEqual(grimmoryPdfMarks('{not json', 1), { marks: [], skipped: 1 })
  assert.deepEqual(grimmoryPdfMarks('null', 1), { marks: [], skipped: 1 })
  assert.deepEqual(grimmoryPdfMarks('"embedpdf"', 1), { marks: [], skipped: 1 })
  assert.deepEqual(grimmoryPdfMarks(JSON.stringify({ format: 'embedpdf', version: 2, annotations: [{}] }), 1),
    { marks: [], skipped: 1 })
  assert.deepEqual(grimmoryPdfMarks(JSON.stringify({ format: 'pdfjs', version: 1, annotations: [] }), 1),
    { marks: [], skipped: 1 })
  assert.deepEqual(grimmoryPdfMarks(stored([]), 1), { marks: [], skipped: 0 })
})
