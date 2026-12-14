import { randomBytes } from 'node:crypto'
import { check, digest } from './common.mjs'

const amazonDomains = [
  'com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'com.au', 'co.jp', 'in', 'com.br', 'com.mx', 'nl', 'se', 'pl', 'ae',
  'sa', 'cn', 'sg', 'tr', 'eg', 'com.be',
]
const audibleDomains = ['com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'com.au', 'co.jp', 'in']

const providers = [
  { id: 'OpenLibrary', key: 'openLibrary' },
  { id: 'Amazon', key: 'amazon', credential: 'cookie', settings: { domain: { choices: amazonDomains, fallback: 'com' } } },
  { id: 'GoodReads', key: 'goodReads' },
  { id: 'Google', key: 'google', credential: 'apiKey', settings: { language: { pattern: /^[a-z]{2}$/ } } },
  { id: 'Hardcover', key: 'hardcover', credential: 'apiKey', required: true },
  { id: 'Comicvine', key: 'comicvine', credential: 'apiKey', required: true },
  { id: 'Douban', key: 'douban' },
  { id: 'Lubimyczytac', key: 'lubimyczytac' },
  { id: 'Ranobedb', key: 'ranobedb', settings: { preferRomaji: { flag: true } } },
  { id: 'Audible', key: 'audible', settings: { domain: { choices: audibleDomains, fallback: 'com' } } },
  { id: 'AppleBooks', key: 'appleBooks', settings: { country: { pattern: /^[A-Z]{2}$/, fallback: 'US', upper: true } } },
]
const providerIds = providers.map(({ id }) => id)

const fields = [
  'title', 'subtitle', 'description', 'authors', 'publisher', 'publishedDate', 'seriesName', 'seriesNumber',
  'seriesTotal', 'isbn13', 'isbn10', 'language', 'categories', 'cover', 'pageCount', 'openlibraryId', 'asin',
  'goodreadsId', 'comicvineId', 'hardcoverId', 'hardcoverBookId', 'googleId', 'lubimyczytacId', 'amazonRating',
  'amazonReviewCount', 'goodreadsRating', 'goodreadsReviewCount', 'hardcoverRating', 'hardcoverReviewCount',
  'lubimyczytacRating', 'ranobedbId', 'ranobedbRating', 'audibleId', 'audibleRating', 'applebooksId',
  'applebooksRating', 'applebooksReviewCount', 'doubanId', 'doubanRating', 'doubanReviewCount', 'audibleReviewCount',
  'moods', 'tags',
]
const slots = ['p1', 'p2', 'p3', 'p4']
const replaceModes = ['REPLACE_MISSING', 'REPLACE_WHEN_PROVIDED', 'REPLACE_ALL']
const flags = ['refreshCovers', 'mergeCategories', 'reviewBeforeApply']

const hasValue = (value) => typeof value === 'string' && value.trim() !== ''

function providerView(definition, stored) {
  const current = stored ?? {}
  const settings = Object.fromEntries(Object.entries(definition.settings ?? {}).map(([name, rule]) => [
    name,
    rule.flag ? current[name] === true : hasValue(current[name]) ? current[name] : rule.fallback ?? null,
  ]))
  const hasCredential = definition.credential ? hasValue(current[definition.credential]) : null
  const enabled = current.enabled === true
  return {
    id: definition.id,
    enabled,
    active: enabled && (!definition.required || hasCredential),
    settings,
    credential: definition.credential ? { required: !!definition.required, hasCredential } : null,
  }
}

function orderView(options) {
  return Object.fromEntries(fields.map((field) => {
    const provider = options.fieldOptions?.[field] ?? {}
    return [field, slots.map((slot) => provider[slot]).filter(Boolean)]
  }))
}

function choices() {
  return {
    providers: providerIds,
    fields,
    maxPerField: slots.length,
    settings: Object.fromEntries(providers.filter(({ settings }) => settings).map(({ id, settings }) => [
      id,
      Object.fromEntries(Object.entries(settings).map(([name, rule]) => [
        name, rule.choices ?? (rule.flag ? 'boolean' : rule.upper ? 'country' : 'language'),
      ])),
    ])),
  }
}

function settingValue(rule, value) {
  if (rule.flag) {
    check(typeof value === 'boolean')
    return value
  }
  if (rule.choices) {
    check(rule.choices.includes(value), 400, 'Choose a supported region')
    return value
  }
  if (value === null || value === '') return null
  check(typeof value === 'string')
  const normalized = rule.upper ? value.trim().toUpperCase() : value.trim().toLowerCase()
  check(rule.pattern.test(normalized), 400, rule.upper ? 'Enter a two-letter country code' : 'Enter a two-letter language code')
  return normalized
}

function credentialValue(value) {
  if (value === null) return null
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= 8192, 400, 'Enter the credential')
  check(!/[\u0000-\u001f\u007f]/.test(value), 400, 'Credentials cannot contain line breaks or control characters')
  return value.trim()
}

function providerUpdate(stored, body) {
  const definition = providers.find(({ id }) => id === body.id)
  check(definition, 400, 'Choose a supported provider')
  const allowed = new Set(['revision', 'id', 'enabled', ...Object.keys(definition.settings ?? {})])
  if (definition.credential) allowed.add('credential')
  check(Object.keys(body).every((key) => allowed.has(key)), 400, 'Unsupported provider setting')
  const next = structuredClone(stored)
  const entry = { enabled: false, ...next[definition.key] }
  if (body.enabled !== undefined) {
    check(typeof body.enabled === 'boolean')
    entry.enabled = body.enabled
  }
  for (const [name, rule] of Object.entries(definition.settings ?? {}))
    if (body[name] !== undefined) entry[name] = settingValue(rule, body[name])
  if (body.credential !== undefined) entry[definition.credential] = credentialValue(body.credential)
  next[definition.key] = entry
  return next
}

function applyOrder(options, changes) {
  check(changes && typeof changes === 'object' && !Array.isArray(changes))
  const names = Object.keys(changes)
  check(names.length > 0 && names.every((name) => fields.includes(name)), 400, 'Choose supported metadata fields')
  options.fieldOptions = { ...options.fieldOptions }
  for (const name of names) {
    const order = changes[name]
    check(Array.isArray(order) && order.length <= slots.length, 400, 'Choose up to four providers per field')
    check(order.every((id) => providerIds.includes(id)), 400, 'Choose supported providers')
    check(new Set(order).size === order.length, 400, 'Choose each provider once per field')
    options.fieldOptions[name] = Object.fromEntries(slots.map((slot, index) => [slot, order[index] ?? null]))
  }
}

function orderUpdate(stored, body) {
  check(Object.keys(body).every((key) => key === 'revision' || key === 'fields'), 400, 'Unsupported order setting')
  const next = structuredClone(stored)
  applyOrder(next, body.fields)
  return next
}

function refreshView(options) {
  return {
    fieldOrder: orderView(options),
    enabledFields: Object.fromEntries(fields.map((field) => [field, options.enabledFields?.[field] !== false])),
    replaceMode: replaceModes.includes(options.replaceMode) ? options.replaceMode : 'REPLACE_MISSING',
    refreshCovers: options.refreshCovers === true,
    mergeCategories: options.mergeCategories === true,
    reviewBeforeApply: options.reviewBeforeApply === true,
  }
}

function libraryUpdate(base, libraryId, body) {
  const allowed = new Set(['revision', 'fieldOrder', 'enabledFields', 'replaceMode', ...flags])
  const keys = Object.keys(body)
  check(keys.every((key) => allowed.has(key)) && keys.some((key) => key !== 'revision'), 400, 'Unsupported library metadata setting')
  const next = structuredClone(base)
  next.libraryId = libraryId
  if (body.fieldOrder !== undefined) applyOrder(next, body.fieldOrder)
  if (body.enabledFields !== undefined) {
    const changes = body.enabledFields
    check(changes && typeof changes === 'object' && !Array.isArray(changes))
    const names = Object.keys(changes)
    check(names.length > 0 && names.every((name) => fields.includes(name)), 400, 'Choose supported metadata fields')
    check(names.every((name) => typeof changes[name] === 'boolean'))
    next.enabledFields = { ...Object.fromEntries(fields.map((field) => [field, true])), ...next.enabledFields, ...changes }
  }
  if (body.replaceMode !== undefined) {
    check(replaceModes.includes(body.replaceMode), 400, 'Choose a supported replace mode')
    next.replaceMode = body.replaceMode
  }
  for (const flag of flags)
    if (body[flag] !== undefined) {
      check(typeof body[flag] === 'boolean')
      next[flag] = body[flag]
    }
  return next
}

export function metadataAdmin() {
  const salt = randomBytes(16).toString('hex')
  let updating = false

  async function load(client, write = false) {
    const account = await client.get('users/me')
    const permissions = account.permissions ?? {}
    check(account.id === client.user, 401)
    check((permissions.admin || (!write && permissions.canManageMetadataConfig)) && !permissions.demoUser, 403)
    const settings = await client.get('settings')
    const stored = settings?.metadataProviderSettings
    const options = settings?.defaultMetadataRefreshOptions
    const libraries = settings?.libraryMetadataRefreshOptions ?? []
    check(stored && options && Array.isArray(libraries), 403)
    return { stored, options, libraries, revision: digest(salt + JSON.stringify([stored, options])) }
  }

  async function loadLibrary(client, libraryId, write = false) {
    check(Number.isSafeInteger(libraryId) && libraryId > 0, 404, 'Library not found')
    const current = await load(client, write)
    let library
    try {
      library = await client.get(`libraries/${libraryId}`)
    } catch (error) {
      if (error.status === 403 || error.status === 404) check(false, 404, 'Library not found')
      throw error
    }
    check(library?.id === libraryId, 404, 'Library not found')
    const index = current.libraries.findIndex((entry) => entry?.libraryId === libraryId)
    const override = index === -1 ? null : current.libraries[index]
    const revision = digest(salt + JSON.stringify(['library', libraryId, override ?? current.options]))
    return { ...current, library, index, override, revision }
  }

  function view({ stored, options, revision }) {
    return {
      revision,
      providers: providers.map((definition) => providerView(definition, stored[definition.key])),
      fieldOrder: orderView(options),
      choices: choices(),
    }
  }

  function libraryView({ stored, options, library, override, revision }) {
    return {
      revision,
      library: { id: library.id, name: library.name ?? null },
      inherited: !override,
      settings: refreshView(override ?? options),
      defaults: refreshView(options),
      providers: providers.map((definition) => providerView(definition, stored[definition.key])),
      choices: { ...choices(), replaceModes },
    }
  }

  async function writeLibrary(client, libraryId, body, remove) {
    const current = await loadLibrary(client, libraryId, true)
    check(body.revision === current.revision, 409, 'Reload library metadata settings before saving changes')
    if (remove && !current.override) return libraryView(current)
    let next
    if (remove) next = current.libraries.filter((entry) => entry?.libraryId !== libraryId)
    else {
      const entry = libraryUpdate(current.override ?? current.options, libraryId, body)
      next = current.index === -1 ? [...current.libraries, entry] : current.libraries.with(current.index, entry)
    }
    await client.put('settings', [{ name: 'LIBRARY_METADATA_REFRESH_OPTIONS', value: next }])
    return libraryView(await loadLibrary(client, libraryId))
  }

  return async function manage(client, method, section, body, libraryId) {
    if (section === 'library') {
      if (method === 'GET') return libraryView(await loadLibrary(client, libraryId))
      check(method === 'PATCH' || method === 'DELETE', 405)
    } else {
      if (method === 'GET') return view(await load(client))
      check(method === 'PATCH', 405)
      check(['providers', 'order'].includes(section), 404)
    }
    check(body && typeof body === 'object' && !Array.isArray(body))
    check(!updating, 409, 'Another metadata settings change is in progress')
    updating = true
    try {
      if (section === 'library') return await writeLibrary(client, libraryId, body, method === 'DELETE')
      const current = await load(client, true)
      check(body.revision === current.revision, 409, 'Reload metadata settings before saving changes')
      const change = section === 'providers'
        ? { name: 'METADATA_PROVIDER_SETTINGS', value: providerUpdate(current.stored, body) }
        : { name: 'QUICK_BOOK_MATCH', value: orderUpdate(current.options, body) }
      await client.put('settings', [change])
      return view(await load(client))
    } finally {
      updating = false
    }
  }
}
