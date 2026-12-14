import { providerRating, ratingFields } from './provider-ratings.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { check, digest } from './common.mjs'
import { rankEditions, shortTitle } from './edition-ranking.mjs'
import { audibleLookup, googleLookup } from './edition-providers.mjs'
import { providerImage } from './provider-artwork.mjs'
import { isbn } from './duplicate-matches.mjs'
import { HTTPError } from '../vendor/club/http.mjs'
import { bibliographic, providerRetryAt } from './provider-plugins.mjs'

const normal = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase()
  .replace(/[\p{P}\s]+/gu, ' ').trim() : ''
const missing = value => value == null || value === '' || (Array.isArray(value) && !value.length)
const codeOf = metadata => isbn(metadata.isbn13) || isbn(metadata.isbn10)

function openLibrary(data, code) {
  check(Array.isArray(data?.docs), 502)
  return data.docs.slice(0, 10).map(doc => {
    const id = doc?.key?.split?.('/').at(-1)
    const exact = code && Array.isArray(doc?.isbn) && doc.isbn.some(value => isbn(value) === code)
    const match = bibliographic({
      id, title: doc?.title, subtitle: doc?.subtitle, authors: doc?.author_name,
      isbn13: exact ? code : null, categories: doc?.subject,
    })
    const coverImage = providerImage('OpenLibrary', doc?.cover_i)
    return match && /^OL\d+W$/.test(id) ? { ...match, ...providerRating('openlibraryRating', id, doc.ratings_average, doc.ratings_count), openlibraryId: id, ...(coverImage && { coverImage }) } : null
  }).filter(Boolean)
}

function appleBooks(data, exact, audio) {
  check(Array.isArray(data?.results), 502)
  return data.results.slice(0, 10).map(item => {
    if (exact) {
      const ebook = item?.kind === 'ebook' && item.wrapperType !== 'audiobook' && item.collectionId == null
      const recording = item?.wrapperType === 'audiobook' && item.kind !== 'ebook' && item.trackId == null
      if (!(audio ? recording : ebook)) return null
    }
    const id = item?.trackId ?? item?.collectionId
    if (exact && String(id) !== exact) return null
    if (!Number.isSafeInteger(id)) return null
    const match = bibliographic({
      id: String(id), title: item.trackName ?? item.collectionName, authors: [item.artistName],
      publishedDate: item.releaseDate?.slice?.(0, 10), categories: item.genres ?? [item.primaryGenreName],
      description: item.description ?? item.longDescription,
    })
    const coverImage = providerImage('AppleBooks', item.artworkUrl100)
    return match && { ...match, ...providerRating('applebooksRating', String(id), item.averageUserRating, item.userRatingCount), applebooksId: String(id), ...(coverImage && { coverImage }) }
  }).filter(Boolean)
}

function select(metadata, matches, durationMs) {
  const code = codeOf(metadata)
  const title = normal(metadata.title)
  const authors = (metadata.authors ?? []).map(normal).filter(Boolean)
  const narrators = [metadata.narrator].flat().map(normal).filter(Boolean)
  const candidates = []
  for (const match of matches) {
    const other = codeOf(match)
    if (code && other && other !== code) continue
    const sameTitle = title && title === normal(match.title)
    const sameAuthor = match.authors?.some(author => authors.includes(normal(author)))
    const direct = (match.audibleId && match.audibleId === (metadata.audibleId ?? metadata.asin)) ||
      (match.googleId && match.googleId === metadata.googleId) ||
      (match.applebooksId && match.applebooksId === metadata.applebooksId)
    const reasons = []
    if (!sameTitle || (authors.length && match.authors?.length && !sameAuthor)) reasons.push('credits')
    let score
    if (match.audibleId) {
      if (!direct && reasons.length) continue
      const voices = (match.narrator ?? []).map(normal)
      const sameVoices = voices.length && narrators.length === voices.length && narrators.every(name => voices.includes(name))
      const timed = durationMs && match.minutes
      const sameLength = timed && Math.abs(match.minutes * 60000 - durationMs) <= Math.max(120000, durationMs * 0.02)
      if (narrators.length && voices.length && !sameVoices) reasons.push('narrator')
      if (timed && !sameLength) reasons.push('duration')
      if (!direct && (!sameAuthor || (!sameVoices && !sameLength))) reasons.push('recording')
      score = direct ? 6 : sameVoices ? (sameLength ? 5 : 4) : sameLength ? 3 : 1
    } else if (direct) score = 6
    else if (code && code === other) score = 3
    else if (sameTitle && sameAuthor) score = 2
    else if (sameTitle && (!authors.length || !match.authors?.length)) {
      score = 1
      reasons.push('titleOnly')
    } else continue
    if (code && !other && !direct) reasons.push('isbn')
    candidates.push({ match, score, reasons })
  }
  candidates.sort((a, b) => b.score - a.score)
  if (!candidates.length) return
  const { match, score, reasons } = candidates[0]
  if (score === candidates[1]?.score) reasons.push('tie')
  return { match, reasons }
}

function quickSelection(metadata, matches, duration) {
  const [best, next] = rankEditions(metadata, duration, matches).filter(row =>
    !row.conflict && (row.identified || (row.titleFit >= 0.8 && (row.authorFit >= 0.75 || !row.match.authors?.length))))
  if (!best) return
  const choice = select(metadata, [best.match], duration) ?? { match: best.match, reasons: ['credits'] }
  if (next && best.score - next.score < 0.05) choice.reasons.push('tie')
  if (best.warnings.length || (!best.identified && (best.confidence < 0.95 || !metadata.authors?.length ||
      !best.match.authors?.length || (duration && !best.match.minutes)))) {
    if (!choice.reasons.length) choice.reasons.push('uncertain')
  }
  return choice
}

export function sourcesFor(settings, providers, single, type) {
  const ids = new Set(Object.entries(settings.fieldOrder)
    .flatMap(([field, order]) => settings.enabledFields[field] ? order : []))
  if (settings.coverMode && settings.coverMode !== 'off') {
    for (const id of settings.coverOrder) if (id !== 'OpenLibrary' || settings.allowCoverSearch) ids.add(id)
  }
  return providers.filter(({ id, active }) => active && ids.has(id) && (single || id !== 'OpenLibrary') &&
    (!type || id !== 'Audible' || type === 'AUDIOBOOK') &&
    (!type || id !== 'GoogleBooks' || type === 'EPUB' || type === 'PDF'))
}

export function metadataReader(fetcher = fetch, googleKey) {
  const cache = new Map()
  const next = new Map()
  return async (id, url, signal, validate, parse) => {
    const headers = { accept: 'application/json', 'user-agent': 'EnveLibrary/1 (+https://envemedia.com/)' }
    if (id === 'GoogleBooks') {
      check(googleKey && url.origin === 'https://www.googleapis.com', 503)
      headers['x-goog-api-key'] = googleKey
    }
    const key = digest(url.href)
    const cached = cache.get(key)
    if (cached?.until > Date.now()) return cached.matches
    while (next.get(id) > Date.now()) {
      const wait = next.get(id) - Date.now()
      if (wait > 3500) throw Object.assign(new HTTPError(429, 'Metadata provider rate limit. Try again later.'), { retryAt: next.get(id) })
      await delay(Math.max(wait, 1), null, { signal })
    }
    signal.throwIfAborted()
    validate()
    next.set(id, Date.now() + (id === 'OpenLibrary' ? 1100 : 3200))
    const response = await fetcher(url.href, {
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), redirect: 'error', credentials: 'omit',
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (id === 'Audnexus' && response.status === 404) throw new HTTPError(422, 'No chapters found')
      if (response.status === 404 && (id === 'Audible' || id === 'GoogleBooks')) return []
      const retryAt = providerRetryAt(response)
      if (retryAt) next.set(id, Math.max(next.get(id), retryAt))
      if (id === 'Audnexus' && response.status === 429) throw new HTTPError(429, 'Try again later')
      throw Object.assign(new HTTPError(502, 'Metadata provider unavailable'), { retryAt })
    }
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      check(length <= 1024 * 1024, 502, 'Metadata response too large')
      chunks.push(chunk)
    }
    const data = JSON.parse(Buffer.concat(chunks).toString())
    const matches = parse(data)
    if (cache.size >= 128) cache.delete(cache.keys().next().value)
    cache.set(key, { matches, until: Date.now() + 3600000 })
    return matches
  }
}

export function editionSearch(plugins, read) {
  return async function search({ id, settings }, terms, metadata, audio, signal, validate) {
    if (id === 'Audible' || id === 'GoogleBooks') {
      const { url, parse } = id === 'Audible'
        ? audibleLookup(settings.domain, terms, metadata) : googleLookup(terms, metadata.googleId)
      return read(id, url, signal, validate, parse)
    }
    if (id.startsWith('plugin-')) return plugins.metadataMatches(id, terms, signal)
    check(id === 'OpenLibrary' || id === 'AppleBooks')
    if (id === 'AppleBooks' && metadata.applebooksId) {
      const exact = metadata.applebooksId
      check(typeof exact === 'string' && /^[1-9]\d{0,17}$/.test(exact))
      const url = new URL('https://itunes.apple.com/lookup')
      url.searchParams.set('id', exact)
      url.searchParams.set('entity', audio ? 'audiobook' : 'ebook')
      return read(id, url, signal, validate, data => appleBooks(data, exact, audio))
    }
    const open = id === 'OpenLibrary'
    const url = new URL(open ? 'https://openlibrary.org/search.json' : 'https://itunes.apple.com/search')
    url.searchParams.set('limit', '10')
    if (open) {
      if (terms.isbn) url.searchParams.set('isbn', terms.isbn)
      else {
        url.searchParams.set('title', terms.query)
        if (terms.author) url.searchParams.set('author', terms.author)
      }
      url.searchParams.set('fields', 'key,title,subtitle,author_name,subject,isbn,cover_i,ratings_average,ratings_count')
    } else {
      url.searchParams.set('term', [terms.query, terms.author].filter(Boolean).join(' '))
      url.searchParams.set('media', audio ? 'audiobook' : 'ebook')
      url.searchParams.set('entity', audio ? 'audiobook' : 'ebook')
    }
    return read(id, url, signal, validate, data => open ? openLibrary(data, terms.isbn) : appleBooks(data))
  }
}

export function metadataSources(plugins, read = metadataReader(), fetchArtwork) {
  const search = editionSearch(plugins, read)
  const cooldown = new Map()
  return async function matchBook(book, settings, providers, signal, validate, previous = {}, cover, quick = false) {
    const metadata = JSON.parse(book.metadata)
    const terms = { query: metadata.title.slice(0, 200), author: metadata.authors?.[0]?.slice(0, 200),
      isbn: codeOf(metadata) || undefined, limit: 10 }
    const audio = book.type === 'AUDIOBOOK'
    const duration = audio && book.info ? JSON.parse(book.info).durationMs : null
    const found = new Map()
    const retained = {}
    const failures = []
    let retryAt = 0
    for (const provider of providers) {
      signal.throwIfAborted()
      validate()
      const { id, label } = provider
      if (Object.hasOwn(previous, id)) retained[id] = previous[id]
      else if (!(cooldown.get(id) > Date.now())) {
        cooldown.delete(id)
        try {
          let matches = await search(provider, terms, metadata, audio, signal, validate)
          const direct = id === 'Audible' ? metadata.audibleId || metadata.asin
            : id === 'GoogleBooks' ? metadata.googleId : id === 'AppleBooks' && metadata.applebooksId
          if (quick && !matches.length && !direct && !terms.isbn) {
            const title = shortTitle(terms.query)
            if (terms.author || title !== terms.query) {
              validate()
              matches = await search(provider, { ...terms, query: title, author: undefined }, metadata, audio, signal, validate)
            }
          }
          retained[id] = (quick ? quickSelection : select)(metadata, matches, duration) ?? null
        } catch (error) {
          signal.throwIfAborted()
          if (error.retryAt) cooldown.set(id, error.retryAt)
          else if (error.name === 'TimeoutError' || error.status === 504) cooldown.set(id, Date.now() + 60000)
        }
      }
      if (!Object.hasOwn(retained, id)) {
        failures.push(label)
        retryAt = Math.max(retryAt, cooldown.get(id) ?? 0)
      } else if (retained[id]) found.set(id, { ...retained[id], label })
    }
    const candidate = {}, current = {}, sources = {}
    const reasons = new Set()
    let edition = codeOf(metadata)
    const authors = new Set()
    const editions = new Map()
    function useEdition(source) {
      const code = codeOf(source.match)
      if (code && edition && code !== edition) return false
      if (code) edition = code
      if (source.match.authors?.[0]) authors.add(normal(source.match.authors[0]))
      const { audibleId, googleId, title, minutes, narrator } = source.match
      const id = audibleId || googleId || source.match.applebooksId
      if (id) editions.set(source.label, {
        provider: source.label, id, title, authors: source.match.authors,
        ...(audibleId && { minutes, narrator, durationMs: duration }),
      })
      for (const reason of source.reasons) reasons.add(reason)
      if (authors.size > 1) reasons.add('authors')
      return true
    }
    for (const [field, order] of Object.entries(settings.fieldOrder)) {
      if ((field === 'narrator' && !audio) || !settings.enabledFields[field] || metadata.allMetadataLocked || metadata[field + 'Locked']) continue
      const before = metadata[field]
      const merge = field === 'categories' && settings.mergeCategories
      if (!merge && settings.replaceMode === 'REPLACE_MISSING' && !missing(before)) continue
      const source = order.map(id => found.get(id)).find(result => result && !missing(result.match[field]))
      if (!source) continue
      let value = source.match[field]
      if (merge) {
        const previous = before ?? []
        const keys = new Set(previous.map(normal))
        value = [...previous]
        for (const item of source.match[field]) {
          const key = normal(item)
          if (keys.has(key)) continue
          keys.add(key)
          value.push(item)
        }
        if (value.length > 80) continue
      }
      if (JSON.stringify(value) === JSON.stringify(before)) continue
      if (!useEdition(source)) continue
      candidate[field] = value
      current[field] = before ?? null
      sources[field] = source.label
    }
    if (settings.includeRatings && !metadata.allMetadataLocked) {
      for (const [provider, field] of Object.entries(ratingFields)) {
        const source = found.get(provider)
        const value = source?.match[field]
        if (!value || metadata[field + 'Locked']) continue
        const before = metadata[field]
        if (before && (settings.replaceMode === 'REPLACE_MISSING' || JSON.stringify(before) === JSON.stringify(value))) continue
        if (!useEdition(source)) continue
        candidate[field] = value
        current[field] = before ?? null
        sources[field] = source.label
      }
    }
    let jpeg
    if (cover) {
      const field = audio ? 'audiobookCover' : 'cover'
      for (const id of settings.coverOrder) {
        if (id === 'OpenLibrary' && !settings.allowCoverSearch) continue
        const source = found.get(id)
        if (!source?.match.coverImage) continue
        const code = codeOf(source.match)
        if (code && edition && code !== edition) continue
        try {
          jpeg = await fetchArtwork(id, source.match, audio, signal, validate)
        } catch (error) {
          signal.throwIfAborted()
          validate()
          failures.push(source.label + ' artwork')
          retryAt = Math.max(retryAt, error.retryAt ?? 0)
          continue
        }
        if (!jpeg) continue
        if (cover.identical(jpeg)) {
          jpeg = undefined
          break
        }
        useEdition(source)
        if (cover.custom) reasons.add('customCover')
        candidate[field] = 'New artwork'
        current[field] = cover.custom ? 'Custom cover' : cover.source === 'folder' ? 'Folder cover' :
          cover.original ? 'Embedded cover' : null
        sources[field] = source.label
        break
      }
    }
    const failed = failures.length > 0
    if (failed) reasons.add('unavailable')
    const uncertain = reasons.size > 0
    return { candidate, current, sources, jpeg, uncertain, reasons: [...reasons], editions: [...editions.values()],
      review: uncertain || settings.reviewBeforeApply,
      failed, unmatched: providers.length > 0 && found.size === 0 && !failed, ...(failed && { failures, retained, retryAt }) }
  }
}
