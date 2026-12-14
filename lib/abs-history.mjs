import { check, digest, integer } from './common.mjs'
import { protocol } from './abs-auth.mjs'

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const maximumBytes = 16 * 1024 * 1024
const maximumDays = 36600
const maximumItems = 20000
const recent = 10

const scope = `FROM activity a JOIN catalog_books b ON b.id=a.book
  WHERE a.user=$user AND a.seconds>0 AND json_extract(a.data,'$.sessionType')='listen'
  AND b.type='AUDIOBOOK' AND b.library IN (SELECT value FROM json_each($libraries))`
const fields = `EXISTS(SELECT 1 FROM abs_covers WHERE book=a.book) hasCover,a.id,a.session,a.book,a.started,a.seconds,b.library,
  json_extract(a.data,'$.transcode') transcode,json_extract(a.data,'$.offline') offline,json_extract(a.data,'$.endedAt') ended,json_extract(a.data,'$.endProgress') endProgress,
  json_extract(a.data,'$.progressDelta') progressDelta,json_extract(a.data,'$.startTime') startTime,
  json_extract(a.data,'$.currentTime') currentTime,json_extract(a.data,'$.duration') duration`

const seconds = value => Number.isFinite(value) && value >= 0 ? value : null
const percent = value => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null

export function absHistory(db, native, catalog) {
  const cache = new Map()
  const statement = sql => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql)

  function libraries(client) {
    const account = native.account(client.user)
    check(account, 401)
    return JSON.stringify(account.assignedLibraries.map(library => library.id))
  }

  function metadata(ids) {
    const rows = statement('SELECT id,metadata,info FROM catalog_books WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify([...new Set(ids)]))
    return new Map(rows.map(row => [row.id, catalog.historyMetadata(row)]))
  }

  function budget() {
    let left = maximumBytes
    return value => {
      left -= Buffer.byteLength(JSON.stringify(value))
      check(left >= 0, 413, 'Request smaller pages of listening history.')
      return value
    }
  }

  function session(client, row, { metadata, duration: length }) {
    const started = new Date(row.started)
    const duration = seconds(row.duration) ?? length
    const end = percent(row.endProgress)
    const currentTime = seconds(row.currentTime) ?? (end == null ? 0 : end * duration / 100)
    const begin = end == null || !Number.isFinite(row.progressDelta) ? null : percent(end - row.progressDelta)
    const startTime = seconds(row.startTime) ?? (begin == null ? currentTime : begin * duration / 100)
    return {
      id: digest(JSON.stringify([client.user, row.book, row.session, row.started])),
      userId: String(client.user), libraryId: String(row.library),
      libraryItemId: String(row.book), bookId: String(row.book), episodeId: null, mediaType: 'book',
      mediaMetadata: metadata, displayTitle: metadata.title ?? '', displayAuthor: metadata.authorName ?? null,
      coverPath: row.hasCover ? `/api/items/${row.book}/cover` : null, duration, playMethod: row.offline ? 3 : row.transcode ? 2 : 0, mediaPlayer: null, deviceInfo: {}, serverVersion: protocol,
      date: started.toISOString().slice(0, 10), dayOfWeek: weekdays[started.getUTCDay()],
      timeListening: row.seconds, startTime, currentTime,
      startedAt: started.getTime(), updatedAt: Date.parse(row.ended ?? row.started), chapters: [],
    }
  }

  function sessions(client, args, where, limit, offset, spend) {
    const rows = statement(`SELECT ${fields} ${scope}${where} ORDER BY a.started DESC,a.id DESC LIMIT $limit OFFSET $offset`)
      .all({ ...args, $limit: limit, $offset: offset })
    const books = metadata(rows.map(row => row.book))
    return rows.filter(row => books.has(row.book)).map(row => spend(session(client, row, books.get(row.book))))
  }

  function list(client, query, bookId) {
    const args = { $user: client.user, $libraries: libraries(client) }
    let where = ''
    if (bookId !== undefined) {
      check(Number.isSafeInteger(bookId) && bookId > 0, 404)
      const visible = statement(`SELECT 1 FROM catalog_books b WHERE b.id=$book AND b.type='AUDIOBOOK'
        AND b.library IN (SELECT value FROM json_each($libraries))`).get({ $book: bookId, $libraries: args.$libraries })
      check(visible, 404)
      args.$book = bookId
      where = ' AND a.book=$book'
    }
    const itemsPerPage = integer(+(query.get('itemsPerPage') ?? 10), 1, 200)
    const page = integer(+(query.get('page') ?? 0), 0, Math.floor(1000000 / itemsPerPage))
    const { total } = statement(`SELECT count(*) total ${scope}${where}`).get(args)
    return {
      total, numPages: Math.ceil(total / itemsPerPage), page, itemsPerPage,
      sessions: sessions(client, args, where, itemsPerPage, page * itemsPerPage, budget()),
    }
  }

  function stats(client) {
    const args = { $user: client.user, $libraries: libraries(client) }
    const today = new Date().toISOString().slice(0, 10)
    const spend = budget()
    const totals = statement(`SELECT total(a.seconds) totalTime,
      total(CASE WHEN date(a.started)=$today THEN a.seconds END) today ${scope}`).get({ ...args, $today: today })
    const days = statement(`SELECT date(a.started) day,total(a.seconds) seconds ${scope}
      GROUP BY day ORDER BY day DESC LIMIT ${maximumDays + 1}`).all(args)
    const dayOfWeek = statement(`SELECT CAST(strftime('%w',a.started) AS INTEGER) day,total(a.seconds) seconds ${scope}
      GROUP BY day ORDER BY day`).all(args)
    const items = statement(`SELECT a.book,total(a.seconds) seconds,max(json_extract(a.data,'$.endedAt')) last ${scope}
      GROUP BY a.book ORDER BY last DESC,a.book DESC LIMIT ${maximumItems + 1}`).all(args)
    check(items.length <= maximumItems && days.length <= maximumDays, 413, 'Use paged listening history for this account.')
    const summaries = {}
    for (let at = 0; at < items.length; at += 50) {
      const batch = items.slice(at, at + 50)
      const books = metadata(batch.map(item => item.book))
      for (const item of batch) {
        const id = String(item.book)
        const mediaMetadata = books.get(item.book).metadata
        summaries[id] = spend({ id, timeListening: item.seconds, mediaMetadata, lastUpdate: Date.parse(item.last) })
      }
    }
    return {
      totalTime: totals.totalTime,
      items: summaries,
      days: Object.fromEntries(days.map(row => [row.day, row.seconds])),
      dayOfWeek: Object.fromEntries(dayOfWeek.map(row => [weekdays[row.day], row.seconds])),
      today: totals.today,
      recentSessions: sessions(client, args, '', recent, 0, spend),
    }
  }

  return { list, stats }
}
