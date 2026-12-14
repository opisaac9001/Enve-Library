import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { check, digest, integer } from './common.mjs'
import { podcastAddressAllowed } from './podcast-http.mjs'

const pageSize = 6
const maxResults = 30
const ttl = 10 * 60 * 1000
const unavailable = 'Podcast directory unavailable. Try again later.'
const clean = (value, max) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''

function parse(data, trusted) {
  check(Array.isArray(data?.results), 502, unavailable)
  const items = new Map()
  for (const row of data.results.slice(0, maxResults)) {
    const title = clean(row?.collectionName, 300) || clean(row?.trackName, 300)
    if (!title || row.kind !== 'podcast' || typeof row.feedUrl !== 'string' ||
        row.feedUrl.length > 4096 || !URL.canParse(row.feedUrl)) continue
    const url = new URL(row.feedUrl)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (url.protocol !== 'https:' || url.username || url.password || url.port || trusted.has(url.origin) ||
        (isIP(host) ? !podcastAddressAllowed(host) : !host.includes('.') || host.endsWith('.local'))) continue
    url.hash = ''
    if (items.has(url.href) || url.href.length > 4096) continue
    const date = typeof row.releaseDate === 'string' ? Date.parse(row.releaseDate) : NaN
    items.set(url.href, {
      url: url.href, choice: randomUUID(), title, author: clean(row.artistName, 200), genre: clean(row.primaryGenreName, 80),
      episodes: Number.isSafeInteger(row.trackCount) && row.trackCount >= 0 ? row.trackCount : null,
      explicit: row.collectionExplicitness === 'explicit' || row.trackExplicitness === 'explicit',
      updatedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
    })
  }
  return [...items.values()]
}

export function podcastDirectory({ trusted, subscribed, fetcher = fetch, now = Date.now }) {
  const searches = new Map()
  const active = new Set()
  let calls = []

  function expire() {
    const time = now()
    for (const [key, search] of searches) if (search.until <= time) searches.delete(key)
    calls = calls.filter(call => time - call.at < 60000)
  }

  async function search(user, { term, country = 'US', page = 1 }, signal, verify) {
    check(typeof term === 'string' && term.length <= 120 && term.trim().length >= 2 &&
      !/[\x00-\x1f\x7f]|:\/\/|[?&][^\s=]+=|\bwww\.|\b[\w.-]+\.[a-z]{2,}\//i.test(term.trim()), 400, 'Enter a podcast title or publisher.')
    check(typeof country === 'string' && /^[a-z]{2}$/i.test(country))
    integer(page, 1, maxResults / pageSize)
    term = term.trim().replace(/\s+/g, ' ')
    country = country.toUpperCase()
    expire()
    const key = digest(JSON.stringify([user, country, term.toLowerCase()]))
    let search = searches.get(key)
    if (!search) {
      check(!active.has(user) && active.size < 4 && calls.length < 18 && calls.filter(c => c.user === user).length < 8,
        429, 'Wait a moment before searching again.')
      active.add(user)
      calls.push({ user, at: now() })
      try {
        const params = new URLSearchParams({ term, country, media: 'podcast', entity: 'podcast', limit: String(maxResults) })
        const response = await fetcher('https://itunes.apple.com/search?' + params, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), credentials: 'omit', redirect: 'error',
          headers: { Accept: 'application/json' },
        })
        if (!response.ok) {
          await response.body?.cancel()
          check(false, response.status === 429 ? 429 : 502, unavailable)
        }
        const chunks = []
        let bytes = 0
        for await (const chunk of response.body) {
          bytes += chunk.length
          check(bytes <= 1024 * 1024, 502, unavailable)
          chunks.push(chunk)
        }
        const items = parse(JSON.parse(Buffer.concat(chunks).toString()), trusted)
        search = { user, items, until: now() + ttl }
      } catch (error) {
        if (error.status) throw error
        check(false, 502, unavailable)
      } finally {
        active.delete(user)
      }
      await verify()
      if (searches.size >= 64) searches.delete(searches.keys().next().value)
      searches.set(key, search)
    }
    const start = (page - 1) * pageSize
    const items = search.items.slice(start, start + pageSize).map(({ url, ...item }) =>
      ({ ...item, showId: subscribed.get(user, url)?.id }))
    return { items, page, pageSize, total: search.items.length }
  }

  function resolve(user, choice) {
    check(typeof choice === 'string' && choice.length === 36)
    expire()
    for (const search of searches.values()) {
      if (search.user !== user) continue
      const item = search.items.find(item => item.choice === choice)
      if (item) return item.url
    }
    check(false, 404, 'Search again to select a podcast.')
  }

  return { search, resolve }
}
