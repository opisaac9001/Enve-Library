import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grimmoryMarks } from '../lib/grimmory-marks.mjs'

const userId = 3
const files = {
  epub: { id: 11, kind: 'EPUB', format: 'epub', role: 'primary' },
  mobi: { id: 12, kind: 'MOBI', format: 'epub', role: 'alternative' },
  pdf: { id: 13, kind: 'PDF', format: 'pdf', role: 'alternative' },
  audio: { id: 14, kind: 'AUDIOBOOK', format: 'm4b', role: 'alternative' },
  cbz: { id: 15, kind: 'CBX', format: 'cbz', role: 'alternative' },
}

function source(responses) {
  responses = { 'pdf-annotations/book/7': { data: null }, ...responses }
  const paths = []
  return { paths, get: async path => { paths.push(path); return structuredClone(responses[path]) } }
}

const bookmark = fields => ({ userId, bookId: 7, cfi: null, positionMs: null, trackIndex: null, pageNumber: null,
  title: 'Mark', color: null, notes: null, priority: 3, createdAt: '2025-03-01T10:20:30.123456', ...fields })
const annotation = fields => ({ userId, bookId: 7, cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)', text: 'Call me',
  color: '#FFFF00', style: 'highlight', note: null, chapterTitle: 'One', createdAt: '2025-03-01T10:20:30', ...fields })

test('imports PDF pages, whole-book audio offsets and quoted EPUB highlights', async () => {
  const book = { id: 7, files: [files.epub, files.pdf, files.audio] }
  const { get, paths } = source({
    'bookmarks/book/7': [
      bookmark({ id: 1, pageNumber: 1, title: 'Page 1', notes: 'start' }),
      bookmark({ id: 2, pageNumber: 42, title: 'Page 42' }),
      bookmark({ id: 3, positionMs: 3723000, title: 'Chapter 2 - 1:02:03' }),
      bookmark({ id: 4, positionMs: 5000, trackIndex: 2, title: 'Track 3' }),
      bookmark({ id: 5, cfi: 'epubcfi(/6/8!/4/2/1:0)', title: 'EPUB' }),
      bookmark({ id: 6, pageNumber: 9, title: null }),
      bookmark({ id: 7, pageNumber: 0, title: 'Zero' }),
      bookmark({ id: 8, pageNumber: 3, positionMs: 10, title: 'Mixed' }),
    ],
    'annotations/book/7': [
      annotation({ id: 1, note: 'Ishmael', style: 'underline', color: '#00FF00' }),
      annotation({ id: 2, text: '   ' }),
    ],
  })
  const result = await grimmoryMarks(get, book, userId)
  assert.deepEqual(paths.sort(), ['annotations/book/7', 'bookmarks/book/7', 'pdf-annotations/book/7'])
  assert.equal(result.skipped, 6)
  assert.deepEqual(result.marks.map(({ kind, fileId, format, title, note, page, positionMs, locator, createdAt }) =>
    ({ kind, fileId, format, title, note, page, positionMs, locator, createdAt })), [
    { kind: 'bookmarks', fileId: 13, format: 'pdf', title: 'Page 1', note: 'start', page: 0, positionMs: undefined,
      locator: undefined, createdAt: undefined },
    { kind: 'bookmarks', fileId: 13, format: 'pdf', title: 'Page 42', note: null, page: 41, positionMs: undefined,
      locator: undefined, createdAt: undefined },
    { kind: 'audio', fileId: 14, format: 'm4b', title: 'Chapter 2 - 1:02:03', note: null, page: undefined,
      positionMs: 3723000, locator: undefined, createdAt: undefined },
    { kind: 'annotations', fileId: 11, format: 'epub', title: undefined, note: 'Ishmael', page: undefined,
      positionMs: undefined, locator: undefined, createdAt: undefined },
  ])
  const highlight = result.marks[3]
  assert.equal(highlight.text, 'Call me')
  assert.equal(highlight.style, 'underline')
  assert.equal(highlight.color, '#00FF00')
  assert.equal(highlight.chapterTitle, 'One')
})

test('keeps upstream offset timestamps and never invents missing ones', async () => {
  const { get } = source({
    'bookmarks/book/7': [bookmark({ id: 1, pageNumber: 2, createdAt: '2025-03-01T10:20:30Z' }),
      bookmark({ id: 2, pageNumber: 3, createdAt: null })],
  })
  const { marks } = await grimmoryMarks(get, { id: 7, files: [files.pdf] }, userId)
  assert.deepEqual(marks.map(mark => mark.createdAt), ['2025-03-01T10:20:30.000Z', undefined])
})

test('skips marks whose source file is ambiguous', async () => {
  const pdf2 = { ...files.pdf, id: 16 }
  const audio2 = { ...files.audio, id: 17 }
  const { get } = source({
    'bookmarks/book/7': [bookmark({ id: 1, pageNumber: 2 }), bookmark({ id: 2, positionMs: 1000 })],
    'annotations/book/7': [annotation({ id: 1 })],
  })
  const result = await grimmoryMarks(get, { id: 7, files: [files.epub, files.mobi, files.pdf, pdf2, files.audio, audio2] }, userId)
  assert.deepEqual(result, { marks: [], skipped: 3 })
})

test('requests only the lists the book files can use', async () => {
  const audioOnly = source({ 'bookmarks/book/7': [] })
  assert.deepEqual(await grimmoryMarks(audioOnly.get, { id: 7, files: [files.audio] }, userId), { marks: [], skipped: 0 })
  assert.deepEqual(audioOnly.paths, ['bookmarks/book/7'])

  const comic = source({ 'bookmarks/book/7': [bookmark({ id: 1, cfi: '4', title: 'Page 4' })] })
  assert.deepEqual(await grimmoryMarks(comic.get, { id: 7, files: [files.cbz] }, userId), { marks: [], skipped: 1 })
  assert.deepEqual(comic.paths, ['bookmarks/book/7'])

  const empty = source({})
  assert.deepEqual(await grimmoryMarks(empty.get, { id: 7, files: [] }, userId), { marks: [], skipped: 0 })
  assert.deepEqual(empty.paths, [])
})

test('fails closed on foreign, mismatched or malformed upstream rows', async () => {
  const book = { id: 7, files: [files.epub, files.pdf] }
  const cases = [
    { 'bookmarks/book/7': [bookmark({ id: 1, pageNumber: 2, userId: 4 })], 'annotations/book/7': [] },
    { 'bookmarks/book/7': [bookmark({ id: 1, pageNumber: 2, userId: undefined })], 'annotations/book/7': [] },
    { 'bookmarks/book/7': [], 'annotations/book/7': [annotation({ id: 1, bookId: 8 })] },
    { 'bookmarks/book/7': [bookmark({ id: 1, pageNumber: 2 }), bookmark({ id: 1, pageNumber: 3 })], 'annotations/book/7': [] },
    { 'bookmarks/book/7': [bookmark({ id: 0, pageNumber: 2 })], 'annotations/book/7': [] },
    { 'bookmarks/book/7': { content: [] }, 'annotations/book/7': [] },
    { 'bookmarks/book/7': [null], 'annotations/book/7': [] },
  ]
  for (const responses of cases)
    await assert.rejects(grimmoryMarks(source(responses).get, book, userId), { status: 502 })
})

test('rejects invalid arguments before contacting the source', async () => {
  const { get, paths } = source({})
  for (const [book, user] of [[{ id: 7, files: [files.pdf] }, 0], [{ id: 0, files: [files.pdf] }, userId],
    [{ id: 7 }, userId], [null, userId]])
    await assert.rejects(grimmoryMarks(get, book, user), { status: 400 })
  assert.deepEqual(paths, [])
})

test('bounds the number of marks per book', async () => {
  const many = Array.from({ length: 10001 }, (_, index) => bookmark({ id: index + 1, pageNumber: index + 1 }))
  const { get } = source({ 'bookmarks/book/7': many })
  await assert.rejects(grimmoryMarks(get, { id: 7, files: [files.pdf] }, userId), { status: 413 })
})
