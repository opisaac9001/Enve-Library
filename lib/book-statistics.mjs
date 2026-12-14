import { check, integer } from './common.mjs'
import { editionIndex } from './editions.mjs'

const minute = 60
const day = 86400
const maxSession = day
const maxBooks = 500
const maxTracked = 10000
const maxRows = 100000
const maxSlices = 20
const thresholds = [25, 50, 75, 100]
const latencyDays = [0, 1, 7, 14, 30, 60, 90, 180, 365]
const measurements = new Set(['summary', 'progress-funnel', 'completion-latency', 'genre-reading-time'])
const startedStatuses = new Set(['reading', 'rereading', 'on_hold', 'read', 'skimmed', 'abandoned'])
const closedStatuses = new Set(['read', 'skimmed', 'abandoned'])

const date = (index) => new Date(index * day * 1000).toISOString().slice(0, 10)
const iso = (time) => new Date(time * 1000).toISOString()
const clamp = (value) => (Number.isFinite(value) ? Math.min(Math.max(value, 0), 100) : null)

// Same contract as statistics.mjs: offsetMinutes follows Date.getTimezoneOffset, or an IANA timeZone.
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
  return {
    wall(time) {
      const part = {}
      for (const { type, value } of format.formatToParts(time * 1000)) part[type] = Number(value)
      return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) / 1000
    },
  }
}

function instant(tz, target, near) {
  let time = target - (tz.wall(near) - near)
  for (let i = 0; i < 3; i++) time -= tz.wall(time) - target
  return time
}

function parse(query) {
  const raw = query.get('days') ?? '30'
  check(/^\d{1,4}$/.test(raw))
  const days = integer(Number(raw), 1, 3650)
  const given = query.getAll('libraryIds')
  check(given.length <= 50 && given.every((id) => /^\d{1,15}$/.test(id)))
  const libraries = given.length ? new Set(given.map((id) => integer(Number(id)))) : null
  const compare = query.get('comparePrevious')
  check(compare == null || compare === 'true' || compare === 'false')
  return { days, libraries, tz: zone(query), compare: compare === 'true' }
}

function window(tz, days, now, back = 0) {
  const last = Math.floor(tz.wall(now) / day) - back * days
  const first = last - days + 1
  const from = instant(tz, first * day, now)
  const to = instant(tz, (last + 1) * day, now)
  return { first: date(first), last: date(last), from: iso(from), to: iso(to), start: from, end: to }
}

// Splits each book's timeline into reads: a read opens on the first session or positive position after the
// previous finish and closes at a recorded finish, or when progress drops below 100 after reaching it.
function reads(rows) {
  const done = []
  const finishes = []
  let book
  let open = null
  const close = () => {
    if (open) done.push(open)
    open = null
  }
  for (const row of rows) {
    if (row.book !== book) {
      close()
      book = row.book
    }
    if (row.finish) {
      finishes.push({ book, at: row.at, start: open?.start ?? null })
      if (open) for (const t of thresholds) open.reached[t] ??= row.at
      close()
      continue
    }
    const percent = clamp(row.percent)
    if (open?.reached[100] && percent != null && percent < 100) close()
    if (!open) {
      if (!(percent > 0 || row.seconds > 0) || (percent >= 100 && !(row.delta > 0))) continue
      open = { book, start: row.start, reached: {} }
    }
    for (const t of thresholds) if (percent >= t) open.reached[t] ??= row.at
  }
  close()
  return { done, finishes }
}

function funnel(list, range, work) {
  const stages = [new Set(), new Set(), new Set(), new Set(), new Set()]
  for (const read of list) {
    if (read.start < range.from || read.start >= range.to) continue
    const id = work(read.book)
    stages[0].add(id)
    thresholds.forEach((t, i) => {
      if (read.reached[t] && read.reached[t] < range.to) stages[i + 1].add(id)
    })
  }
  const [started, reached25, reached50, reached75, completed] = stages.map((set) => set.size)
  return { from: range.first, to: range.last, started, reached25, reached50, reached75, completed }
}

export function bookStatistics(db, catalog) {
  const work = editionIndex(db)
  const books = '(SELECT value FROM json_each(:books))'
  const tracked = db.prepare(
    `SELECT book,max(percent) percent,max(status) status,max(finished) finished,max(active) active FROM (
      SELECT book,max(json_extract(data,'$.percentage')) percent,NULL status,0 finished,0 active FROM progress
        WHERE user=:user AND json_extract(data,'$.updatedAt') IS NOT NULL GROUP BY book
      UNION ALL SELECT book,json_extract(state,'$.percentage'),NULL,0,0 FROM playback
        WHERE user=:user AND json_extract(state,'$.resetAt') IS NULL
      UNION ALL SELECT book,NULL,status,status='read',0 FROM reader_state WHERE user=:user AND status IS NOT NULL
      UNION ALL SELECT DISTINCT book,NULL,NULL,1,0 FROM book_finishes WHERE user=:user
      UNION ALL SELECT DISTINCT book,NULL,NULL,0,1 FROM activity WHERE user=:user AND seconds>0
    ) GROUP BY book LIMIT ${maxTracked + 1}`,
  )
  const opened = db.prepare(
    `SELECT book FROM activity WHERE user=:user AND started>=:from AND started<:to
       AND (seconds>0 OR json_extract(data,'$.endProgress')>0)
     UNION SELECT book FROM progress WHERE user=:user AND updated>=:from AND updated<:to
       AND json_extract(data,'$.updatedAt') IS NOT NULL AND json_extract(data,'$.percentage')>0
     UNION SELECT book FROM playback WHERE user=:user AND updated>=:from AND updated<:to
       AND json_extract(state,'$.percentage')>0
     LIMIT ${maxTracked + 1}`,
  )
  const finished = db.prepare(
    `SELECT DISTINCT book FROM book_finishes WHERE user=:user AND finishedAt>=:from AND finishedAt<:to
     LIMIT ${maxTracked + 1}`,
  )
  const timeline = db.prepare(
    `SELECT book,started start,json_extract(data,'$.endedAt') at,seconds,json_extract(data,'$.endProgress') percent,
       json_extract(data,'$.progressDelta') delta,0 finish FROM activity
       WHERE user=:user AND book IN ${books} AND started<:to AND (seconds>0 OR json_extract(data,'$.endProgress')>0)
     UNION ALL SELECT book,updated,updated,0,json_extract(data,'$.percentage'),NULL,0 FROM progress
       WHERE user=:user AND book IN ${books} AND updated<:to AND json_extract(data,'$.updatedAt') IS NOT NULL
     UNION ALL SELECT book,updated,updated,0,json_extract(state,'$.percentage'),NULL,0 FROM playback
       WHERE user=:user AND book IN ${books} AND updated<:to AND json_extract(state,'$.resetAt') IS NULL
     UNION ALL SELECT book,finishedAt,finishedAt,0,NULL,NULL,1 FROM book_finishes
       WHERE user=:user AND book IN ${books} AND finishedAt<:to
     ORDER BY book,at,finish LIMIT ${maxRows + 1}`,
  )
  const sessions = db.prepare(
    `SELECT book,started,seconds FROM active_time WHERE user=:user AND started>=:from AND started<:to AND seconds>0
       AND json_extract(data,'$.sessionType')='read' LIMIT ${maxRows + 1}`,
  )

  async function visible(client, ids, libraries, cards = false) {
    if (!libraries && !cards) return null
    check(ids.length <= maxBooks, 400, 'Choose a shorter range or fewer libraries')
    const kept = new Map()
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50)
      for (const [id, book] of await catalog.batch(client, batch))
        if (batch.includes(id) && (!libraries || libraries.has(book.libraryId))) kept.set(id, book)
    }
    return kept
  }

  async function history(client, candidates, libraries, to) {
    check(candidates.length <= maxTracked, 422, 'Choose a shorter statistics range')
    const ids = candidates.map((row) => row.book)
    const kept = await visible(client, ids, libraries)
    const scoped = kept ? ids.filter((id) => kept.has(id)) : ids
    if (!scoped.length) return reads([])
    const rows = timeline.all({ user: client.user, books: JSON.stringify(scoped), to })
    check(rows.length <= maxRows, 422, 'Choose a shorter statistics range')
    return reads(rows)
  }

  async function summary(client, libraries) {
    const rows = tracked.all({ user: client.user })
    check(rows.length <= maxTracked, 422, 'Too many tracked books to summarize')
    const kept = await visible(
      client,
      rows.map((row) => row.book),
      libraries,
    )
    const result = { trackedBooks: 0, startedBooks: 0, inProgressBooks: 0, completedBooks: 0 }
    const works = new Map()
    for (const row of rows) {
      if (kept && !kept.has(row.book)) continue
      const id = work(row.book)
      if (!works.has(id)) works.set(id, { started: false, current: false, complete: false, percent: 0 })
      const title = works.get(id)
      const percent = clamp(row.percent) ?? 0
      const complete = !!row.finished || percent >= 100
      if (!(percent > 0 || row.active || complete || startedStatuses.has(row.status))) continue
      title.started = true
      const current =
        percent < 100 &&
        !closedStatuses.has(row.status) &&
        (!complete || row.status === 'reading' || row.status === 'rereading')
      title.current ||= current
      title.complete ||= complete
      title.percent = Math.max(title.percent, complete && !current ? 100 : percent)
    }
    result.trackedBooks = works.size
    let sum = 0
    for (const title of works.values()) {
      if (title.started) result.startedBooks++
      if (title.current) result.inProgressBooks++
      if (title.complete) result.completedBooks++
      sum += title.percent
    }
    return {
      ...result,
      meanProgressPercent: result.startedBooks ? Math.round((sum / result.startedBooks) * 10) / 10 : null,
    }
  }

  async function latency(client, range, libraries) {
    const candidates = finished.all({ user: client.user, from: range.from, to: range.to })
    const { finishes } = await history(client, candidates, libraries, range.to)
    const events = finishes.filter((item) => item.at >= range.from && item.at < range.to)
    const seconds = events
      .filter((item) => item.start)
      .map((item) => Math.round((Date.parse(item.at) - Date.parse(item.start)) / 1000))
      .sort((a, b) => a - b)
    const rank = (q) => (seconds.length ? seconds[Math.ceil(q * seconds.length) - 1] : null)
    const histogram = latencyDays.map((minDays, i) => ({ minDays, maxDays: latencyDays[i + 1] ?? null, count: 0 }))
    for (const value of seconds) histogram.findLast((bucket) => value >= bucket.minDays * day).count++
    return {
      from: range.first,
      to: range.last,
      finishEvents: events.length,
      matchedFinishes: seconds.length,
      unmatchedFinishes: events.length - seconds.length,
      medianSeconds: rank(0.5),
      p90Seconds: rank(0.9),
      histogram,
    }
  }

  async function genres(client, range, libraries) {
    const rows = sessions.all({ user: client.user, from: iso(range.start - maxSession), to: range.to })
    check(rows.length <= maxRows, 422, 'Choose a shorter statistics range')
    const perBook = new Map()
    for (const row of rows) {
      const start = Math.floor(Date.parse(row.started) / 1000)
      const seconds = Math.min(start + Math.min(row.seconds, maxSession), range.end) - Math.max(start, range.start)
      if (seconds > 0) perBook.set(row.book, (perBook.get(row.book) ?? 0) + seconds)
    }
    const cards = await visible(client, [...perBook.keys()], libraries, true)
    const buckets = new Map()
    let total = 0
    for (const [id, seconds] of perBook) {
      const card = cards.get(id)
      if (!card) continue
      total += seconds
      const names = new Set()
      for (const name of card.genres ?? [])
        if (typeof name === 'string' && name.trim()) names.add(name.trim().toLowerCase())
      if (!names.size) names.add('unknown')
      for (const genre of names) {
        const bucket = buckets.get(genre) ?? { genre, seconds: 0, books: new Set() }
        bucket.seconds += seconds / names.size
        bucket.books.add(work(id))
        buckets.set(genre, bucket)
      }
    }
    const sorted = [...buckets.values()].sort((a, b) => b.seconds - a.seconds || (a.genre < b.genre ? -1 : 1))
    const slices = sorted.slice(0, maxSlices)
    const rest = sorted.slice(maxSlices)
    if (rest.length)
      slices.push({
        genre: 'other',
        seconds: rest.reduce((sum, bucket) => sum + bucket.seconds, 0),
        books: new Set(rest.flatMap((bucket) => [...bucket.books])),
      })
    return {
      from: range.first,
      to: range.last,
      totalSeconds: total,
      genres: slices.map((bucket) => ({
        genre: bucket.genre,
        readingSeconds: Math.round(bucket.seconds),
        bookCount: bucket.books.size,
      })),
    }
  }

  async function read(client, measurement, query) {
    check(measurements.has(measurement), 404, 'Unknown statistic')
    const { days, libraries, tz, compare } = parse(query)
    if (measurement === 'summary') return summary(client, libraries)
    const now = Math.floor(Date.now() / 1000)
    const range = window(tz, days, now)
    if (measurement === 'completion-latency') return latency(client, range, libraries)
    if (measurement === 'genre-reading-time') return genres(client, range, libraries)
    const previous = compare ? window(tz, days, now, 1) : null
    const from = previous?.from ?? range.from
    const candidates = opened.all({ user: client.user, from, to: range.to })
    const { done } = await history(client, candidates, libraries, range.to)
    const result = funnel(done, range, work)
    if (previous) result.previous = funnel(done, previous, work)
    return result
  }

  return { read }
}
