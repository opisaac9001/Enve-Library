import { check, csv, integer } from './common.mjs'
import { activityWindow, date, pieces, visibleActivityBooks } from './statistics.mjs'

const day = 86400
const hour = 3600
const iso = seconds => new Date(seconds * 1000).toISOString()
const fields = ['id', 'bookId', 'bookFileId', 'title', 'authors', 'source', 'format', 'startedAt', 'endedAt',
  'durationSeconds', 'seconds', 'progressDelta', 'endProgress']
const filters = new Set(['days', 'endDate', 'libraryIds', 'timeZone', 'offsetMinutes', 'source', 'search', 'sort', 'page', 'pageSize'])
const fold = value => value.normalize('NFC').trim().toLowerCase()

function options(query, exporting) {
  for (const key of query.keys()) {
    check(filters.has(key) || (exporting && key === 'format'))
    check(key === 'libraryIds' || query.getAll(key).length === 1)
  }
  if (exporting) check(['csv', 'json'].includes(query.get('format')))
  const search = query.get('search') ?? ''
  const source = query.get('source') ?? ''
  const sort = query.get('sort') ?? 'newest'
  check([...search].length <= 100 && [...source].length <= 100)
  check(['oldest', 'newest', 'longest'].includes(sort))
  const page = integer(Number(query.get('page') ?? 1), 1, 100000)
  const pageSize = integer(Number(query.get('pageSize') ?? 20), 1, 100)
  return { search: fold(search), source: fold(source), sort, page, pageSize }
}

function download(res, format, sessions) {
  const json = format === 'json'
  const parts = json ? [] : [fields.join(',')]
  let size = 0
  for (const row of sessions) {
    const line = json ? JSON.stringify(row)
      : fields.map(key => csv(key === 'authors' ? row.authors.join(', ') : row[key])).join(',')
    size += Buffer.byteLength(line) + 2
    check(size <= 16 * 1024 * 1024, 413, 'Narrow the selection before exporting')
    parts.push(line)
  }
  res.setHeader('Content-Type', (json ? 'application/json' : 'text/csv') + '; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="enve-listening-history.' + format + '"')
  res.end(json ? '[' + parts.join(',') + ']\n' : parts.join('\r\n') + '\r\n')
}

export function listeningHistory(db, catalog) {
  const sessions = db.prepare(`
    SELECT id,book,started,seconds,data FROM activity
    WHERE user=? AND started>=? AND started<? AND seconds>0
      AND json_extract(data,'$.sessionType')='listen'
    ORDER BY started DESC,id DESC LIMIT 100001`)

  return async function history(client, query, res, now = Math.floor(Date.now() / 1000)) {
    const selection = options(query, !!res)
    const range = activityWindow(query, now, query.get('endDate'))
    const rows = sessions.all(client.user, iso(range.from - day), iso(range.to))
    check(rows.length <= 100000, 422, 'Choose a shorter listening history range')
    const visible = await visibleActivityBooks(catalog, client, rows, range.libraries)
    if (selection.search) {
      for (const [id, book] of visible)
        if (![book.title, ...book.authors].some(value => fold(value).includes(selection.search))) visible.delete(id)
    }

    const days = Array.from({ length: range.days }, (_, i) => ({ date: date(range.first + i), seconds: 0 }))
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, seconds: 0 }))
    const weekdays = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, seconds: 0 }))
    const titles = new Map()
    const sources = new Map()
    const available = new Set()
    const matches = []
    let totalSeconds = 0
    for (const row of rows) {
      const book = visible.get(row.book)
      if (!book) continue
      const start = Math.floor(Date.parse(row.started) / 1000)
      const from = Math.max(start, range.from)
      const to = Math.min(start + Math.min(row.seconds, day), range.to)
      if (to <= from) continue
      const data = JSON.parse(row.data)
      const source = fold(data.source ?? '') || 'unknown'
      if (!res) {
        available.add(source)
        check(available.size <= 500, 422, 'Choose a shorter listening history range')
      }
      if (selection.source && source !== selection.source) continue
      const seconds = to - from
      const { id, title, authors } = book
      matches.push({
        id: row.id, bookId: id, bookFileId: data.bookFileId, title, authors, source, format: data.format,
        startedAt: data.startedAt, endedAt: data.endedAt, durationSeconds: row.seconds, seconds,
        progressDelta: data.progressDelta, endProgress: data.endProgress,
      })
      if (res) {
        check(matches.length <= 10000, 413, 'Narrow the selection before exporting')
        continue
      }
      const item = titles.get(id) ?? { id, title, authors, seconds: 0, sessionCount: 0 }
      item.seconds += seconds
      item.sessionCount++
      titles.set(id, item)
      totalSeconds += seconds
      sources.set(source, (sources.get(source) ?? 0) + seconds)
      for (const part of pieces(range.tz, from, to, hour)) {
        const index = Math.floor(part.wall / day)
        days[index - range.first].seconds += part.seconds
        hours[Math.floor((part.wall - index * day) / hour)].seconds += part.seconds
        weekdays[((index + 4) % 7 + 7) % 7].seconds += part.seconds
      }
    }
    if (selection.sort === 'oldest') matches.reverse()
    if (selection.sort === 'longest') matches.sort((a, b) => b.seconds - a.seconds)
    if (res) return download(res, query.get('format'), matches)
    let activeDays = 0
    let streak = 0
    let longestStreak = 0
    for (const item of days) {
      if (item.seconds) activeDays++
      streak = item.seconds ? streak + 1 : 0
      longestStreak = Math.max(streak, longestStreak)
    }
    const { page, pageSize } = selection
    const skip = (page - 1) * pageSize
    return {
      from: date(range.first), to: date(range.last), totalSeconds, activeDays, longestStreak,
      days, hours, weekdays, bookCount: titles.size,
      books: [...titles.values()].sort((a, b) => b.seconds - a.seconds || a.id - b.id).slice(0, 10),
      sources: [...sources].map(([source, seconds]) => ({ source, seconds })).sort((a, b) => b.seconds - a.seconds),
      availableSources: [...available].sort(),
      page, pageSize, total: matches.length, items: matches.slice(skip, skip + pageSize),
    }
  }
}

