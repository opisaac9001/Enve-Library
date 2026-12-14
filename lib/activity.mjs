import { check, integer, timestamp } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

export function listeningOffsets({ startTime, currentTime, duration }) {
  if (!Number.isFinite(duration) || duration <= 0 || duration * 1000 > Number.MAX_SAFE_INTEGER) return
  const valid = value => Number.isFinite(value) && value >= 0 && value <= duration
  if (!valid(startTime) && !valid(currentTime)) return
  return { duration, ...(valid(startTime) && { startTime }), ...(valid(currentTime) && { currentTime }) }
}

export function activity(db, catalog) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity(
    id INTEGER PRIMARY KEY,user INTEGER,book INTEGER,session TEXT,started TEXT,seconds INTEGER,data TEXT,
    UNIQUE(user,session)
  ); CREATE INDEX IF NOT EXISTS history ON activity(user,book,started DESC)`)
  db.exec('CREATE INDEX IF NOT EXISTS listening_week ON activity(user,started)')
  db.exec(`CREATE TABLE IF NOT EXISTS activity_spans(
    entry INTEGER REFERENCES activity(id) ON DELETE CASCADE, started TEXT, seconds INTEGER,
    PRIMARY KEY(entry,started)
  );
  CREATE INDEX IF NOT EXISTS span_time ON activity_spans(started);
  CREATE VIEW IF NOT EXISTS active_time AS
    SELECT user,book,started,seconds,data,1 first FROM activity a
    WHERE NOT EXISTS (SELECT 1 FROM activity_spans s WHERE s.entry=a.id)
    UNION ALL
    SELECT a.user,a.book,s.started,s.seconds,a.data,s.started=a.started
    FROM activity_spans s JOIN activity a ON s.entry=a.id`)
  async function log(client, fileId, body) {
    const [{ book, file }] = await catalog.byFiles(client, [fileId])
    record(client, book, file, body)
  }
  function record(client, book, file, body, spans, playback) {
    const startedAt = timestamp(body.startedAt),
      endedAt = timestamp(body.endedAt)
    const durationSeconds = integer(body.durationSeconds, 0)
    check(startedAt <= endedAt && durationSeconds <= (Date.parse(endedAt) - Date.parse(startedAt)) / 1000 + 2)
    const id = text(body.sessionId, 150)
    check(spans || !/^koreader-[a-f0-9]{64}$/.test(id))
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
      if (!spans && durationSeconds <= row.seconds) return
    }
    const data = {
      bookFileId: file.id,
      format: file.format,
      source,
      sessionType,
      startedAt,
      endedAt,
      durationSeconds,
      progressDelta,
      endProgress,
      ...playback,
    }
    const entry = db.prepare(
      `INSERT INTO activity(user,book,session,started,seconds,data) VALUES(?,?,?,?,?,?)
      ON CONFLICT(user,session) DO UPDATE SET seconds=excluded.seconds,data=excluded.data RETURNING id`,
    ).get(client.user, book.id, id, startedAt, durationSeconds, JSON.stringify(data))
    if (spans) {
      db.prepare('DELETE FROM activity_spans WHERE entry=?').run(entry.id)
      const insert = db.prepare('INSERT INTO activity_spans VALUES(?,?,?)')
      for (const [start, end] of spans) {
        for (let at = start; at < end; at += 86400)
          insert.run(entry.id, new Date(at * 1000).toISOString(), Math.min(86400, end - at))
      }
    }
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
  const forExport = db.prepare(`
    SELECT id,book,data FROM activity
    WHERE user=? AND book IN (SELECT value FROM json_each(?))
    ORDER BY book,started,id LIMIT ?`)

  function exportSessions(user, ids, limit) {
    return forExport.all(user, JSON.stringify(ids), limit)
      .map(({ id, book, data }) => ({ book, session: { id, ...JSON.parse(data) } }))
  }

  return { log, record, history, exportSessions }
}
