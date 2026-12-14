import { check, digest, transaction } from './common.mjs'

const maxDuration = 86400

function eventData(event) {
  const raw = event?.Attributes?.volumeid
  const type = event?.EventType
  if (!['OpenContent', 'LeaveContent', 'RateBook'].includes(type) ||
      typeof raw !== 'string' || !/^[1-9]\d{0,15}$/.test(raw) || !Number.isSafeInteger(+raw)) return null
  const stamp = event.Timestamp
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(stamp)) return null
  const at = Date.parse(stamp)
  if (!Number.isFinite(at) || at > Date.now() + 300000) return null
  const value = event.Attributes.progress
  const progress = (typeof value === 'number' || (typeof value === 'string' && value.trim())) &&
    Number.isFinite(+value) && +value >= 0 && +value <= 100 ? +value : null
  const stars = event.Metrics?.stars
  const seconds = event.Metrics?.SecondsRead
  if (type === 'RateBook' && (!Number.isInteger(stars) || stars < 0 || stars > 5)) return null
  if (type === 'LeaveContent' && (!Number.isFinite(seconds) || seconds < 1 || seconds > maxDuration)) return null
  const id = typeof event.Id === 'string' && event.Id.length > 0 && event.Id.length <= 150 ? event.Id : stamp
  return { id, book: +raw, type, at, progress, stars, seconds: type === 'LeaveContent' ? Math.floor(seconds) : null }
}

export function koboEvents(db, catalog, keys, bookStates, activity) {
  db.exec(`CREATE TABLE IF NOT EXISTS kobo_open_books(
    device INTEGER, book INTEGER, edition TEXT, opened INTEGER, progress REAL, closed INTEGER,
    PRIMARY KEY(device,book), FOREIGN KEY(device,book) REFERENCES kobo_deliveries(device,book) ON DELETE CASCADE
  )`)
  const state = db.prepare('SELECT opened,progress,closed FROM kobo_open_books WHERE device=? AND book=? AND edition=?')
  const write = db.prepare('INSERT OR REPLACE INTO kobo_open_books VALUES(?,?,?,?,?,?)')
  const existing = db.prepare('SELECT 1 FROM activity WHERE user=? AND session=?')

  function reading(client, book, file, device, source, event) {
    const key = [device, book.id, file.version]
    const prior = state.get(...key)
    if (event.type === 'OpenContent') {
      if (event.at > (prior?.opened ?? 0) && event.at > (prior?.closed ?? 0))
        write.run(...key, event.at, event.progress, prior?.closed ?? null)
      return
    }
    const sessionId = 'kobo-' + digest(JSON.stringify([source, file.version, event.id]))
    if (existing.get(client.user, sessionId)) return
    const duration = event.seconds * 1000
    const elapsed = event.at - prior?.opened
    const paired = prior?.opened != null && elapsed >= duration - 2000 && elapsed <= maxDuration * 1000
    const started = paired ? prior.opened : event.at - duration
    activity.record(client, book, file, {
      sessionId, source: 'Kobo', sessionType: 'read',
      startedAt: new Date(started).toISOString(), endedAt: new Date(event.at).toISOString(),
      durationSeconds: event.seconds, endProgress: event.progress,
      progressDelta: paired && prior.progress != null && event.progress != null ? event.progress - prior.progress : null,
    })
    if (event.at >= (prior?.closed ?? 0)) {
      const later = prior?.opened > event.at
      write.run(...key, later ? prior.opened : null, later ? prior.progress : null, event.at)
    }
  }

  return async function ingest(client, secret, body, rating) {
    const events = Array.isArray(body?.Events) ? body.Events.map(eventData).filter(Boolean) : []
    if (rating) events.push(rating)
    if (!events.length) return
    const ids = [...new Set(events.map((event) => event.book))]
    check(ids.length <= 500, 413)
    const books = new Map()
    for (let i = 0; i < ids.length; i += 50) {
      const rows = await catalog.koboBooks(client, ids.slice(i, i + 50))
      for (const [id, book] of rows) books.set(id, book)
    }
    events.sort((a, b) => a.at - b.at)
    const source = digest(secret)
    transaction(db, () => {
      for (const event of events) {
        const book = books.get(event.book)
        const file = book?.files.find((item) => item.role === 'primary' && item.kind === 'EPUB' && !item.folder)
        const copy = keys.koboDelivery(secret, event.book)
        if (!file || !copy || copy.pending || event.at < Date.parse(copy.replacedAt) ||
            ![file.version, 'plain-' + file.version].includes(copy.version)) {
          check(!rating, 404, 'Kobo book unavailable')
          continue
        }
        if (event.type === 'RateBook')
          bookStates.setRating(client.user, book.id, event.stars || null, rating ? undefined : new Date(event.at).toISOString())
        else reading(client, book, file, copy.device, source, event)
      }
    })
  }
}
