import {
  validReadingGoal,
  BOOK_JOURNAL_BODY_MAX_LENGTH,
  BOOK_JOURNAL_CHAPTER_TITLE_MAX_LENGTH,
  BOOK_JOURNAL_QUOTE_MAX_LENGTH,
  type JournalImportEntry,
  type JournalImportSource,
} from '@bookorbit/types'

export interface SourceBook {
  title: string
  author?: string
  isbn?: string
  unassigned?: boolean
  entries: JournalImportEntry[]
}
export interface JournalFile {
  source: JournalImportSource
  books: SourceBook[]
  count: number
  skipped: number
  goals?: Record<string, number>
}
const maxEntries = 20000
const tooMany = 'Choose an export with at most 20,000 entries.'
const invalid = 'Choose an original journal.json or notebook-export.md file.'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function text(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}
function append(file: JournalFile, book: SourceBook, entry: JournalImportEntry) {
  if (
    book.title.length > 1000 ||
    entry.body.length > BOOK_JOURNAL_BODY_MAX_LENGTH ||
    (entry.quote?.length ?? 0) > BOOK_JOURNAL_QUOTE_MAX_LENGTH ||
    (entry.chapterTitle?.length ?? 0) > BOOK_JOURNAL_CHAPTER_TITLE_MAX_LENGTH
  ) {
    file.skipped++
    return false
  }
  if (!book.entries.length) file.books.push(book)
  book.entries.push(entry)
  file.count++
  return true
}

function readClub(data: unknown): JournalFile {
  if (!record(data) || data.format !== 'enve-book-club-journal' || data.version !== 1 || !Array.isArray(data.entries)) throw new Error(invalid)
  if (data.entries.length > maxEntries) throw new Error(tooMany)
  const file: JournalFile = { source: 'club', books: [], count: 0, skipped: 0 }
  if (data.goals != null) {
    if (!Array.isArray(data.goals)) throw new Error(invalid)
    const goals: Record<string, number> = {}
    for (const item of data.goals) {
      if (!record(item) || typeof item.year !== 'number' || !validReadingGoal(String(item.year), item.targetBooks) || goals[item.year] != null)
        throw new Error('Check the years and reading goals in your original journal export.')
      goals[item.year] = item.targetBooks
    }
    if (data.goals.length) file.goals = goals
  }
  const groups = new Map<string, SourceBook>()
  const seen = new Set<string>()
  for (const row of data.entries) {
    if (!record(row)) {
      file.skipped++
      continue
    }
    const sourceId = text(row.id)?.toLowerCase()
    const quote = text(row.quote)
    const body = text(row.body)
    const date = text(row.entryDate)
    if (
      !sourceId ||
      !uuid.test(sourceId) ||
      seen.has(sourceId) ||
      !(quote || body) ||
      !date ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date < '1970-01-01' ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    ) {
      file.skipped++
      continue
    }
    seen.add(sourceId)
    const book = record(row.book) ? row.book : undefined
    const read = record(row.read) ? row.read : undefined
    const title = text(book?.title) ?? text(read?.title)
    const key = title && text(book?.id) ? 'book:' + book?.id : title && text(read?.id) ? 'read:' + read?.id : 'entry:' + sourceId
    let group = groups.get(key)
    if (!group) {
      group = {
        title: title ?? text(row.title) ?? 'Unassigned entry · ' + date,
        unassigned: !title,
        author: text(book?.author),
        isbn: text(book?.isbn),
        entries: [],
      }
      groups.set(key, group)
    }
    const note = [text(row.title), body].filter(Boolean).join('\n\n') || 'Saved passage'
    append(file, group, {
      sourceId,
      body: row.isFavorite === true ? '★ ' + note : note,
      quote,
      chapterTitle: text(row.quoteLocation),
      createdAt: date + 'T12:00:00.000Z',
    })
  }
  return file
}

function readMarkdown(source: string): JournalFile {
  const file: JournalFile = { source: 'markdown', books: [], count: 0, skipped: 0 }
  const header = '# Notebook Export\n'
  if (!source.startsWith(header)) throw new Error(invalid)
  const seen = new Map<string, number>()
  let book: SourceBook | undefined
  let chapterTitle: string | undefined
  let quote: string[] = []
  let note: string[] = []
  let start = header.length
  while (start < source.length) {
    const end = source.indexOf('\n', start)
    const line = source.slice(start, end === -1 ? source.length : end)
    start = end === -1 ? source.length : end + 1
    if (line === '---') {
      if (file.count + file.skipped >= maxEntries) throw new Error(tooMany)
      const passage = text(quote.join('\n'))
      const body = text(note.join('\n'))
      if (!book) throw new Error(invalid)
      if (!passage && !body) file.skipped++
      else {
        const entry: JournalImportEntry = { body: body ?? 'Saved passage', quote: passage, chapterTitle }
        if (append(file, book, entry)) {
          const key = JSON.stringify([book.title, chapterTitle, passage, entry.body]).normalize('NFC')
          entry.occurrence = (seen.get(key) ?? 0) + 1
          seen.set(key, entry.occurrence)
        }
      }
      quote = []
      note = []
    } else if (note.length) note.push(line)
    else if (line.startsWith('**Note:** ')) note.push(line.slice(10))
    else if (quote.length) quote.push(line)
    else if (line.startsWith('> ')) quote.push(line.slice(2))
    else if (line.startsWith('### ')) chapterTitle = text(line.slice(4))
    else if (line.startsWith('## ') && line.slice(3).trim()) {
      book = { title: line.slice(3).trim(), entries: [] }
      chapterTitle = undefined
    } else if (line.trim()) throw new Error(invalid)
  }
  if (quote.length || note.length) throw new Error('The last entry is incomplete. Export the notebook again.')
  return file
}

export function parseJournalExport(raw: string): JournalFile {
  const content = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (content.includes('\u0000') || content.includes('\\u0000')) throw new Error(invalid)
  let file: JournalFile
  if (content.startsWith('{')) {
    let value: unknown
    try {
      value = JSON.parse(content)
    } catch {
      throw new Error(invalid)
    }
    file = readClub(value)
  } else file = readMarkdown(content)
  if (!file.count && !file.goals) throw new Error('No readable journal entries were found. Check the export and try again.')
  return file
}
