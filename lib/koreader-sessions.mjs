import { check, digest, integer, transaction } from './common.mjs'

const idle = 30 * 60
const iso = seconds => new Date(seconds * 1000).toISOString()
const percent = event => Math.round(event.page / event.total * 10000) / 100

function combine(windows) {
  const merged = []
  for (const [start, end] of windows.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && start <= last[1] + idle) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

export function koreaderSessions(db, resolve, activity, updates) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS koreader_pages(
      user INTEGER, version TEXT, started INTEGER, page INTEGER, total INTEGER, duration INTEGER,
      PRIMARY KEY(user,version,started,page)
    );
    CREATE TABLE IF NOT EXISTS koreader_clusters(
      user INTEGER, version TEXT, started INTEGER, ended INTEGER, session TEXT,
      PRIMARY KEY(user,version,started)
    );
    CREATE INDEX IF NOT EXISTS koreader_cluster_end ON koreader_clusters(user,version,ended);
  `)
  const latest = db.prepare('SELECT max(started) AS latest FROM koreader_pages WHERE user=? AND version=?')
  const save = db.prepare(`INSERT INTO koreader_pages VALUES(?,?,?,?,?,?)
    ON CONFLICT(user,version,started,page) DO UPDATE SET duration=excluded.duration,total=excluded.total
    WHERE excluded.duration>koreader_pages.duration`)
  const nearby = db.prepare(`SELECT started,ended,session FROM koreader_clusters
    WHERE user=? AND version=? AND ended>=? AND started<=? LIMIT 1001`)
  const select = db.prepare(`SELECT started,page,total,duration FROM koreader_pages
    WHERE user=? AND version=? AND started BETWEEN ? AND ? ORDER BY started,page LIMIT 50001`)
  const clear = db.prepare('DELETE FROM koreader_clusters WHERE user=? AND version=? AND started=?')
  const remove = db.prepare('DELETE FROM activity WHERE user=? AND session=?')
  const cluster = db.prepare('INSERT INTO koreader_clusters VALUES(?,?,?,?,?)')
  const authorized = db.prepare("SELECT user FROM device_keys WHERE id=? AND kind='koreader' AND expires>?")

  return async function sync(client, document, body) {
    check(body && typeof body === 'object' && Object.keys(body).length === 1)
    const { book, file } = await resolve(client, document)
    check(authorized.get(client.syncKey, Date.now())?.user === client.user, 401)
    const scope = [client.user, file.version]
    const last = () => latest.get(...scope).latest ?? 0
    if (body.hello === true) return { scope: digest(JSON.stringify(scope)), latest: last() }
    check(Array.isArray(body.events) && body.events.length > 0 && body.events.length <= 200)
    const now = Math.floor(Date.now() / 1000)
    const dirty = []
    const changed = transaction(db, () => {
      for (const event of body.events) {
        const total = integer(event?.totalPages, 1, 10000000)
        const page = integer(event.page, 1, total)
        const duration = integer(event.duration, 1, 86400)
        const start = integer(event.started, 1, now + 300 - duration)
        if (save.run(...scope, start, page, total, duration).changes) dirty.push([start, start + duration])
      }
      if (!dirty.length) return 0
      const prior = new Map()
      for (const [start, end] of combine(dirty)) {
        const matches = nearby.all(...scope, start - idle, end + idle)
        check(matches.length <= 1000, 413)
        for (const row of matches) prior.set(row.started, row)
      }
      const windows = combine([...dirty, ...Array.from(prior.values(), item => [item.started, item.ended])])
      const retained = new Set(windows.map(([start]) => start))
      for (const entry of prior.values()) {
        clear.run(...scope, entry.started)
        if (!retained.has(entry.started)) remove.run(client.user, entry.session)
      }
      for (const [start, end] of windows) {
        const rows = select.all(...scope, start, end)
        check(rows.length <= 50000, 413, 'Reading session too large')
        const spans = []
        for (const row of rows) {
          const stop = row.started + row.duration
          const previous = spans.at(-1)
          if (previous && row.started <= previous[1]) previous[1] = Math.max(previous[1], stop)
          else spans.push([row.started, stop])
        }
        const sessionId = 'koreader-' + digest(JSON.stringify([...scope, start]))
        cluster.run(...scope, start, end, sessionId)
        const durationSeconds = spans.reduce((sum, [a, b]) => sum + b - a, 0)
        if (durationSeconds < 10) continue
        const endProgress = percent(rows.at(-1))
        activity.record(client, book, file, {
          sessionId, source: 'KOReader', sessionType: 'read', startedAt: iso(start), endedAt: iso(end),
          durationSeconds, endProgress, progressDelta: Math.round((endProgress - percent(rows[0])) * 100) / 100,
        }, spans)
      }
      return dirty.length
    })
    if (changed) updates.publish(client.user, 'activity')
    return { accepted: body.events.length, changed, latest: last() }
  }
}
