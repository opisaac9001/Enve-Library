import { check } from './common.mjs'
import { grimmoryPdfMarks } from './grimmory-pdf.mjs'
import { readPortableMarks } from './mark-transfer.mjs'

const invalid = 'Unexpected library response. Check the configured server and its version.'
const readerKinds = new Set(['EPUB', 'MOBI', 'AZW3', 'FB2'])
const id = value => Number.isSafeInteger(value) && value > 0
const only = files => files.length === 1 ? files[0] : null

async function owned(get, path, book, userId) {
  const data = await get(path + book.id)
  check(Array.isArray(data), 502, invalid)
  const seen = new Set()
  for (const row of data) {
    check(row !== null && typeof row === 'object' && id(row.id) && !seen.has(row.id) &&
      row.bookId === book.id && row.userId === userId, 502, invalid)
    seen.add(row.id)
  }
  return data
}

export async function grimmoryMarks(get, book, userId, audioOffset) {
  check(id(userId) && id(book?.id) && Array.isArray(book.files), 400)
  const reader = book.files.filter(file => readerKinds.has(file.kind))
  const pdf = only(book.files.filter(file => file.kind === 'PDF' && file.format === 'pdf'))
  const audio = only(book.files.filter(file => file.kind === 'AUDIOBOOK'))
  const ebook = only(reader)?.format === 'epub' ? reader[0] : null
  const [bookmarks, annotations, layer] = await Promise.all([
    book.files.length ? owned(get, 'bookmarks/book/', book, userId) : [],
    reader.length ? owned(get, 'annotations/book/', book, userId) : [],
    pdf ? get('pdf-annotations/book/' + book.id) : null,
  ])
  if (pdf) check(layer?.data === null || typeof layer?.data === 'string', 502, invalid)
  const drawing = grimmoryPdfMarks(layer?.data, pdf?.id)
  const count = bookmarks.length + annotations.length + drawing.marks.length + drawing.skipped
  check(count <= 10000, 413, 'Choose a book with up to 10,000 marks.')
  const portable = drawing.marks
  for (const mark of bookmarks) {
    if ([mark.cfi, mark.pageNumber, mark.positionMs].filter(value => value != null).length !== 1) continue
    const shared = { kind: 'bookmarks', title: mark.title, note: mark.notes, createdAt: mark.createdAt }
    // PDF bookmarks start at 1 in Grimmory and 0 in Enve.
    if (pdf && Number.isSafeInteger(mark.pageNumber) && mark.pageNumber >= 1)
      portable.push({ ...shared, fileId: pdf.id, format: pdf.format, page: mark.pageNumber - 1 })
    else if (audio && Number.isSafeInteger(mark.positionMs) && mark.positionMs >= 0) {
      const positionMs = mark.trackIndex == null ? mark.positionMs : await audioOffset?.(mark.trackIndex, mark.positionMs)
      if (positionMs != null) portable.push({ ...shared, kind: 'audio', fileId: audio.id, format: audio.format, positionMs })
    }
  }
  if (ebook) for (const mark of annotations) {
    portable.push({
      kind: 'annotations', fileId: ebook.id, format: ebook.format, text: mark.text, note: mark.note, style: mark.style,
      color: mark.color, chapterTitle: mark.chapterTitle, createdAt: mark.createdAt,
    })
  }
  const { items, rejected } = readPortableMarks(portable)
  return { marks: items, skipped: count - portable.length + rejected }
}
