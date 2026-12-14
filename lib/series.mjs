import { check, integer } from './common.mjs'
import { catalogFilters } from './catalog.mjs'

const maxVolume = 10000
export const maxBooks = 5000
const totalCheckLimit = 200
const pageSize = 25
const compare = new Intl.Collator('en', { sensitivity: 'base' })

export function describeSeries(name, rows) {
  const slots = new Map()
  const totals = new Set()
  let uncertain = false
  let first = Infinity
  let last = 0
  let owned = 0
  for (const { id, title, authors, formats, libraryName, seriesIndex, seriesTotal } of rows) {
    const number = Number.isFinite(seriesIndex) ? seriesIndex : null
    if (seriesTotal != null) totals.add(seriesTotal)
    if (!slots.has(number)) {
      slots.set(number, [])
      if (Number.isInteger(number) && number > 0 && number <= maxVolume) {
        first = Math.min(first, number)
        last = Math.max(last, number)
        owned++
      } else uncertain = true
    }
    slots.get(number).push({ id, title, authors, formats, libraryName })
  }
  const [expected] = totals
  if (totals.size && (totals.size !== 1 || !Number.isInteger(expected) || expected < last || expected < 1 || expected > maxVolume))
    uncertain = true
  const total = uncertain || rows.length > totalCheckLimit ? null : expected ?? null
  const missing = []
  // Only extend beyond the observed run when every edition supports the same numbering.
  for (let i = total ? 1 : first; i <= (total ?? last); i++) {
    if (!slots.has(i)) missing.push(i)
  }
  const summary = { name, bookCount: rows.length, owned, total, missing, uncertain, coverId: rows[0].id }
  return { summary, slots }
}

async function loadTotals(client, rows, cancelled) {
  // Grimmory removes seriesTotal from both paged and batch responses.
  if (rows.length > totalCheckLimit || rows.some(row =>
    !Number.isInteger(row.seriesIndex) || row.seriesIndex < 1 || row.seriesIndex > maxVolume)) return
  for (let offset = 0; offset < rows.length; offset += 5) {
    check(!cancelled(), 409)
    await Promise.all(rows.slice(offset, offset + 5).map(async item => {
      const record = await client.get('books/' + integer(item.id))
      check(record.id === item.id && record.libraryId === item.libraryId &&
        record.metadata?.seriesName === item.seriesName && record.metadata.seriesNumber === item.seriesIndex,
        409, 'The series changed. Refresh and try again.')
      item.seriesTotal = record.metadata.seriesTotal
    }))
  }
}

async function readSeries(books, client, names, format, library, cancelled) {
  const groups = names.map(name => ({ name, rows: [] }))
  const seen = new Set()
  const changed = 'The series changed. Refresh and try again.'
  for (let start = 0; start < groups.length;) {
    // Keep encoded facet names below the upstream HTTP request-line limit.
    const chunk = []
    let bytes = 0
    do {
      const group = groups[start++]
      chunk.push(group)
      bytes += encodeURIComponent(group.name).length + 18
    } while (start < groups.length && bytes < 2000)
    let total
    const budget = maxBooks - seen.size
    let offset = 0
    do {
      check(!cancelled(), 409)
      const page = await books.seriesPage(client, chunk.map(group => group.name), format, library, offset / 100)
      check(page.total <= budget, 413, 'Narrow the series search or choose a library or format.')
      check(total === undefined || total === page.total, 409, changed)
      total = page.total
      check(page.items.length === Math.min(total - offset, 100), 409, changed)
      for (const item of page.items) {
        check(!seen.has(item.id) && typeof item.seriesName === 'string', 409, changed)
        seen.add(item.id)
        const group = chunk.find(group => group.name === item.seriesName)
          ?? chunk.find(group => compare.compare(group.name, item.seriesName) === 0)
        check(group, 409, changed)
        group.rows.push(item)
      }
      offset += page.items.length
    } while (offset < total)
  }
  const results = []
  for (const { name, rows } of groups) {
    if (!rows.length) continue
    await loadTotals(client, rows, cancelled)
    results.push(describeSeries(name, rows))
  }
  return results
}

export function seriesQuery(query, detail) {
  const allowed = ['library', 'format', 'page', ...(detail ? ['series'] : ['search', 'gaps'])]
  for (const key of query.keys()) check(allowed.includes(key) && query.getAll(key).length === 1)
  const page = integer(Number(query.get('page') ?? 0), 0, 40000)
  const library = query.has('library') ? integer(Number(query.get('library'))) : undefined
  const { format } = catalogFilters({ format: query.get('format') })
  const name = query.get('series')?.trim()
  if (detail) check(name && name.length <= 512)
  const search = query.get('search')?.trim()
  check(!search || search.length <= 100)
  check(!query.has('gaps') || query.get('gaps') === '1')
  return { page, library, format, name, search }
}

export async function seriesBrowser(books, client, query, detail, cancelled = () => false) {
  const { page, library, format, name, search } = seriesQuery(query, detail)
  if (!detail) {
    const result = await books.values(client, 'series', { page, search, format }, library, 8)
    const series = await readSeries(books, client, result.items.map(item => item.name), format, library, cancelled)
    return {
      page, hasMore: result.hasMore,
      items: series.map(group => group.summary).filter(item => !query.has('gaps') || item.missing.length),
    }
  }
  const [series] = await readSeries(books, client, [name], format, library, cancelled)
  check(series, 404, 'Series unavailable')
  return volumePage(series, page)
}

export function volumePage({ slots, summary }, page) {
  const numbers = [...slots.keys(), ...summary.missing].sort((a, b) => (a ?? Infinity) - (b ?? Infinity))
  const start = page * pageSize
  const items = numbers.slice(start, start + pageSize).map(number => ({ number, editions: slots.get(number) ?? [] }))
  return { page, hasMore: start + pageSize < numbers.length, summary, items }
}

