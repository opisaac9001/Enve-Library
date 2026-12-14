import { randomUUID } from 'node:crypto'
import { accountPage } from './abs-account-page.mjs'
import { check, integer } from './common.mjs'

function bookmark(data) {
  return {
    libraryItemId: String(data.bookId), title: data.title,
    time: data.positionMs / 1000, createdAt: Date.parse(data.createdAt),
  }
}

export function absBookmarks(db, mark) {
  const source = `SELECT m.id,m.book bookId,m.data->>'$.title' title,
    m.data->>'$.positionMs' positionMs,m.data->>'$.createdAt' createdAt
    FROM marks m JOIN catalog_books b ON b.id=m.book
    LEFT JOIN local_file_originals o ON o.book=b.id
    WHERE m.user=$user AND m.kind='audio' AND b.type='AUDIOBOOK'
    AND m.edition=abs_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)
    AND b.library IN (SELECT value FROM json_each($libraries))`

  function all(account, query) {
    return accountPage(db, account, query, 10000, source, 'id DESC', 'bookmarks', bookmark)
  }

  function handle(client, { book, media }, method, time, title) {
    check(media, 404)
    const call = (id, verb, body) => mark(client, book, 'audio', id, verb, new URLSearchParams(), body)
    const list = call(null, 'GET')
    if (method === 'GET') return { bookmarks: list.map(bookmark) }
    check(Number.isFinite(time) && time >= 0)
    const positionMs = integer(Math.round(1000 * time), 0, media.totalDurationMs)
    const matches = list.filter(item => item.positionMs === positionMs)
    check(matches.length <= 1, 409, 'Several bookmarks have this time. Edit them in Enve.')
    if (method === 'POST' && !matches.length) {
      check(list.length < 2000, 409)
      return bookmark(call(null, 'POST', { positionMs, title, clientId: randomUUID() }))
    }
    check(matches.length, 404)
    if (method === 'DELETE') {
      call(matches[0].id, 'DELETE')
      return { success: true }
    }
    return bookmark(call(matches[0].id, 'PATCH', { title }))
  }

  return { all, handle }
}
