import { check, integer, timestamp } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

export function activity(db, catalog) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity(
    id INTEGER PRIMARY KEY,user INTEGER,book INTEGER,session TEXT,started TEXT,seconds INTEGER,data TEXT,
    UNIQUE(user,session)
  ); CREATE INDEX IF NOT EXISTS history ON activity(user,book,started DESC)`)
  db.exec('CREATE INDEX IF NOT EXISTS listening_week ON activity(user,started)')
  async function log(client, fileId, body) {
    const [{ book, file }] = await catalog.byFiles(client, [fileId])
    const startedAt = timestamp(body.startedAt),
      endedAt = timestamp(body.endedAt)
    const durationSeconds = integer(body.durationSeconds, 0)
    check(startedAt <= endedAt && durationSeconds <= (Date.parse(endedAt) - Date.parse(startedAt)) / 1000 + 2)
    const id = text(body.sessionId, 150)
    const source = text(body.source, 100, false)
    const sessionType = body.sessionType ?? (file.kind === 'AUDIOBOOK' ? 'listen' : 'read')
    check(['listen', 'read'].includes(sessionType))
    const { progressDelta, endProgress } = body
    for (const value of [progressDelta, endProgress]) check(value == null || Number.isFinite(value))
    const row = db.prepare('SELECT * FROM activity WHERE user=? AND session=?').get(client.user, id)
    if (row) {
      const saved = JSON.parse(row.data)
      check(
        row.book === book.id &&
          row.started === startedAt &&
          saved.source === source &&
          saved.sessionType === sessionType,
        409,
      )
      if (durationSeconds <= row.seconds) return
    }
    const data = {
      bookFileId: fileId,
      format: file.format,
      source,
      sessionType,
      startedAt,
      endedAt,
      durationSeconds,
      progressDelta,
      endProgress,
    }
    db.prepare(
      `INSERT INTO activity(user,book,session,started,seconds,data) VALUES(?,?,?,?,?,?)
      ON CONFLICT(user,session) DO UPDATE SET seconds=excluded.seconds,data=excluded.data`,
    ).run(client.user, book.id, id, startedAt, durationSeconds, JSON.stringify(data))
  }
  async function history(client, id, query) {
    await catalog.detail(client, id)
    const page = integer(+(query.get('page') ?? 1))
    const pageSize = integer(+(query.get('pageSize') ?? 100), 1, 200)
    const order = query.get('sortDir') === 'asc' ? 'ASC' : 'DESC'
    const { total } = db
      .prepare('SELECT count(*) total FROM activity WHERE user=? AND book=?')
      .get(client.user, id)
    const items = db
      .prepare(
        'SELECT id,data FROM activity WHERE user=? AND book=? ORDER BY started ' +
          order +
          ',id LIMIT ? OFFSET ?',
      )
      .all(client.user, id, pageSize, (page - 1) * pageSize)
      .map((row) => ({ id: row.id, ...JSON.parse(row.data) }))
    return { page, pageSize, items, total }
  }
  function week(client, query) {
    const offset = integer(+(query.get('offsetMinutes') ?? 0), -840, 840)
    const day = 86400000
    const today = Math.floor((Date.now() - offset * 60000) / day) * day
    const days = Array.from({ length: 7 }, (_, i) => ({
      date: new Date(today - (6 - i) * day).toISOString().slice(0, 10),
      seconds: 0,
    }))
    const start = new Date(today - 6 * day + offset * 60000).toISOString()
    const rows = db
      .prepare(
        `SELECT date(started,?) date,sum(seconds) seconds FROM activity
      WHERE user=? AND started>=? AND json_extract(data,'$.sessionType')='listen' GROUP BY 1`,
      )
      .all(-offset + ' minutes', client.user, start)
    for (const item of days) item.seconds = rows.find((row) => row.date === item.date)?.seconds ?? 0
    return { days }
  }
  return { log, history, week }
}
