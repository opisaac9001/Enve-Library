import { ratingKeys, ratingFields } from './provider-ratings.mjs'
import { randomUUID } from 'node:crypto'
import { check, integer, transaction } from './common.mjs'
import { importMetadataValue } from './bulk-metadata.mjs'
import { isbn } from './duplicate-matches.mjs'
import { rankEditions, shortTitle } from './edition-ranking.mjs'
import { sourcesFor } from './metadata-sources.mjs'

const empty = value => value == null || value === '' || (Array.isArray(value) && !value.length)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const lookupFields = ['title', 'subtitle', 'authors', 'narrator', 'minutes', 'publisher', 'publishedDate', 'language',
  'isbn13', 'audibleId', 'googleId', 'applebooksId', 'pageCount', 'seriesName', 'seriesNumber', ...ratingKeys]

function queryFor(id, { title = '', author = '', identifier = '', volumeId = '' }) {
  for (const value of [title, author, identifier, volumeId])
    check(typeof value === 'string' && value.length <= 200 && !/[\x00-\x1f]/.test(value))
  const value = identifier.trim()
  if (volumeId) {
    check(id === 'GoogleBooks' && !value && /^[\w-]{1,80}$/.test(volumeId), 400, 'Enter a valid Google Books volume ID')
    return { terms: {}, ids: { googleId: volumeId } }
  }
  if (value) {
    if (id === 'Audible') {
      check(/^[A-Z0-9]{10}$/i.test(value), 400, 'Enter a valid ASIN')
      return { terms: {}, ids: { audibleId: value.toUpperCase() } }
    }
    if (id === 'AppleBooks') {
      check(/^[1-9]\d{0,17}$/.test(value), 400, 'Enter a valid Apple Books ID')
      return { terms: {}, ids: { applebooksId: value } }
    }
    const number = isbn(value)
    check(number, 400, 'Enter a valid ISBN')
    return { terms: { isbn: number, limit: 10 }, ids: {} }
  }
  check(title.trim(), 400, 'Enter a title')
  return { terms: { query: title.trim(), author: author.trim() || undefined, limit: 10 }, ids: {} }
}

function proposals(metadata, match, provider, settings, audio) {
  const fields = []
  for (const [key, sources] of Object.entries(settings.fieldOrder)) {
    if (!sources.includes(provider) || !settings.enabledFields[key] || metadata[key + 'Locked'] ||
        metadata.allMetadataLocked || (!audio && key === 'narrator') || empty(match[key])) continue
    const current = metadata[key] ?? null
    let value = match[key]
    const merge = key === 'categories' && settings.mergeCategories
    if (merge && current) {
      const names = new Set(current.map(name => name.toLowerCase()))
      value = [...current, ...value.filter(name => !names.has(name.toLowerCase()))]
      if (value.length > 80) continue
    }
    if (same(value, current)) continue
    const selected = merge || empty(current) || settings.replaceMode === 'REPLACE_WHEN_PROVIDED'
    fields.push({ key, current, value, selected })
  }
  const key = ratingFields[provider]
  if (key && match[key] && !metadata.allMetadataLocked && !metadata[key + 'Locked'] && !same(metadata[key], match[key]))
    fields.push({ key, current: metadata[key] ?? null, value: match[key], selected: false })
  return fields
}

function selections(fields, offered, metadata) {
  check(fields && typeof fields === 'object' && !Array.isArray(fields) && Object.keys(fields).length)
  const values = {}
  for (const [key, value] of Object.entries(fields)) {
    const field = offered.find(field => field.key === key)
    check(field, 400, 'Choose only fields offered in this review')
    if (ratingKeys.includes(key)) {
      const offered = field.value
      check(value && typeof value === 'object' && Object.keys(value).length === Object.keys(offered).length &&
        Object.keys(offered).every(name => value[name] === offered[name]), 400, 'Choose the original provider rating')
      values[key] = offered
    } else if (same(value, field.value)) values[key] = value
    else {
      const normalized = importMetadataValue(key === 'categories' ? 'genres' : key, value)
      check(normalized && !empty(normalized.value), 400, 'Invalid value for ' + key)
      values[key] = normalized.value
    }
    if (key === 'isbn13' || key === 'isbn10') check(isbn(values[key]), 400, 'Invalid ISBN')
  }
  if (values.isbn10 || values.isbn13) {
    const a = isbn(values.isbn10 ?? metadata.isbn10)
    const b = isbn(values.isbn13 ?? metadata.isbn13)
    check(!a || !b || a === b, 400, 'ISBNs must describe the same edition')
  }
  return values
}

export function bookMatcher(db, { policies, changed, editableBook, version, eligibleCover, apply, search, fetchArtwork }) {
  const plans = new Map()
  const busy = new Set()

  const lanes = [Promise.resolve(), Promise.resolve()]
  let waiting = 0
  async function thumbnail(plan, index, audio, signal, validate) {
    if (plan.images.has(index)) return plan.images.get(index)
    check(waiting < 20, 429, 'Wait for cover previews to finish')
    const next = lanes.shift().then(async () => {
      validate()
      return fetchArtwork(plan.provider, plan.ranked[index].match, audio, signal, validate, true)
    })
    waiting++
    lanes.push(next.catch(() => {}).finally(() => { waiting-- }))
    plan.images.set(index, next)
    try {
      return await next
    } catch (error) {
      plan.images.delete(index)
      validate()
      check(false, 502, 'Preview image unavailable')
    }
  }

  return async function matchBook(client, id, action, body, image, signal, verify) {
    const owner = client.user
    const book = editableBook(owner, id)
    check(['EPUB', 'PDF', 'AUDIOBOOK'].includes(book.type), 400, 'Choose an ebook or audiobook')
    const policy = policies.policy(book.library)
    const { settings } = policy
    const audio = book.type === 'AUDIOBOOK'
    const metadata = JSON.parse(book.metadata)
    const durationMs = audio ? JSON.parse(book.info)?.durationMs : null
    const providers = sourcesFor(settings, policy.providers, true, book.type)
    const cover = eligibleCover(book, settings)
    const offersCover = (provider, match) => Boolean(cover && match.coverImage &&
      settings.coverOrder.includes(provider) && (provider !== 'OpenLibrary' || settings.allowCoverSearch))
    if (!action && !image.cover && !image.search) {
      const preferred = audio ? 'Audible' : 'GoogleBooks'
      return { libraryId: book.library, audio, durationMs, title: metadata.title.slice(0, 200), author: metadata.authors?.[0]?.slice(0, 200) ?? '',
        applebooksId: metadata.applebooksId ?? '', googleId: metadata.googleId ?? '',
        isbn: isbn(metadata.isbn13) || isbn(metadata.isbn10), asin: metadata.audibleId ?? metadata.asin ?? '',
        providers: providers.map(({ id, label }) => ({ id, label })).sort((a, b) => (b.id === preferred) - (a.id === preferred)) }
    }

    for (const [user, plan] of plans) if (plan.expires <= Date.now()) plans.delete(user)
    const stamp = version(book, settings)
    const validate = () => {
      signal.throwIfAborted()
      verify()
      const latest = editableBook(owner, id)
      check(latest.library === book.library && policies.policy(book.library).revision === policy.revision &&
        version(latest, settings) === stamp, 409, 'The book or library settings changed. Search again.')
    }
    const plan = plans.get(owner)
    if (action !== 'search') {
      check(plan && plan.session === client.sessionId && plan.id === id, 404, 'Search again')
      check(plan.revision === policy.revision && plan.stamp === stamp, 409, 'Search again')
      if (image.search) {
        const index = Number(image.index)
        check(plan.search === image.search && plan.ranked[index] && offersCover(plan.provider, plan.ranked[index].match), 404)
        const current = () => {
          validate()
          check(plans.get(owner) === plan && plan.expires > Date.now(), 404)
        }
        const jpeg = await thumbnail(plan, index, audio, signal, current)
        current()
        check(jpeg, 404)
        return jpeg
      }
      if (image.cover) {
        check(plan.review === image.cover && plan.jpeg, 404)
        return plan.jpeg
      }
    }
    check(!busy.has(owner) && busy.size < 6, 429, 'A metadata lookup is in progress')
    if (action === 'apply') {
      check(plan.review && plan.review === body.review, 409, 'Review the edition again')
      const values = selections(body.fields, plan.fields, metadata)
      transaction(db, () => apply(book, values, plan.jpeg))
      plans.delete(owner)
      changed(book.library)
      return { updated: Object.keys(values) }
    }

    busy.add(owner)
    try {
      if (action === 'search') {
        const provider = providers.find(provider => provider.id === body.provider)
        check(provider, 400, 'Choose an enabled metadata provider')
        const { terms, ids } = queryFor(provider.id, body)
        const lookup = async query => {
          let result
          try {
            result = await search(provider, query, ids, audio, signal, validate)
          } catch (error) {
            validate()
            if (error.status) throw error
            check(false, 502, 'Metadata provider unavailable')
          }
          validate()
          return result.slice(0, 10)
        }
        let matches = await lookup(terms)
        let fallback = false
        if (!matches.length && terms.query) {
          const title = shortTitle(terms.query)
          if (terms.author || title !== terms.query) {
            fallback = true
            matches = await lookup({ ...terms, query: title, author: undefined })
          }
        }
        const ranked = rankEditions(metadata, durationMs, matches)
        const searchId = randomUUID()
        check(plans.has(owner) || plans.size < 24, 429, 'Too many metadata reviews')
        plans.set(owner, { id, session: client.sessionId, search: searchId, stamp, revision: policy.revision,
          ranked, images: new Map(), provider: provider.id, expires: Date.now() + 15 * 60000 })
        return { search: searchId, fallback, items: ranked.map(({ match, confidence, evidence, warnings }, index) => ({
          index, confidence, ...Object.fromEntries(lookupFields.map(key => [key, match[key]])), evidence, warnings,
          hasCover: offersCover(provider.id, match),
        })) }
      }

      check(action === 'review' && plan.search === body.search, 409, 'Search again')
      const { match, warnings } = plan.ranked[integer(body.index, 0, plan.ranked.length - 1)]
      const fields = proposals(metadata, match, plan.provider, settings, audio)
      let jpeg
      let coverUnavailable = false
      if (offersCover(plan.provider, match)) {
        try {
          jpeg = await fetchArtwork(plan.provider, match, audio, signal, validate)
        } catch {
          coverUnavailable = true
        }
        validate()
        check(plans.get(owner) === plan, 409, 'Search again')
        if (!jpeg) coverUnavailable = true
        else if (!cover.identical(jpeg)) {
          fields.push({ key: audio ? 'audiobookCover' : 'cover', value: true, selected: !cover.custom && !cover.original,
            current: cover.custom ? 'Custom cover' : cover.original ? 'Original cover' : null })
        } else jpeg = undefined
      }
      if (warnings.length) for (const field of fields) field.selected = false
      plan.review = randomUUID()
      plan.fields = fields
      plan.jpeg = jpeg
      return { review: plan.review, fields, warnings, coverUnavailable }
    } finally {
      busy.delete(owner)
    }
  }
}
