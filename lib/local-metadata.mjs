import { ratingKeys } from './provider-ratings.mjs'
import { rolesFor } from './comic-credits.mjs'
import { check, digest, integer } from './common.mjs'
import { audibleDomains } from './edition-providers.mjs'
import { sourcesFor } from './metadata-sources.mjs'

const builtins = { OpenLibrary: 'Open Library', AppleBooks: 'Apple Books', GoogleBooks: 'Google Books', Audible: 'Audible' }
const fields = ['title', 'subtitle', 'description', 'authors', 'publisher', 'publishedDate', 'language', 'pageCount',
  'seriesName', 'seriesNumber', 'seriesTotal', 'categories', 'tags', 'isbn13', 'isbn10', 'openlibraryId', 'applebooksId',
  'googleId', 'audibleId', 'narrator']
const lockFields = [...fields, ...ratingKeys, 'moods', 'ageRating', 'contentRating']

export function metadataLocks(row) {
  const metadata = JSON.parse(row.metadata)
  return {
    revision: digest(JSON.stringify([row.id, row.metadata])),
    fields: Object.fromEntries([...lockFields, ...Object.keys(rolesFor(row.type)),
      row.type === 'AUDIOBOOK' ? 'audiobookCover' : 'cover'].map(key => [key, metadata[key + 'Locked'] === true])),
  }
}

export function updateLocks(row, metadata, locks) {
  const saved = metadataLocks(row)
  check(locks?.revision === saved.revision, 409, 'These details changed. Reopen this book before saving.')
  check(locks.fields && typeof locks.fields === 'object' && !Array.isArray(locks.fields))
  for (const [key, value] of Object.entries(locks.fields)) {
    check(Object.hasOwn(saved.fields, key) && typeof value === 'boolean', 400, 'Invalid metadata lock')
    if (value) metadata[key + 'Locked'] = true
    else delete metadata[key + 'Locked']
  }
}

const replaceModes = ['REPLACE_MISSING', 'REPLACE_WHEN_PROVIDED']
const coverProviders = ['Audible', 'GoogleBooks', 'AppleBooks', 'OpenLibrary']
const artworkDefaults = { coverMode: 'off', coverOrder: coverProviders }
const flags = ['includeRatings', 'mergeCategories', 'reviewBeforeApply', 'autoMatch', 'allowCoverSearch', 'allowChapterSearch']
const perField = fn => Object.fromEntries(fields.map(field => [field, fn(field)]))

function validateFields(changes, validate) {
  check(changes && typeof changes === 'object' && !Array.isArray(changes) && Object.keys(changes).length)
  for (const [field, value] of Object.entries(changes)) {
    check(fields.includes(field), 400, 'Unsupported metadata field')
    check(validate(value), 400, 'Invalid metadata preference')
  }
}

export function localMetadata(db, plugins, accounts, googleConfigured, canFetchArtwork) {
  db.exec('CREATE TABLE IF NOT EXISTS local_metadata_settings(scope INTEGER PRIMARY KEY, owner INTEGER NOT NULL, data TEXT NOT NULL)')
  const read = db.prepare('SELECT * FROM local_metadata_settings WHERE scope=?')
  const write = db.prepare('INSERT OR REPLACE INTO local_metadata_settings VALUES(?,?,?)')
  const libraryById = db.prepare('SELECT id,name FROM local_libraries WHERE id=?')
  const clear = db.prepare('DELETE FROM local_metadata_settings WHERE scope=?')
  const defaultsByField = {
    googleId: ['GoogleBooks'], audibleId: ['Audible'], narrator: ['Audible'],
    openlibraryId: ['OpenLibrary'], applebooksId: ['AppleBooks'],
  }
  const defaultOrder = perField(field => defaultsByField[field] ?? Object.keys(builtins))
  const choices = { coverProviders: canFetchArtwork ? coverProviders : [], fields, maxPerField: 4, replaceModes, settings: { Audible: { domain: audibleDomains } } }

  function requireAdmin(user) {
    const account = accounts.get(user)
    check(account?.permissions.admin && !account.permissions.demoUser, 403, 'Administrator access required')
  }

  function policy(id) {
    const saved = JSON.parse(read.get(0)?.data ?? '{}')
    const providers = [
      ...Object.entries(builtins).map(([id, label]) => ({
        id, label, enabled: saved[id] === true, active: saved[id] === true && (id !== 'GoogleBooks' || googleConfigured),
        settings: id === 'Audible' ? { domain: saved.audibleDomain ?? 'com' } : {}, credential: null,
        ...(id === 'GoogleBooks' && { configured: googleConfigured }),
      })),
      ...plugins.metadataSources().map(plugin => ({ ...plugin, enabled: true, active: true, settings: {}, credential: null })),
    ]
    const defaults = {
      ...artworkDefaults, fieldOrder: { ...defaultOrder, ...saved.fields }, enabledFields: perField(() => true),
      replaceMode: 'REPLACE_MISSING', mergeCategories: false, reviewBeforeApply: true, autoMatch: false, allowCoverSearch: true,
    }
    const base = { standalone: true, providers, choices: { ...choices, providers: providers.map(row => row.id) } }
    const revision = digest(JSON.stringify([saved, providers]))
    if (!id) return { ...base, fieldOrder: defaults.fieldOrder, revision }
    const library = libraryById.get(integer(id))
    check(library, 404, 'Library unavailable')
    const row = read.get(id)
    const settings = row ? { ...artworkDefaults, allowCoverSearch: true, ...JSON.parse(row.data) } : defaults
    if (row) {
      for (const field of fields) {
        settings.fieldOrder[field] ??= []
        settings.enabledFields[field] ??= false
      }
    }
    const { coverMode, coverOrder, ...textSettings } = settings
    // Preserve existing schedule and job revisions until artwork settings change.
    const applied = coverMode === 'off' && JSON.stringify(coverOrder) === JSON.stringify(coverProviders)
      ? textSettings : settings
    return { ...base, library, defaults, settings: { allowChapterSearch: false, ...settings }, inherited: !row,
      revision: digest(JSON.stringify([id, applied, row?.owner, providers])) }
  }

  function manage(client, method, section, body, id) {
    requireAdmin(client.user)
    const view = policy(id)
    if (method === 'GET') return view
    check(body?.revision === view.revision, 409, 'Reload metadata settings before saving changes')
    const validOrder = order => Array.isArray(order) && order.length <= choices.maxPerField &&
      new Set(order).size === order.length && order.every(key => view.choices.providers.includes(key))
    if (section === 'library') {
      if (method === 'DELETE') {
        clear.run(id)
        return policy(id)
      }
      const allowed = ['revision', 'fieldOrder', 'enabledFields', 'replaceMode', 'coverMode', 'coverOrder', ...flags]
      check(method === 'PATCH' && Object.keys(body).every(key => allowed.includes(key)) && Object.keys(body).length > 1)
      const settings = structuredClone(view.settings)
      if (body.fieldOrder !== undefined) {
        validateFields(body.fieldOrder, validOrder)
        Object.assign(settings.fieldOrder, body.fieldOrder)
      }
      if (body.enabledFields !== undefined) {
        validateFields(body.enabledFields, value => typeof value === 'boolean')
        Object.assign(settings.enabledFields, body.enabledFields)
      }
      if (body.replaceMode !== undefined) {
        check(replaceModes.includes(body.replaceMode), 400, 'Choose how to refresh existing values')
        settings.replaceMode = body.replaceMode
      }
      for (const flag of flags) if (body[flag] !== undefined) {
        check(typeof body[flag] === 'boolean')
        if (flag === 'includeRatings' && !body[flag]) delete settings.includeRatings
        else settings[flag] = body[flag]
      }
      if (body.coverMode !== undefined) {
        check(['off', 'missing', 'replace'].includes(body.coverMode), 400, 'Choose a cover refresh mode')
        settings.coverMode = body.coverMode
      }
      if (body.coverOrder !== undefined) {
        check(validOrder(body.coverOrder) && body.coverOrder.every(id => coverProviders.includes(id)), 400, 'Invalid cover providers')
        settings.coverOrder = body.coverOrder
      }
      if (settings.coverMode !== 'off') {
        check(canFetchArtwork || (settings.coverMode === view.settings.coverMode && body.coverOrder === undefined), 400, 'Cover refresh requires the image encoder')
        check(settings.coverOrder.length, 400, 'Choose at least one cover provider')
      }
      if (settings.autoMatch) check(sourcesFor(settings, view.providers, false).length, 400,
        'Enable a library-wide provider and select it for fields or covers')
      if (!settings.allowChapterSearch) delete settings.allowChapterSearch
      write.run(id, client.user, JSON.stringify(settings))
    } else {
      const saved = JSON.parse(read.get(0)?.data ?? '{}')
      check(method === 'PATCH', 405)
      if (section === 'providers') {
        const keys = ['revision', 'id', 'enabled']
        if (body.id === 'Audible') keys.push('domain')
        check(Object.keys(body).every(key => keys.includes(key)) &&
          typeof body.id === 'string' && Object.hasOwn(builtins, body.id) && typeof body.enabled === 'boolean')
        if (body.id === 'GoogleBooks' && body.enabled)
          check(googleConfigured, 400, 'Configure ENVE_GOOGLE_BOOKS_KEY_FILE before enabling Google Books.')
        if (body.domain !== undefined) {
          check(audibleDomains.includes(body.domain), 400, 'Choose an Audible region')
          saved.audibleDomain = body.domain
        }
        saved[body.id] = body.enabled
      } else {
        check(section === 'order' && Object.keys(body).every(key => ['revision', 'fields'].includes(key)))
        validateFields(body.fields, validOrder)
        saved.fields = { ...saved.fields, ...body.fields }
      }
      write.run(0, client.user, JSON.stringify(saved))
    }
    return policy(id)
  }

  function automaticOwner(library) {
    const row = read.get(library)
    if (row && JSON.parse(row.data).autoMatch && accounts.get(row.owner)?.permissions.admin) return row.owner
  }
  function allowCoverSearch(library) {
    return JSON.parse(read.get(0)?.data ?? '{}').OpenLibrary === true &&
      JSON.parse(read.get(library)?.data ?? '{}').allowCoverSearch !== false
  }

  function chapterRegion(library) {
    if (JSON.parse(read.get(library)?.data ?? '{}').allowChapterSearch !== true) return
    const domain = JSON.parse(read.get(0)?.data ?? '{}').audibleDomain ?? 'com'
    return ({ com: 'us', 'co.uk': 'uk', 'com.au': 'au', 'co.jp': 'jp' })[domain] ?? domain
  }

  function refreshPolicy(library) {
    const view = policy(library)
    if (!canFetchArtwork) view.settings.coverOrder = []
    return view
  }

  return { manage, policy: refreshPolicy, requireAdmin, automaticOwner, allowCoverSearch, chapterRegion }
}
