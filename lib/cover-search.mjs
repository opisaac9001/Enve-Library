import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { check, integer } from './common.mjs'
import { coverResponse } from './cover-transfer.mjs'
import { isbn } from './duplicate-matches.mjs'

const source = 'OpenLibrary'
const resultLimit = 8
const validCover = id => Number.isSafeInteger(id) && id > 0
const label = value => typeof value === 'string' ? value.trim().slice(0, 200) : ''

function works(data) {
  check(Array.isArray(data?.docs), 502)
  const found = new Map()
  for (const row of data.docs.slice(0, 20)) {
    const workId = typeof row?.key === 'string' && /^\/works\/(OL\d+W)$/.exec(row.key)?.[1]
    const editions = row?.editions?.docs
    const edition = Array.isArray(editions) && editions.find(entry => validCover(entry?.cover_i))
    const title = label(edition?.title) || label(row?.title)
    const cover = edition?.cover_i ?? row?.cover_i
    if (!workId || !title || !validCover(cover) || found.has(cover)) continue
    const authors = Array.isArray(row.author_name) ? row.author_name.slice(0, 5).map(label).filter(Boolean) : []
    const year = edition ? Number(label(edition.publish_date?.[0]).match(/\b\d{4}\b/)?.[0]) || undefined
      : Number.isInteger(row.first_publish_year) ? row.first_publish_year : undefined
    found.set(cover, { workId, cover, title, authors, year })
  }
  return [...found.values()]
}

function searchUrl(query, author) {
  check(typeof query === 'string' && query.trim() && query.length <= 200)
  check(author === undefined || (typeof author === 'string' && author.length <= 200))
  const url = new URL('https://openlibrary.org/search.json')
  const code = isbn(query)
  if (code) url.searchParams.set('isbn', code)
  else {
    url.searchParams.set('title', query.trim())
    if (author?.trim()) url.searchParams.set('author', author.trim())
  }
  const fields = 'key,title,author_name,cover_i,first_publish_year'
  url.searchParams.set('fields', code ? fields + ',editions,editions.cover_i,editions.title,editions.publish_date' : fields)
  url.searchParams.set('limit', '20')
  return url
}

function archiveLocation(value, current) {
  check(value, 502)
  const url = new URL(value, current)
  const download = url.hostname === 'archive.org' && url.pathname.startsWith('/download/')
  const mirror = /^ia\d+\.[a-z]+\.archive\.org$/.test(url.hostname) && url.pathname === '/view_archive.php'
  check(url.protocol === 'https:' && !url.port && !url.username && !url.password && (download || mirror), 502)
  return url
}

export function coverImages(fetcher = fetch, encoder) {
  let next = 0
  const thumbnails = new Map()
  return async (id, audio, small, signal, validate) => {
    const key = id + ':' + audio
    const cached = thumbnails.get(key)
    if (small && cached?.until > Date.now()) return cached.jpeg
    while (next > Date.now()) {
      check(next - Date.now() < 5000, 429, 'Try again later.')
      await delay(Math.max(1, next - Date.now()), null, { signal })
    }
    next = Date.now() + 1050
    let url = new URL('https://covers.openlibrary.org/b/id/' + id + (small ? '-M' : '-L') + '.jpg?default=false')
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(15000)])
    for (let hop = 0; hop <= 3; hop++) {
      validate()
      const response = await fetcher(url.href, {
        headers: { accept: 'image/jpeg', 'user-agent': 'EnveLibrary/1 (+https://envemedia.com/)' },
        signal: timeout, redirect: 'manual', credentials: 'omit',
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        url = archiveLocation(response.headers.get('location'), url)
        continue
      }
      if (response.status === 429) next = Date.now() + 60000
      if (response.status !== 200 || !/^image\/jpeg\b/i.test(response.headers.get('content-type'))) {
        await response.body?.cancel()
        check(![200, 404, 410].includes(response.status), 422, 'No usable cover was found.')
        check(false, response.status === 429 ? 429 : 502, 'This image is unavailable.')
      }
      const bytes = await coverResponse(response, true)
      validate()
      const jpeg = small ? await encoder.artwork(bytes, audio, signal, 220, 128 * 1024)
        : await encoder.artwork(bytes, audio, signal)
      check(jpeg, 422, 'This cover could not be read.')
      if (small) {
        if (thumbnails.size >= 96) thumbnails.delete(thumbnails.keys().next().value)
        thumbnails.set(key, { jpeg, until: Date.now() + 3600000 })
      }
      return jpeg
    }
    check(false, 502)
  }
}

export function coverSearch({ accounts, details, artwork, allowCoverSearch, readMetadata, image }) {
  const results = new Map()
  const busy = new Map()

  async function handle(user, id, action, body, signal, checkSession) {
    function authorize() {
      signal.throwIfAborted()
      checkSession()
      const account = accounts.get(user)
      const p = account?.permissions
      check(p && !p.demoUser && (p.admin || p.canEditMetadata), 403)
      const row = details(account, id)
      check(allowCoverSearch(row.library), 403, 'Open Library cover search is disabled.')
      return row
    }
    const book = authorize()
    const revision = artwork.state(book).revision
    function validate() {
      const current = authorize()
      check(current.library === book.library && artwork.state(current).revision === revision, 409, 'Reopen the cover editor.')
    }
    function result(key) {
      const saved = results.get(key)
      check(saved && saved.user === user && saved.id === id && saved.library === book.library &&
        saved.revision === revision && saved.expires > Date.now(), 410, 'Search for covers again.')
      return saved.item
    }
    check(body && typeof body === 'object' && !Array.isArray(body))
    const allowed = action === 'preview' ? ['key', 'thumbnail'] : 'work' in body ? ['work', 'offset'] : ['query', 'author', 'offset']
    check(Object.keys(body).every(k => allowed.includes(k)))
    const active = [...busy.values()].filter(owner => owner === user).length
    check(active < 4 && busy.size < 8, 429, 'Cover search is busy.')
    busy.set(signal, user)
    try {
      if (action === 'preview') {
        check(body.thumbnail === undefined || typeof body.thumbnail === 'boolean')
        const { cover } = result(body.key)
        const jpeg = await image(cover, book.type === 'AUDIOBOOK', !!body.thumbnail, signal, validate)
        validate()
        return { jpeg: jpeg.toString('base64') }
      }
      const offset = body.offset === undefined ? 0 : integer(body.offset, 0, 99)
      let matches
      if ('work' in body) {
        const item = result(body.work)
        const url = new URL('https://openlibrary.org/works/' + item.workId + '.json')
        const work = await readMetadata(source, url, signal, validate, data => {
          check(data?.key === '/works/' + item.workId, 502)
          const ids = Array.isArray(data.covers) ? [...new Set(data.covers.filter(validCover))].slice(0, 100) : []
          return { ids, title: label(data.title) }
        })
        matches = work.ids.filter(id => id !== item.cover).map(cover =>
          ({ workId: item.workId, authors: item.authors, title: work.title || item.title, cover }))
      } else {
        matches = await readMetadata(source, searchUrl(body.query, body.author), signal, validate, works)
      }
      validate()
      const expires = Date.now() + 15 * 60 * 1000
      const items = matches.slice(offset, offset + resultLimit).map(item => {
        if (results.size >= 512) results.delete(results.keys().next().value)
        const key = randomUUID()
        results.set(key, { user, id, library: book.library, revision, item, expires })
        const { workId, title, authors, year } = item
        return { key, workId, title, authors, year }
      })
      return { items, more: matches.length > offset + items.length }
    } catch (error) {
      signal.throwIfAborted()
      if (error.status) throw error
      check(false, 502, 'Open Library is unavailable.')
    } finally {
      busy.delete(signal)
    }
  }

  return handle
}
