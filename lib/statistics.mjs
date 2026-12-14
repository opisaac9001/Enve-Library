import { check, integer } from './common.mjs'
import { durations, genreComparison } from './activity-genres.mjs'

const minute = 60
const hour = 3600
const day = 86400
const maxSession = day
const maxBooks = 500
const maxSlices = 20
const measurements = new Set([
  'daily-reading',
  'reading-heatmap',
  'reading-source-distribution',
  'peak-hours',
  'favorite-days',
  'completion-timeline',
])

const mod = (value, size) => ((value % size) + size) % size
export const date = (index) => new Date(index * day * 1000).toISOString().slice(0, 10)

// offsetMinutes follows Date.getTimezoneOffset (UTC minus local); wall() maps epoch seconds to local wall-clock seconds.
function zone(query) {
  const offset = query.get('offsetMinutes')
  const name = query.get('timeZone')
  check(offset == null || name == null)
  if (name == null) {
    check(offset == null || /^-?\d{1,4}$/.test(offset))
    const minutes = integer(Number(offset ?? 0), -840, 840)
    return { wall: (time) => time - minutes * minute }
  }
  check(name.length <= 64)
  let format
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
  } catch {
    check(false, 400, 'Unknown time zone')
  }
  const boundaries = new Map()
  return {
    wall(time) {
      const known = boundaries.get(time)
      if (known !== undefined) return known
      const part = {}
      for (const { type, value } of format.formatToParts(time * 1000)) part[type] = Number(value)
      const wall = Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) / 1000
      if (wall % hour === 0) boundaries.set(time, wall)
      return wall
    },
  }
}

function crossing(tz, from, unit) {
  const start = Math.floor(tz.wall(from) / unit)
  let low = from
  let high = from + unit + 3 * hour
  if (Math.floor(tz.wall(high) / unit) <= start) return
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (Math.floor(tz.wall(middle) / unit) > start) high = middle
    else low = middle
  }
  return high
}

// Splits [start,end) at local multiples of unit, following DST shifts; pieces sum exactly to the interval.
export function* pieces(tz, start, end, unit) {
  for (let time = start; time < end; ) {
    const wall = tz.wall(time)
    let next = time + unit - mod(wall, unit)
    if (mod(tz.wall(next), unit) !== 0) next = crossing(tz, time, unit) ?? next
    next = Math.min(Math.max(next, time + 1), end)
    yield { wall, seconds: next - time }
    time = next
  }
}

function instant(tz, target, near) {
  const guess = target - (tz.wall(near) - near)
  if (tz.wall(guess) === target && tz.wall(guess - 1) < target) return guess
  // Some time zones skip midnight or observe it twice.
  let low = target - day
  let high = target + day
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (tz.wall(mid) < target) low = mid
    else high = mid
  }
  return high
}

function parse(query) {
  const raw = query.get('days') ?? '30'
  check(/^\d{1,4}$/.test(raw))
  const days = integer(Number(raw), 1, 3650)
  const given = query.getAll('libraryIds')
  check(given.length <= 50 && given.every((id) => /^\d{1,15}$/.test(id)))
  const libraries = given.length ? new Set(given.map((id) => integer(Number(id)))) : null
  return { days, libraries, tz: zone(query) }
}

export function activityWindow(query, now, endDate) {
  const { days, libraries, tz } = parse(query)
  const today = Math.floor(tz.wall(now) / day)
  let last = today
  if (endDate != null) {
    check(/^\d{4}-\d{2}-\d{2}$/.test(endDate))
    last = Date.parse(endDate) / (day * 1000)
    check(Number.isInteger(last) && last >= 0 && last <= today && date(last) === endDate)
  }
  const first = last - days + 1
  const from = instant(tz, first * day, now)
  const to = instant(tz, (last + 1) * day, now)
  return { days, libraries, tz, first, last, from, to }
}

export async function visibleActivityBooks(catalog, client, rows, libraries, status = 422) {
  const ids = [...new Set(rows.map(row => row.book))]
  check(ids.length <= maxBooks, status, 'Choose a shorter range or fewer libraries')
  const visible = new Map()
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50)
    for (const [id, book] of await catalog.batch(client, batch))
      if (batch.includes(id) && (!libraries || libraries.has(book.libraryId))) visible.set(id, book)
  }
  return visible
}

export function statistics(db, catalog) {
  const sessions = db.prepare(
    `SELECT book,started,seconds,first,json_extract(data,'$.source') source FROM active_time
     WHERE user=? AND started>=? AND started<? AND seconds>0 AND json_extract(data,'$.sessionType')=? LIMIT 100001`,
  )
  const hasFinishes = db.prepare("SELECT 1 FROM sqlite_master WHERE name='book_finishes'")
  const iso = (time) => new Date(time * 1000).toISOString()

  async function allowed(client, rows, libraries, listening = false) {
    if (!libraries && !listening) return () => true
    const visible = await visibleActivityBooks(catalog, client, rows, libraries, listening ? 422 : 400)
    return (book) => visible.has(book)
  }

  function slices(totals) {
    const sorted = [...totals].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    const top = sorted.slice(0, maxSlices)
    const rest = sorted.slice(maxSlices).reduce((sum, [, seconds]) => sum + seconds, 0)
    const merged = new Map(top)
    if (rest) merged.set('other', (merged.get('other') ?? 0) + rest)
    return [...merged].map(([bucket, readingSeconds]) => ({ bucket, readingSeconds }))
  }

  function finishes(user, from, to) {
    if (!hasFinishes.get()) return []
    const rows = db.prepare('SELECT book,finishedAt FROM book_finishes WHERE user=? AND finishedAt>=? AND finishedAt<? LIMIT 100001')
      .all(user, iso(from), iso(to))
    check(rows.length <= 100000, 422, 'Choose a shorter statistics range')
    return rows
  }

  function timeline(rows, keep, tz, first, last) {
    const months = new Map()
    for (let index = first; index <= last; index++) months.set(date(index).slice(0, 7), 0)
    let totalFinishes = 0
    for (const row of rows) {
      if (!keep(row.book)) continue
      const month = date(Math.floor(tz.wall(Date.parse(row.finishedAt) / 1000) / day)).slice(0, 7)
      months.set(month, months.get(month) + 1)
      totalFinishes++
    }
    return { months: [...months].map(([month, finishCount]) => ({ month, finishCount })), totalFinishes }
  }

  async function read(client, measurement, query, sessionType = 'read', now = Math.floor(Date.now() / 1000)) {
    check(measurements.has(measurement), 404, 'Unknown statistic')
    const { days, libraries, tz, first, last: today, from, to } = activityWindow(query, now)

    if (measurement === 'completion-timeline') {
      const rows = finishes(client.user, from, to)
      const keep = await allowed(client, rows, libraries)
      return timeline(rows, keep, tz, first, today)
    }

    const rows = sessions.all(client.user, iso(from - maxSession), iso(to), sessionType)
    check(rows.length <= 100000, 422, 'Choose a shorter statistics range')
    const keep = await allowed(client, rows, libraries, sessionType === 'listen')
    const unit = measurement === 'peak-hours' ? hour : day
    const buckets = new Map()
    const daily = Array.from({ length: days }, () => ({ readingSeconds: 0, eventCount: 0 }))
    const sources = new Map()
    let total = 0
    let events = 0
    for (const row of rows) {
      if (!keep(row.book)) continue
      const start = Math.floor(Date.parse(row.started) / 1000)
      const end = start + Math.min(row.seconds, maxSession)
      const source = row.source?.trim().toLowerCase() || 'unknown'
      const index = Math.floor(tz.wall(start) / day) - first
      if (row.first && index >= 0 && index < days) {
        daily[index].eventCount++
        events++
      }
      for (const piece of pieces(tz, Math.max(start, from), Math.min(end, to), unit)) {
        total += piece.seconds
        sources.set(source, (sources.get(source) ?? 0) + piece.seconds)
        const key =
          measurement === 'peak-hours'
            ? Math.floor(mod(piece.wall, day) / hour)
            : measurement === 'favorite-days'
              ? mod(Math.floor(piece.wall / day) + 4, 7)
              : Math.floor(piece.wall / day) - first
        if (measurement === 'daily-reading' || measurement === 'reading-heatmap') {
          if (daily[key]) daily[key].readingSeconds += piece.seconds
        } else {
          buckets.set(key, (buckets.get(key) ?? 0) + piece.seconds)
        }
      }
    }

    if (measurement === 'reading-source-distribution')
      return { totalSeconds: total, slices: slices(sources) }
    if (measurement === 'peak-hours')
      return { hours: Array.from({ length: 24 }, (_, hour) => ({ hour, readingSeconds: buckets.get(hour) ?? 0 })) }
    if (measurement === 'favorite-days')
      return {
        days: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          readingSeconds: buckets.get(dayOfWeek) ?? 0,
        })),
      }
    return {
      from: date(first),
      to: date(today),
      days: daily.map((item, index) => ({ date: date(first + index), ...item })),
      totalSeconds: total,
      eventCount: events,
      sources: slices(sources),
    }
  }

  async function overview(client, query, compare = false) {
    if (compare) {
      for (const key of query.keys()) {
        check(['days', 'timeZone', 'offsetMinutes', 'libraryIds'].includes(key))
        check(key === 'libraryIds' || query.getAll(key).length === 1)
      }
    }
    const now = Math.floor(Date.now() / 1000)
    const { days, libraries, tz, first, last, from, to } = activityWindow(query, now)
    check(!compare || days <= 365, 400, 'Compare up to 365 days')
    const startDay = compare ? first - days : first
    const startTime = compare ? instant(tz, startDay * day, now) : from
    const rows = []
    for (const type of ['read', 'listen']) {
      const spans = sessions.all(client.user, iso(startTime - maxSession), iso(to), type)
      check(spans.length <= 100000, 422, 'Choose a shorter statistics range')
      for (const span of spans) {
        const start = Math.floor(Date.parse(span.started) / 1000)
        const end = Math.min(start + Math.min(span.seconds, maxSession), to)
        if (end > startTime) rows.push({ book: span.book, start, end, first: span.first, type })
      }
    }

    const completed = compare ? finishes(client.user, from, to) : []
    const visible = await visibleActivityBooks(catalog, client, rows.concat(completed), libraries)
    const hours = compare ? Array.from({ length: 24 }, (_, hour) => ({ hour, ...durations() })) : []
    const daily = Array.from({ length: last - startDay + 1 }, (_, index) => ({ date: date(startDay + index), ...durations() }))
    const totals = new Map()
    let readingSessions = 0, listeningSessions = 0
    for (const row of rows) {
      if (!visible.has(row.book)) continue
      const reading = row.type === 'read'
      const field = reading ? 'readingSeconds' : 'listeningSeconds'
      if (row.first && row.start >= from) {
        if (reading) readingSessions++
        else listeningSessions++
      }
      if (compare && !totals.has(row.book)) totals.set(row.book, { current: durations(), previous: durations() })
      const unit = compare && row.end > from ? hour : day
      for (const part of pieces(tz, Math.max(startTime, row.start), row.end, unit)) {
        const index = Math.floor(part.wall / day)
        daily[index - startDay][field] += part.seconds
        if (compare && index >= first) hours[Math.floor(mod(part.wall, day) / hour)][field] += part.seconds
        if (compare) totals.get(row.book)[index < first ? 'previous' : 'current'][field] += part.seconds
      }
    }

    function summarize(entries) {
      const values = { from: entries[0].date, to: entries.at(-1).date, ...durations(), activeDays: 0 }
      for (const entry of entries) {
        values.readingSeconds += entry.readingSeconds
        values.listeningSeconds += entry.listeningSeconds
        if (entry.readingSeconds || entry.listeningSeconds) values.activeDays++
      }
      return values
    }
    const currentDays = daily.slice(-days)
    const current = summarize(currentDays)
    if (compare) return { current, previous: summarize(daily.slice(0, days)), days: currentDays,
      hours, ...timeline(completed, book => visible.has(book), tz, first, last), genres: genreComparison(totals, visible) }
    return { from: current.from, to: current.to, readingSeconds: current.readingSeconds, listeningSeconds: current.listeningSeconds,
      readingSessions, listeningSessions, days: currentDays }
  }

  async function week(client, query) {
    const params = new URLSearchParams(query)
    params.set('days', '7')
    const result = await read(client, 'daily-reading', params, 'listen')
    return { days: result.days.map(({ date, readingSeconds }) => ({ date, seconds: readingSeconds })) }
  }

  return { read, overview, week }
}
