import { check, integer } from './common.mjs'
import { koboStatus } from './kobo-status.mjs'
import { incomingKoboLocator, pushKoboPosition } from './kobo-positions.mjs'

const primary = (book) => book.files.find((file) =>
  file.role === 'primary' && ['epub', 'kepub', 'cbz', 'cbr', 'cb7'].includes(file.format))
const threshold = (value) => typeof value === 'number' && value >= 0.1 && value <= 100 && Number.isInteger(value * 10)

export function koboProgress(db, reader, bookStates, yearly, updates, retryPlain, catalog) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kobo_progress_settings(
      user INTEGER PRIMARY KEY, shared INTEGER, automatic INTEGER, reading REAL, finished REAL, revision INTEGER
    );
    CREATE TABLE IF NOT EXISTS kobo_progress_times(
      user INTEGER, version TEXT, edited TEXT, PRIMARY KEY(user,version)
    );
  `)
  const settings = db.prepare('SELECT * FROM kobo_progress_settings WHERE user=?')
  const previous = db.prepare('SELECT edited FROM kobo_progress_times WHERE user=? AND version=?')
  const stamp = db.prepare('INSERT OR REPLACE INTO kobo_progress_times VALUES(?,?,?)')
  function preferences(user) {
    const row = settings.get(user)
    return {
      revision: row?.revision ?? 0,
      twoWayProgressSync: row?.shared !== 0,
      automaticStatus: row?.automatic !== 0,
      readingThreshold: row?.reading ?? 1,
      finishedThreshold: row?.finished ?? 99,
    }
  }

  async function configure(client, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    if (body) {
      const { revision, twoWayProgressSync, automaticStatus, readingThreshold, finishedThreshold } = body
      check(typeof twoWayProgressSync === 'boolean' && typeof automaticStatus === 'boolean')
      check(threshold(readingThreshold) && threshold(finishedThreshold) && readingThreshold < finishedThreshold)
      const previous = preferences(client.user)
      check(integer(revision, 0) === previous.revision, 409, 'Kobo settings changed')
      if (twoWayProgressSync && !previous.twoWayProgressSync) retryPlain?.(client.user)
      db.prepare('INSERT OR REPLACE INTO kobo_progress_settings VALUES(?,?,?,?,?,?)')
        .run(client.user, Number(twoWayProgressSync), Number(automaticStatus), readingThreshold, finishedThreshold, revision + 1)
    }
    return preferences(client.user)
  }

  const sharing = (user) => preferences(user).twoWayProgressSync

  const statusSync = koboStatus(db, catalog, sharing)

  function setStatus(user, book, status, editedAt) {
    return yearly.status(user, book.id, status, () => {
      const saved = bookStates.setStatus(user, book.id, status, editedAt)
      statusSync.record(user, book, saved.readStatus, editedAt !== undefined)
      return saved
    })
  }

  function updateStatus(user, book, percentage, editedAt) {
    const prefs = preferences(user)
    if (!prefs.automaticStatus || percentage < prefs.readingThreshold) return
    const prior = bookStates.apply(user, [book])[0].readStatus
    if (prior?.updatedAt >= editedAt ||
        ['on_hold', 'paused', 'abandoned', 'wont_read', 'skimmed', 'read'].includes(prior?.status)) return
    const status = percentage >= prefs.finishedThreshold ? 'read' : 'reading'
    if (status === 'reading' && ['reading', 'rereading', 're_reading'].includes(prior?.status)) return
    setStatus(user, book, status, editedAt)
    updates.publish(user, 'book')
  }

  async function receive(client, book, states, lookup) {
    const { user } = client
    const file = primary(book)
    if (!file) return
    bookStates.preserveStatus(user, book)
    const positions = states.map((entry) => {
      const mark = entry.CurrentBookmark
      return { mark, time: Date.parse(mark?.LastModified ?? entry.LastModified), percentage: mark?.ProgressPercent }
    }).filter(({ time, percentage }) =>
      Number.isFinite(time) && time <= Date.now() + 300000 &&
      Number.isFinite(percentage) && percentage >= 0 && percentage <= 100)
    const last = positions.sort((left, right) => right.time - left.time)[0]
    if (!last) return
    const editedAt = new Date(last.time).toISOString()
    if (previous.get(user, file.version)?.edited >= editedAt || reader.textChangedAt(user, file) >= editedAt) return
    if (sharing(user)) {
      const locator = lookup ? await incomingKoboLocator(client, book, file, last.mark, lookup).catch(() => null) : null
      const { results } = await reader.save(client, [{
        fileId: file.id, kind: 'text', percentage: last.percentage, editedAt,
        ...(locator && { text: { locator } }),
      }], { source: 'kobo', allow: () => sharing(user) })
      if (results[0].status === 'saved') updates.publish(user, 'reading')
      else if (reader.textChangedAt(user, file) >= editedAt) return
    }
    updateStatus(user, book, last.percentage, editedAt)
    stamp.run(user, file.version, editedAt)
  }

  async function offer(client, book, state, lookup) {
    const file = primary(book)
    if (!file || !sharing(client.user)) return false
    const current = () => sharing(client.user) ? reader.textPosition(client.user, file) : null
    const states = Array.isArray(state) ? state : state?.ReadingStates
    const result = await pushKoboPosition(client, book, file, current(), states, current, lookup)
    if (result === true) bookStates.preserveStatus(client.user, book)
    return result
  }

  return { configure, receive, offer, sharing, statusSync, setStatus }
}
