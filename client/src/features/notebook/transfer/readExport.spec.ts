import { describe, expect, it } from 'vitest'
import { parseJournalExport } from './readExport'

const entry = { id: 'c1e7c4a0-75da-4716-bf85-06fd2d403abc', entryDate: '2026-03-14', body: 'Read this aloud.' }
const club = (...entries: unknown[]) => JSON.stringify({ format: 'enve-book-club-journal', version: 1, entries, goals: [] })
const md = '# Notebook Export\n\n## Winter Atlas\n\n'
const passage = '> The tide was turning.\n\n**Note:** Check the map.\n\n---\n\n'

describe('Private journal exports', () => {
  it('preserves the date, favorite, location, title and quotation while discarding membership data', () => {
    const original = {
      ...entry,
      book: { id: 'old', title: 'Winter Atlas', author: 'Lea Bell', isbn: '9780140000000' },
      read: { id: 'private', clubName: 'Hidden' },
      title: 'Friday',
      isFavorite: true,
      quote: 'On a hill',
      quoteLocation: 'p. 36',
    }
    const file = parseJournalExport(club(original, { ...entry, id: crypto.randomUUID(), book: original.book }))
    expect(file.books).toHaveLength(1)
    expect(file.books[0]?.entries).toHaveLength(2)
    expect(file.books[0]?.entries[0]).toEqual({
      body: '★ Friday\n\nRead this aloud.',
      sourceId: entry.id,
      createdAt: '2026-03-14T12:00:00.000Z',
      quote: 'On a hill',
      chapterTitle: 'p. 36',
    })
    expect(JSON.stringify(file)).not.toContain('Hidden')
  })
  it('keeps unassigned entries apart and accepts quote-only notes and club reads', () => {
    const file = parseJournalExport(
      club(
        entry,
        { ...entry, id: crypto.randomUUID(), body: null, quote: 'The water was still.' },
        { ...entry, id: crypto.randomUUID(), read: { id: 'read', title: 'Snow' } },
      ),
    )
    expect(file.books).toHaveLength(3)
    expect(file.books[0]?.unassigned).toBe(true)
    expect(file.books[1]?.entries[0]?.body).toBe('Saved passage')
    expect(file.books[2]?.title).toBe('Snow')
  })
  it('reports malformed rows, repeated UUIDs and oversized passages', () => {
    const file = parseJournalExport(
      club(
        null,
        entry,
        entry,
        { ...entry, id: crypto.randomUUID(), entryDate: '2026-02-30' },
        { ...entry, id: crypto.randomUUID(), quote: 'x'.repeat(5001) },
      ),
    )
    expect(file).toMatchObject({ count: 1, skipped: 4 })
  })
  it('honors repeated Markdown passages and chapters and resets the chapter at a book boundary', () => {
    const source = md + '### The fjord\n\n' + passage + passage + '## Night River\n\n' + passage
    const file = parseJournalExport('\uFEFF' + source.replaceAll('\n', '\r\n'))
    expect(file.count).toBe(3)
    expect(file.books[0]?.entries).toEqual(
      [1, 2].map((occurrence) => ({ occurrence, chapterTitle: 'The fjord', body: 'Check the map.', quote: 'The tide was turning.' })),
    )
    expect(file.books[1]?.entries[0]).toMatchObject({ occurrence: 1, chapterTitle: undefined })
  })
  it('keeps literal text and multiline notes, and counts empty bookmark separators', () => {
    const file = parseJournalExport(md + '> <script>one</script>\nline two\n\n---\n\n**Note:** one\n\ntwo\n\n---\n\n---\n\n')
    expect(file.skipped).toBe(1)
    expect(file.books[0]?.entries[0]?.quote).toBe('<script>one</script>\nline two')
    expect(file.books[0]?.entries[1]?.body).toBe('one\n\ntwo')
  })
  it('limits the number of entry blocks even when they contain empty bookmarks', () => {
    expect(() => parseJournalExport(md + passage + '---\n'.repeat(20000))).toThrow('20,000')
  })
  it.each([
    ['{}', 'Choose an original'],
    ['{', 'Choose an original'],
    ['notes.md', 'Choose an original'],
    [club(), 'No readable journal entries'],
    [md + '> Truncated', 'The last entry is incomplete'],
    [md + 'invalid\n---', 'Choose an original'],
    [club(entry).replace('"version":1', '"version":2'), 'Choose an original'],
  ])('rejects an unsupported or incomplete export %#', (source, reason) => {
    expect(() => parseJournalExport(source)).toThrow(reason)
  })
})

describe('Book Club reading goals', () => {
  function journal(goals: unknown[], entries: unknown[] = []) {
    return JSON.stringify({ format: 'enve-book-club-journal', version: 1, entries, goals })
  }
  it('allows goals without journal entries and keeps goal data separate from notes', () => {
    const goals = [
      { year: 2025, targetBooks: 1 },
      { year: 2026, targetBooks: 1000, updatedAt: 99 },
    ]
    expect(parseJournalExport(journal(goals))).toMatchObject({ count: 0, books: [], goals: { 2025: 1, 2026: 1000 } })
    expect(parseJournalExport(journal(goals, [entry]))).toMatchObject({ count: 1, goals: { 2025: 1, 2026: 1000 } })
  })
  it('rejects ambiguous goals and invalid targets', () => {
    const item = { year: 2025, targetBooks: 5 }
    for (const goals of [[item, item], [{ ...item, year: 0 }], [{ ...item, targetBooks: 1001 }], [{ ...item, targetBooks: 0.5 }]]) {
      expect(() => parseJournalExport(journal(goals))).toThrow('Check the years')
    }
  })
})
