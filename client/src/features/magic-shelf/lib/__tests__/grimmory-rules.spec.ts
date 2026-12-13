import { describe, expect, it } from 'vitest'
import { parseGrimmoryShelfJson, translateGrimmoryFilter } from '../grimmory-rules'

function group(join: 'and' | 'or', rules: unknown[]) {
  return { type: 'group', join, rules }
}

describe('translateGrimmoryFilter', () => {
  it('translates a nested group of common rules', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'authors', operator: 'includes_any', value: ['Ursula K. Le Guin', 'N. K. Jemisin'] },
        { field: 'categories', operator: 'excludes_all', value: ['Horror'] },
        group('or', [
          { field: 'title', operator: 'contains', value: 'dragon' },
          { field: 'seriesName', operator: 'contains', value: 'Earthsea' },
        ]),
      ]),
    )
    expect(result.issues).toEqual([])
    expect(result.translated).toBe(4)
    expect(result.filter).toEqual({
      type: 'group',
      join: 'AND',
      rules: [
        { type: 'rule', field: 'author', operator: 'includesAny', value: ['Ursula K. Le Guin', 'N. K. Jemisin'] },
        { type: 'rule', field: 'genre', operator: 'excludesAll', value: ['Horror'] },
        {
          type: 'group',
          join: 'OR',
          rules: [
            { type: 'rule', field: 'title', operator: 'contains', value: 'dragon' },
            { type: 'rule', field: 'series', operator: 'contains', value: 'Earthsea' },
          ],
        },
      ],
    })
  })

  it('maps in_between bounds onto value and valueTo as numbers', () => {
    const result = translateGrimmoryFilter(group('and', [{ field: 'pageCount', operator: 'in_between', valueStart: '200', valueEnd: 400 }]))
    expect(result.filter?.rules[0]).toEqual({ type: 'rule', field: 'pageCount', operator: 'between', value: 200, valueTo: 400 })
  })

  it('converts relative dates to days and notes lossy units', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'publishedDate', operator: 'within_last', value: 6, valueEnd: 'months' },
        { field: 'addedOn', operator: 'older_than', value: 2, valueEnd: 'weeks' },
        { field: 'dateFinished', operator: 'this_period', value: 'month' },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'publishedDate', operator: 'withinLast', value: 180 },
      { type: 'rule', field: 'addedAt', operator: 'moreThanAgo', value: 14 },
      { type: 'rule', field: 'finishedAt', operator: 'withinLast', value: 30 },
    ])
    const notes = result.issues.filter(({ severity }) => severity === 'note')
    expect(notes).toHaveLength(2)
    expect(notes[1]?.message).toContain('approximated as the last 30 days')
  })

  it('rewrites date comparisons into before, after and same-day between', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'dateFinished', operator: 'greater_than', value: '2024-01-01' },
        { field: 'addedOn', operator: 'less_than_equal_to', value: '2024-06-30' },
        { field: 'publishedDate', operator: 'equals', value: '1999-10-01' },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'finishedAt', operator: 'after', value: '2024-01-01' },
      { type: 'rule', field: 'addedAt', operator: 'before', value: '2024-06-30' },
      { type: 'rule', field: 'publishedDate', operator: 'between', value: '1999-10-01', valueTo: '1999-10-01' },
    ])
  })

  it('maps read statuses, including a scalar not_equals, and rejects ones with no equivalent', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'readStatus', operator: 'includes_any', value: ['READING', 'PAUSED'] },
        { field: 'readStatus', operator: 'not_equals', value: 'READ' },
        { field: 'readStatus', operator: 'includes_any', value: ['UNSET'] },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'readStatus', operator: 'includesAny', value: ['reading', 'on_hold'] },
      { type: 'rule', field: 'readStatus', operator: 'excludesAll', value: ['read'] },
    ])
    expect(result.issues).toEqual([expect.objectContaining({ severity: 'error', message: expect.stringContaining('read status') })])
  })

  it('translates reading progress milestones and rejects arbitrary percentages', () => {
    const result = translateGrimmoryFilter(
      group('or', [
        { field: 'readingProgress', operator: 'equals', value: 0 },
        { field: 'readingProgress', operator: 'greater_than', value: 0 },
        { field: 'readingProgress', operator: 'equals', value: 100 },
        { field: 'readingProgress', operator: 'greater_than', value: 50 },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'readProgress', operator: 'isUnread' },
      { type: 'rule', field: 'readProgress', operator: 'isInProgress' },
      { type: 'rule', field: 'readProgress', operator: 'isFinished' },
    ])
    expect(result.issues.filter(({ severity }) => severity === 'error')).toHaveLength(1)
  })

  it('maps series gaps, series position and metadata presence onto native fields', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'seriesGaps', operator: 'equals', value: 'any_gap' },
        { field: 'seriesPosition', operator: 'equals', value: 'next_unread' },
        { field: 'metadataPresence', operator: 'equals', value: 'thumbnailUrl' },
        { field: 'metadataPresence', operator: 'not_equals', value: 'description' },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'seriesStatus', operator: 'hasGaps' },
      { type: 'rule', field: 'seriesStatus', operator: 'isUpNext' },
      { type: 'rule', field: 'cover', operator: 'isPresent' },
      { type: 'rule', field: 'description', operator: 'isEmpty' },
    ])
    expect(result.issues).toEqual([])
  })

  it('rescales file sizes and personal ratings, noting both conversions', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'fileSize', operator: 'greater_than', value: 500000 },
        { field: 'personalRating', operator: 'greater_than_equal_to', value: 8 },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'fileSize', operator: 'gt', value: 512000000 },
      { type: 'rule', field: 'rating', operator: 'gte', value: 4 },
    ])
    expect(result.issues.map(({ message }) => message)).toEqual([expect.stringContaining('KB to bytes'), expect.stringContaining('0-5 half stars')])
  })

  it('lowercases format values and keeps isbn to its supported operators', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'fileType', operator: 'includes_any', value: ['EPUB', 'M4B'] },
        { field: 'isbn13', operator: 'equals', value: '9780143127550' },
        { field: 'isbn10', operator: 'contains', value: '014' },
      ]),
    )
    expect(result.filter?.rules).toEqual([
      { type: 'rule', field: 'format', operator: 'includesAny', value: ['epub', 'm4b'] },
      { type: 'rule', field: 'isbn', operator: 'eq', value: '9780143127550' },
    ])
    expect(result.issues).toEqual([expect.objectContaining({ severity: 'error', message: expect.stringContaining('isbn10 contains') })])
  })

  it('reports unsupported fields clearly while keeping translatable siblings', () => {
    const result = translateGrimmoryFilter(
      group('and', [
        { field: 'library', operator: 'includes_any', value: [3] },
        { field: 'moods', operator: 'includes_any', value: ['cozy'] },
        { field: 'tags', operator: 'includes_all', value: ['favorite'] },
      ]),
    )
    expect(result.filter?.rules).toEqual([{ type: 'rule', field: 'tag', operator: 'includesAll', value: ['favorite'] }])
    const errors = result.issues.filter(({ severity }) => severity === 'error')
    expect(errors).toHaveLength(2)
    expect(errors[0]?.message).toContain('external library or shelf ID')
    expect(errors[1]?.message).toContain('no equivalent field')
  })

  it('rejects a malformed root and an untranslatable group', () => {
    expect(translateGrimmoryFilter({ rules: [] }).issues[0]?.message).toContain('Expected a group')
    const empty = translateGrimmoryFilter(group('and', []))
    expect(empty.filter).toBeNull()
    expect(empty.issues[0]?.message).toBe('No rules could be translated.')
  })
})

describe('parseGrimmoryShelfJson', () => {
  const inner = group('and', [{ field: 'title', operator: 'contains', value: 'sea' }])

  it('accepts a bare filter group, a shelf export with filterJson, and a save payload with group', () => {
    const expected = { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'sea' }] }
    expect(parseGrimmoryShelfJson(JSON.stringify(inner)).filter).toEqual(expected)
    expect(parseGrimmoryShelfJson(JSON.stringify({ name: 'Sea', filterJson: JSON.stringify(inner) })).filter).toEqual(expected)
    expect(parseGrimmoryShelfJson(JSON.stringify({ name: 'Sea', group: inner })).filter).toEqual(expected)
  })

  it('blocks partial imports when an unsupported condition could widen the shelf', () => {
    const mixed = group('and', [...inner.rules, { field: 'seriesName', operator: 'starts_with', value: 'Earthsea' }])
    const result = parseGrimmoryShelfJson(JSON.stringify(mixed))
    expect(result.filter).toBeNull()
    expect(result.issues[0]?.severity).toBe('error')
  })

  it('reports invalid JSON and oversized input without throwing', () => {
    expect(parseGrimmoryShelfJson('not json').issues[0]?.message).toContain('not valid JSON')
    const oversized = parseGrimmoryShelfJson('x'.repeat(64 * 1024 + 1))
    expect(oversized.filter).toBeNull()
    expect(oversized.issues[0]?.message).toContain('larger than')
  })
})
