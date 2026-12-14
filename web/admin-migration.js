import { ratingKeys, ratingFields, ratingText } from './provider-ratings.js'
import { creditRoles } from './comic-credits.js'
import { transferHistory } from './transfer-history.js'
import { grantHistory, permissionNames } from './migration-grants.js'
import { applyDecision, checkLibrary, findReportRow } from './migration-report.js'

const base = '/enve/admin/migration'
const numbers = new Intl.NumberFormat()
const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
const sizes = units.map((unit, index) => new Intl.NumberFormat(undefined,
  { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: index ? 1 : 0 }))
const statusLabels = { ready: 'Ready', review: 'Review', skipped: 'Skipped', unsupported: 'Unsupported', copied: 'Already copied' }
const outcomeLabels = { copied: 'Copied', existing: 'Already in Enve', review: 'Needs review', failed: 'Failed' }
const coverNotes = {
  copied: 'Source cover copied.',
  missing: 'The source has no cover. Kept any cover from the copied files.',
  unavailable: 'Could not read the source cover. Kept any cover from the copied files.',
  supplementary: 'Supplements keep the cover from their own file.',
  unchanged: 'Already in Enve. Its current cover was left unchanged.',
}
const kinds = { audio: 'Audiobook', ebook: 'Ebook' }
const auditLabels = { ...statusLabels, hidden: 'Hidden', external: 'Scanned folder' }
const auditLimit = 25
const integrityLabels = { verified: 'Files verified', missing: 'Files missing', damaged: 'Files damaged',
  changed: 'Files changed', unavailable: 'Files unavailable' }
const integrityFailures = ['missing', 'damaged', 'changed', 'unavailable']
const readerLabels = { additional: 'Destination only', limited: 'Source restrictions', ambiguous: 'Ambiguous username',
  missing: 'No local account', blocked: 'No destination access', matched: 'Same username',
  linked: 'Linked reader', stale: 'Link needs review', unavailable: 'Link unavailable' }
const readerTones = { matched: 'ready', linked: 'ready', unavailable: 'failed' }
const linkStates = new Set(['linked', 'stale', 'unavailable'])
const linkScope = 'This only records the match for your administrator account and these two libraries. Each Enve account can link to one source reader. Changing or removing a link leaves access and reading history intact. To revoke a grant, use Reader access grants.'
const grantLimit = 25
const moments = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const batchLimit = 500
const batchPages = 20
const searchPages = 20
const guides = {
  audiobookshelf: {
    intro: 'Copy audiobook and ebook files from one Audiobookshelf library into Enve managed storage. The original files stay in place. This step keeps Enve permissions and leaves personal history for each reader to import separately.',
    after: 'New copies include available series, tags and descriptions. Use Import catalog metadata in Discover → Table to review covers or update existing copies. Each reader can use Import reading data with their own key. Exact positions and audio bookmarks require download access in Enve.',
  },
  grimmory: {
    intro: 'Copy book files and basic metadata from one Grimmory library into Enve managed storage. The original files stay in place. Reading progress and Grimmory accounts are not transferred.',
    login: 'Sign in with a local Grimmory account that has download permission. Use the local account password. Enve Library passes it to Grimmory once and does not keep it.',
    after: 'Only media files and basic metadata were copied. Reading progress, accounts and their permissions stay in Grimmory. Grant access to the copied editions here.',
  },
  enve: {
    intro: 'Copy audiobook and ebook files from one library on another Enve Library into this server’s managed storage. The original files stay in place. This step keeps this server’s permissions and leaves personal reading data for each reader to bring over separately.',
    login: 'Sign in with an account that can download from the libraries you want to move. Enve Library passes the password to that server once and does not keep it.',
    after: 'To bring reading data across, export the full catalog JSON from the other Enve Library with reading data for each reader, then import it here in Discover → Table. Exact positions are restored only after Enve verifies the copied files match.',
  },
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

function plural(value, one, many = one + 's') {
  return `${numbers.format(value)} ${value === 1 ? one : many}`
}

function integritySummary(integrity) {
  const failed = integrityFailures.reduce((sum, name) => sum + integrity[name], 0)
  if (!failed && !integrity.verified) return 'No managed copies to verify.'
  if (!failed) return `Destination files matched for ${plural(integrity.verified, 'edition')}.`
  return `${plural(failed, 'edition')} failed destination file verification · ` + integrityFailures.filter((name) => integrity[name])
    .map((name) => `${integrityLabels[name]} ${numbers.format(integrity[name])}`).join(' · ') +
    `. ${plural(integrity.verified, 'edition')} matched.`
}

function size(bytes) {
  let value = bytes
  let index = 0
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000
    index++
  }
  return index ? sizes[index].format(value) : plural(bytes, 'byte')
}

function button(label, style) {
  return el('button', { type: 'button', className: 'btn btn-' + style, textContent: label })
}

function tag(text, tone) {
  const node = el('span', { className: 'migration-tag', textContent: text })
  node.dataset.tone = tone
  return node
}

function field(label, control, hint) {
  return el('div', { className: 'migration-field' }, el('label', { htmlFor: control.id, textContent: label }), control, hint)
}

function options(select, rows) {
  select.replaceChildren(el('option', { value: '', textContent: 'Choose a library' }),
    ...rows.map((row) => el('option', { value: String(row.id), textContent: row.name })))
}

function address(origin) {
  const url = new URL(origin)
  return { host: url.host, full: url.origin + url.pathname.replace(/\/+$/, '') }
}

const selectable = (item) => item.status === 'ready' || item.status === 'review'
const supplemental = (item) => item.supplementary === true
const keyOf = (item) => item.kind + ':' + item.itemId
const supplementNote = 'Copies as its own ebook, separate from this title. No reading history is carried over automatically.'
const entryOf = (item, page) => ({ itemId: item.itemId, kind: item.kind, revision: item.revision, bytes: item.bytes,
  title: item.title, page, ...(supplemental(item) && { supplementary: true }) })

function kindOptions(select, supplements) {
  select.replaceChildren(el('option', { value: '', textContent: 'Ebooks and audiobooks' }),
    el('option', { value: 'ebook', textContent: 'Ebooks only' }),
    el('option', { value: 'audio', textContent: 'Audiobooks only' }),
    ...(supplements ? [el('option', { value: 'supplement', textContent: 'Supplements only' })] : []))
}

export async function recoverSelection(entries, view, preview, prior) {
  const missing = new Map(prior?.missing ?? entries.map(entry => [entry.revision, entry.page]))
  const checked = new Set(prior?.checked)
  const restored = new Map(prior?.restored)
  const unavailable = new Set(prior?.unavailable)
  let first, selectedPage, gone = prior?.gone ?? 0, moved = prior?.moved ?? 0

  async function checkPage(page) {
    if (!missing.size || checked.has(page) || page < 0 || page >= (first ?? view).pages) return
    checked.add(page)
    const next = await preview(page)
    first ??= next
    const baseline = prior ?? first
    if (next.page !== page || next.destination.audienceRevision !== baseline.destination.audienceRevision ||
        next.total !== baseline.total || next.pages !== baseline.pages)
      throw Object.assign(new Error('The audience or source library changed during the search. Preview again.'), { status: 409 })
    for (const item of next.items) {
      const from = missing.get(item.revision)
      if (from === undefined) continue
      missing.delete(item.revision)
      if (selectable(item)) {
        selectedPage ??= next
        restored.set(keyOf(item), entryOf(item, page))
        if (from !== page) moved++
      } else {
        gone++
        unavailable.add(page + 1)
      }
    }
  }

  let cursor = prior?.cursor ?? 0
  if (prior) {
    const limit = checked.size + searchPages
    while (missing.size && checked.size < limit && cursor < prior.pages) await checkPage(cursor++)
  } else {
    const savedPages = [...new Set(missing.values())].sort((a, b) => a - b)
    for (const page of savedPages) await checkPage(page)
    await checkPage(view.page)
    for (const page of new Set(missing.values())) {
      await checkPage(page + 1)
      await checkPage(Math.min(page - 1, (first ?? view).pages - 1))
    }
  }
  const { total, pages, destination } = first ?? view
  const remaining = pages - checked.size
  const continuation = missing.size && remaining > 0 ? { cursor, total, pages, remaining, checked, restored,
    destination: { audienceRevision: destination.audienceRevision }, missing, moved, gone, unavailable } : null
  return { restored, moved, first: selectedPage ?? first, gone, unavailable, missing: missing.size, continuation,
    unresolved: new Set([...missing.values()].map(page => page + 1)) }
}

const conflict = (message) => Object.assign(new Error(message), { status: 409 })

export async function selectReady({ view, picked, kind, preview }) {
  const additions = new Map()
  const visited = new Set()
  const spanned = new Set([...picked.values()].map(entry => entry.page))
  const totals = { skipped: 0, filtered: 0, already: 0, supplements: 0 }
  let page = view.page, checked = 0, last, stop = 'end', left = 0
  for (; page < view.pages; page++) {
    if (checked === batchPages) {
      stop = 'pages'
      break
    }
    const next = await preview(page)
    checked++
    if (next.page !== page || next.total !== view.total || next.pages !== view.pages ||
        next.destination.audienceRevision !== view.destination.audienceRevision ||
        next.source?.username !== view.source?.username || next.source?.name !== view.source?.name ||
        (next.batch?.version ?? null) !== (view.batch?.version ?? null) ||
        (next.batch?.entries.length ?? 0) !== (view.batch?.entries.length ?? 0))
      throw conflict('The audience, source library or saved selection changed. Preview again.')
    last = next
    const counts = { skipped: 0, filtered: 0, already: 0, supplements: 0 }
    const ready = []
    for (const item of next.items) {
      const key = keyOf(item)
      if (visited.has(key)) throw conflict('A source edition appeared twice. Preview again.')
      visited.add(key)
      const mine = picked.get(key)
      if (mine) {
        if (mine.revision !== item.revision || !selectable(item)) throw conflict(`${item.title} changed since it was selected. Preview again.`)
        counts.already++
      } else if (kind === 'supplement' ? !supplemental(item) : kind && item.kind !== kind) counts.filtered++
      else if (item.status !== 'ready') counts.skipped++
      else if (kind !== 'supplement' && supplemental(item)) counts.supplements++
      else ready.push(item)
    }
    if (ready.length) {
      if (picked.size + additions.size + ready.length > batchLimit) stop = 'limit'
      else if (!spanned.has(page) && spanned.size >= batchPages) stop = 'span'
      if (stop !== 'end') {
        left = ready.length
        break
      }
      spanned.add(page)
      for (const item of ready) additions.set(keyOf(item), entryOf(item, page))
    }
    for (const name in totals) totals[name] += counts[name]
  }
  return { additions, ...totals, checked, last, stop, left, next: stop === 'end' ? null : page, remaining: view.pages - page }
}

function identifiers(entry) {
  return [entry.isbn13 && 'ISBN ' + entry.isbn13, entry.audibleId && 'Audible ' + entry.audibleId,
    entry.applebooksId && 'Apple Books ' + entry.applebooksId, entry.googleId && 'Google Books ' + entry.googleId, entry.publisher,
    entry.narrator?.length && 'Read by ' + entry.narrator.join(', ')].filter(Boolean).join(' · ')
}

function catalogDetails(item) {
  const catalog = item.catalog
  if (!catalog) return null
  const list = (values) => values?.length ? values.join(', ') : ''
  const series = catalog.seriesName && (catalog.seriesNumber != null
    ? `${catalog.seriesName} · Book ${catalog.seriesNumber}` : catalog.seriesName)
  const rows = [
    ['Subtitle', catalog.subtitle],
    ['Series', series],
    ['Narrated by', list(catalog.narrator)],
    ...Object.entries(creditRoles).map(([key, label]) => [label, list(catalog[key])]),
    ...ratingKeys.map(key => [ratingFields[key], ratingText(key, catalog[key])]),
    ['Publisher', catalog.publisher],
    ['Published', catalog.publishedDate],
    ['Language', catalog.language],
    ['Genres', list(catalog.categories)],
    ['Tags', list(catalog.tags)],
    ['Description', catalog.description],
  ].filter(([, value]) => value)
  if (!rows.length) return null
  return el('details', { className: 'migration-compare' },
    el('summary', { textContent: 'Catalog details' }),
    el('div', { className: 'migration-compare-body' },
      el('dl', { className: 'migration-facts' }, ...rows.map(([term, value]) =>
        el('div', {}, el('dt', { textContent: term }), el('dd', { textContent: value }))))))
}

function comparisonOf({ total, source, matches }) {
  if (!matches.length) return null
  const own = identifiers(source)
  const list = el('ul', { className: 'migration-matches' }, ...matches.map((match) => el('li', {},
    el('div', { className: 'migration-head' }, el('strong', { textContent: match.title }), match.hidden && tag('Hidden', 'review')),
    el('small', { textContent: [match.authors.join(', '), match.format, plural(match.files, 'file'), size(match.bytes)].filter(Boolean).join(' · ') }),
    el('small', { textContent: identifiers(match) }),
    match.reasons.length > 0 && el('small', { className: 'migration-why', textContent: match.reasons.join(' · ') }))))
  return el('details', { className: 'migration-compare' },
    el('summary', { textContent: `Compare with ${plural(total, 'local edition')}` }),
    el('div', { className: 'migration-compare-body' },
      own ? el('p', { className: 'migration-hint', textContent: 'This edition · ' + own }) : null,
      list,
      total > matches.length && el('p', { className: 'migration-hint', textContent: `Showing ${numbers.format(matches.length)} of ${numbers.format(total)}.` }),
      el('p', { className: 'migration-hint', textContent: 'Enve checks the file contents during transfer. Identical files reuse the local edition. Different files get a separate edition.' })))
}

export function adminMigration({ $, call, status, release }) {
  const root = $('#admin-migration')
  const picked = new Map()
  const grantPicks = new Set()
  let ui, scope, controller, listeners, loader, apiKey, connection, provider, sources, view, target, audience, boxes, decisions, focusNext, saved, report, linker
  let recovery, grantBoxes, grantBar, grantReview, job, audit
  let chosen = { source: '', destination: '' }
  let busy = false, running = false, stopping = false, polling = false, stale = false, generation = 0, reported = 0

  const live = (current) => current && current === scope && !current.aborted
  const keyed = () => provider.id === 'audiobookshelf'
  const access = () => apiKey ? { apiKey } : { source: provider.id, connection }
  const closed = () => apiKey ? 'The API key was cleared.' : `Signed out of ${provider.name}.`
  const kit = { el, button, tag, plural, size, moments, numbers }
  const history = transferHistory({ base, call, status, kit,
    blocked: () => busy || running || grants.writing(), notify: () => ui && controls(), changed: invalidate,
    rolledBack() {
      invalidate()
      grants.refresh()
    } })
  const grants = grantHistory({ base, call, status, kit,
    blocked: () => busy || running || history.writing(), notify: () => ui && controls(), changed: invalidate })
  const writes = () => history.writing() || grants.writing()

  function build() {
    const heading = el('h3', { id: 'admin-migration-title', tabIndex: -1, textContent: 'Move media into Enve Library' })
    const intro = el('p', { className: 'migration-hint', textContent: 'Choose where to move media from. Enve Library only connects to servers configured by its operator.' })

    const sourceList = el('div', { className: 'migration-sources' })
    const retry = button('Try again', 'ghost btn-small')
    retry.hidden = true
    const from = el('fieldset', { className: 'migration-step' },
      el('legend', { textContent: 'Move from' }), sourceList, retry)

    const keyHost = el('p', { className: 'migration-host' })
    const key = el('input', { type: 'password', id: 'admin-migration-key', autocomplete: 'new-password', maxLength: 4096, spellcheck: false, autocapitalize: 'off', required: true })
    const keyHint = el('small', { id: 'admin-migration-key-hint', textContent: 'Use a key with download permission. Enve sends it to the configured Audiobookshelf server and keeps it in memory only.' })
    key.setAttribute('aria-describedby', keyHint.id)
    const connect = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Connect' })
    const connectForm = el('form', { className: 'migration-step', hidden: true },
      el('h4', { textContent: '1. Connect' }), keyHost,
      el('label', { htmlFor: key.id, textContent: 'Audiobookshelf API key' }),
      el('div', { className: 'migration-inline' }, key, connect), keyHint)

    const loginHost = el('p', { className: 'migration-host' })
    const username = el('input', { type: 'text', id: 'admin-migration-username', name: 'migration-source-username', autocomplete: 'off', maxLength: 256, spellcheck: false, autocapitalize: 'off', required: true })
    const password = el('input', { type: 'password', id: 'admin-migration-password', name: 'migration-source-password', autocomplete: 'new-password', maxLength: 2048, required: true })
    const loginHint = el('small', { id: 'admin-migration-login-hint' })
    password.setAttribute('aria-describedby', loginHint.id)
    const signIn = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Sign in' })
    const loginForm = el('form', { className: 'migration-step', hidden: true },
      el('h4', { textContent: '1. Connect' }), loginHost,
      el('div', { className: 'admin-grid' }, field('Username', username), field('Password', password)),
      loginHint, el('div', { className: 'migration-actions' }, signIn))

    const disconnect = button('Disconnect', 'ghost btn-small')
    const sessionText = el('span')
    const session = el('div', { className: 'migration-session', hidden: true }, sessionText, disconnect)

    const source = el('select', { id: 'admin-migration-source', required: true })
    const destination = el('select', { id: 'admin-migration-destination', required: true })
    const preview = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Preview' })
    const fromField = field('From', source)
    const choose = el('form', { className: 'migration-step', hidden: true },
      el('h4', { textContent: '2. Choose libraries' }),
      el('div', { className: 'admin-grid' },
        fromField, field('Into Enve library', destination)),
      el('small', { className: 'migration-hint', textContent: 'Preview titles and expand Catalog details to review the fields that will accompany new files. No media is downloaded until you copy.' }),
      el('div', { className: 'migration-actions' }, preview))

    const itemsTitle = el('h4', { id: 'admin-migration-items-title', tabIndex: -1, textContent: '3. Pick editions' })
    const facts = el('dl', { className: 'migration-facts' })
    const selectPage = button('Select ready on this page', 'ghost btn-small')
    const clearPicks = button('Clear selection', 'ghost btn-small')
    const readyKind = el('select', { id: 'admin-migration-ready-kind' })
    kindOptions(readyKind, false)
    const supplementHint = el('small', { className: 'migration-hint', hidden: true, textContent:
      'Supplements are ebooks attached to an Audiobookshelf title. Bulk selection leaves them out. Check them one at a time or choose Supplements only.' })
    const selectAcross = button('Select ready across pages', 'ghost btn-small')
    const stopSelect = button('Stop selecting', 'ghost btn-small')
    stopSelect.hidden = true
    const selectMeter = el('progress', { hidden: true })
    selectMeter.setAttribute('aria-label', 'Pages checked')
    const selectNote = el('p', { id: 'admin-migration-select-note', className: 'migration-saved-note' })
    selectAcross.setAttribute('aria-describedby', selectNote.id)
    const across = el('div', { className: 'migration-field' },
      el('label', { htmlFor: readyKind.id, textContent: `Select ready editions from this page forward · up to ${batchPages} pages` }),
      el('div', { className: 'migration-inline' }, readyKind, selectAcross, stopSelect), supplementHint, selectMeter, selectNote)
    const checkTitle = el('strong', { id: 'admin-migration-check-title', textContent: 'Whole library check' })
    const checkHint = el('p', { id: 'admin-migration-check-hint', className: 'migration-hint', textContent:
      'Keep this tab open and pause changes to both libraries while Enve reads the catalog twice. Personal reading data stays private.' })
    const checkAll = button('Check whole library', 'ghost btn-small')
    checkAll.setAttribute('aria-describedby', checkHint.id)
    const verifyFiles = el('input', { type: 'checkbox', id: 'admin-migration-check-files' })
    const verifyHint = el('small', { id: 'admin-migration-check-files-hint', className: 'migration-hint', textContent:
      'Check each managed file and audio track against its current Enve checksum, including hidden copies. Source files are not compared. Large checks may time out.' })
    verifyFiles.setAttribute('aria-describedby', verifyHint.id)
    const verifyRow = el('label', { className: 'migration-check' }, verifyFiles, el('span', { textContent: 'Verify destination files' }))
    const stopCheck = button('Stop checking', 'ghost btn-small')
    stopCheck.hidden = true
    const checkMeter = el('progress', { hidden: true })
    checkMeter.setAttribute('aria-label', 'Preview pages checked')
    const checkNote = el('p', { className: 'migration-saved-note' })
    const checkBody = el('div', { className: 'migration-field' })
    const checkBox = el('section', { className: 'migration-saved' }, checkTitle, checkHint,
      el('div', { className: 'migration-toolbar' }, checkAll, verifyRow, stopCheck), verifyHint, checkMeter, checkNote, checkBody)
    checkBox.setAttribute('aria-labelledby', checkTitle.id)
    const refresh = button('Preview again', 'ghost btn-small')
    const items = el('ol', { className: 'migration-items' })
    items.setAttribute('aria-labelledby', itemsTitle.id)
    const previous = button('Previous', 'ghost btn-small')
    const next = button('Next', 'ghost btn-small')
    const pageLabel = el('span', { className: 'migration-hint' })
    const pager = el('nav', { className: 'migration-pager' }, previous, pageLabel, next)
    pager.setAttribute('aria-label', 'Preview pages')
    const savedTitle = el('strong', { id: 'admin-migration-saved-title', textContent: 'Saved selection' })
    const savedText = el('p', { id: 'admin-migration-saved-text' })
    const savedState = el('p', { className: 'migration-saved-state' })
    const savedNote = el('p', { className: 'migration-saved-note' })
    const save = button('Save selection', 'ghost btn-small')
    const resume = button('Resume saved', 'ghost btn-small')
    const more = button('Search more pages', 'ghost btn-small')
    const cancelSearch = button('Stop search', 'ghost btn-small')
    cancelSearch.hidden = more.hidden = true
    const discard = button('Discard saved', 'ghost btn-small')
    for (const node of [save, resume, more, discard]) node.setAttribute('aria-describedby', savedText.id)
    const savedBox = el('section', { className: 'migration-saved' }, savedTitle, savedText, savedState, savedNote,
      el('div', { className: 'migration-toolbar' }, save, resume, more, cancelSearch, discard))
    savedBox.setAttribute('aria-labelledby', savedTitle.id)
    const review = el('section', { className: 'migration-step', hidden: true },
      el('div', { className: 'migration-head' }, itemsTitle, refresh), facts, savedBox,
      el('div', { className: 'migration-toolbar' }, selectPage, clearPicks), across, checkBox, items, pager)

    const audienceText = el('p', { className: 'migration-hint' })
    const readers = el('ul', { className: 'migration-readers' })
    const compare = button('Compare reader access', 'ghost btn-small')
    const comparison = el('section', { className: 'migration-comparison', hidden: true })
    const consent = el('input', { type: 'checkbox', id: 'admin-migration-consent' })
    const consentText = el('span')
    const consentRow = el('label', { className: 'migration-check' }, consent, consentText)
    const covers = el('input', { type: 'checkbox', id: 'admin-migration-covers' })
    const coversHint = el('small', { id: 'admin-migration-covers-hint', className: 'migration-hint', textContent: 'Use source artwork for new editions. Existing copies keep their covers. If artwork is missing or unreadable, Enve keeps any embedded cover.' })
    covers.setAttribute('aria-describedby', coversHint.id)
    const coversBox = el('div', { className: 'migration-field', hidden: true },
      el('label', { className: 'migration-check' }, covers, el('span', { textContent: 'Copy source covers' })), coversHint)
    const space = el('p', { className: 'migration-space' })
    const blocker = el('small', { className: 'migration-hint', id: 'admin-migration-blocker' })
    const copy = button('Copy editions', 'primary')
    copy.setAttribute('aria-describedby', blocker.id)
    const stop = button('Stop after this edition', 'ghost')
    const check = button('Check progress', 'ghost')
    stop.hidden = check.hidden = true
    const meter = el('progress', { hidden: true })
    meter.setAttribute('aria-label', 'Copy progress')
    const confirm = el('section', { className: 'migration-step', hidden: true },
      el('h4', { textContent: '4. Confirm and copy' }),
      el('p', { className: 'migration-hint', textContent: `Enve Library copies up to ${numbers.format(batchLimit)} editions, one at a time, on the server. Closing this screen does not stop the queue. Return here to follow or stop it. When the queue ends, Enve Library closes the source connection. Save your selection to resume after a restart. New recordings keep valid source chapters.` }),
      audienceText, readers, compare, comparison, consentRow, coversBox, space,
      el('div', { className: 'migration-actions' }, blocker, copy))

    const resultsTitle = el('h4', { id: 'admin-migration-results-title', tabIndex: -1, textContent: 'Results' })
    const summary = el('p', { className: 'migration-summary' })
    const outcomes = el('ol', { className: 'migration-items' })
    outcomes.setAttribute('aria-labelledby', resultsTitle.id)
    const after = el('p', { className: 'migration-hint' })
    const results = el('section', { className: 'migration-step', hidden: true },
      resultsTitle, summary, meter, el('div', { className: 'migration-actions' }, stop, check), outcomes, after)

    root.replaceChildren(el('div', { className: 'admin-form-heading' }, heading), intro,
      from, connectForm, loginForm, session, choose, review, confirm, results)
    return { heading, intro, sourceList, retry, from, keyHost, loginHost, username, password, loginHint, signIn, loginForm,
      sessionText, fromLabel: fromField.querySelector('label'), after,
      key, connect, connectForm, disconnect, session, source, destination, preview, choose,
      itemsTitle, facts, selectPage, clearPicks, readyKind, supplementHint, selectAcross, stopSelect, selectMeter, selectNote,
      checkAll, verifyFiles, stopCheck, checkMeter, checkNote, checkBody, refresh, items, previous, next, pageLabel, pager, review,
      savedText, savedState, savedNote, save, resume, more, cancelSearch, discard,
      audienceText, readers, compare, comparison, consent, consentText, consentRow, covers, coversBox, space, blocker, copy, stop, check, meter, confirm,
      resultsTitle, summary, outcomes, results }
  }

  function required() {
    let bytes = 0
    for (const entry of picked.values()) bytes += entry.bytes
    return bytes
  }

  function reason() {
    if (!view) return 'Preview titles to continue.'
    if (!picked.size) return 'Select editions to copy.'
    if (picked.size > batchLimit) return `Copy up to ${numbers.format(batchLimit)} editions at a time.`
    if (stale) return 'Preview again to check what changed before continuing.'
    const free = view.destination.availableBytes
    if (free != null && required() > free) return 'Not enough free space for this selection.'
    if (view.destination.readerCount && !ui.consent.checked) return 'Confirm who will be able to see the copied editions.'
    return ''
  }

  function unsaved() {
    if (!picked.size) return false
    if (!saved || saved.entries.length !== picked.size) return true
    const revisions = new Map(saved.entries.map(({ revision, page }) => [revision, page]))
    return [...picked.values()].some(entry => revisions.get(entry.revision) !== entry.page)
  }

  function saveReason() {
    if (stale) return 'Preview again before saving.'
    if (picked.size > batchLimit) return `Save up to ${numbers.format(batchLimit)} editions at a time.`
    if (new Set([...picked.values()].map((entry) => entry.page)).size > batchPages)
      return `A saved selection can span up to ${numbers.format(batchPages)} preview pages.`
    return ''
  }

  function renderSaved() {
    const count = saved?.entries.length ?? 0
    const pages = new Set(saved?.entries.map((entry) => entry.page)).size
    const when = saved && moments.format(new Date(saved.updatedAt))
    ui.savedText.textContent = !saved ? 'Nothing saved for these libraries. Save your picks to finish later, even after a restart.'
      : count ? `${plural(count, 'edition')} on ${plural(pages, 'preview page')} · saved ${when}.`
      : `Every saved edition has been copied · saved ${when}.`
    const changed = unsaved()
    const blocked = changed && saveReason()
    ui.savedState.textContent = blocked
      || (changed ? (saved ? 'Your current picks differ from the saved selection.' : 'Your current picks are not saved.')
      : picked.size ? 'Your current picks match the saved selection.' : '')
    ui.savedState.dataset.tone = blocked ? 'danger' : changed ? 'pending' : ''
  }

  function adopt(batch) {
    resetSearch()
    saved = batch
    if (view) view.batch = batch
    renderSaved()
  }

  function controls() {
    const idle = !busy && !running && !writes()
    for (const node of [ui.connect, ui.signIn, ui.retry, ui.disconnect, ui.source, ui.destination, ui.preview, ui.consent, ui.covers, ui.readyKind]) node.disabled = !idle
    for (const radio of ui.sourceList.querySelectorAll('input')) radio.disabled = !idle || Boolean(apiKey || connection)
    ui.compare.disabled = !idle || !view || stale
    for (const node of ui.comparison.querySelectorAll('button, input'))
      node.disabled = !idle || stale || (node === linker?.save && !linker.choice)
    for (const box of grantBoxes?.values() ?? []) box.disabled ||= !box.checked && grantPicks.size >= grantLimit
    if (grantBar) grantBar.review.disabled ||= !grantPicks.size
    if (grantReview) grantReview.apply.disabled ||= !grantReview.consent.checked
    ui.refresh.disabled = !idle || !view
    ui.previous.disabled = !idle || !view?.page
    ui.next.disabled = !idle || !view || view.page >= view.pages - 1
    ui.selectPage.disabled = !idle || !view?.items.some((item) => item.status === 'ready' && !supplemental(item) && !picked.has(keyOf(item)))
    ui.clearPicks.disabled = !idle || !picked.size
    ui.selectAcross.disabled = !idle || !view || stale || picked.size >= batchLimit
    ui.checkAll.disabled = !idle || !view || stale
    ui.verifyFiles.disabled = !idle
    if (audit) audit.navigation.querySelectorAll('button').forEach(node => { node.disabled = !idle })
    for (const node of ui.checkBody.querySelectorAll('[data-jump]')) node.disabled = !idle
    for (const box of boxes?.values() ?? []) box.disabled = !idle
    for (const action of decisions?.values() ?? []) action.disabled = !idle || stale
    ui.save.disabled = !idle || !view || !unsaved() || Boolean(saveReason())
    ui.resume.disabled = !idle || !view || !saved?.entries.length
    ui.more.hidden = !recovery || stale || !ui.cancelSearch.hidden
    ui.more.disabled = !idle
    ui.discard.disabled = !idle || !view || !saved || stale
    const blocked = reason()
    ui.blocker.textContent = running ? '' : blocked
    ui.copy.disabled = !idle || Boolean(blocked)
    ui.copy.hidden = running
    ui.stop.hidden = !running || !job
    ui.stop.disabled = stopping
    ui.stop.textContent = stopping ? 'Stopping after this edition…' : 'Stop after this edition'
    root.setAttribute('aria-busy', String(busy || running))
    history.controls()
    grants.controls()
  }

  function resetSearch() {
    recovery = undefined
    ui.savedNote.textContent = ui.selectNote.textContent = ''
  }

  function invalidate() {
    if (!view) return
    resetSearch()
    dropAudit('The libraries changed. Preview again and check the whole library for a current report.')
    stale = true
    ui.consent.checked = false
    closeLinker()
    closeGrant()
    renderSelection()
  }

  function renderSelection() {
    ui.selectNote.textContent = ''
    const bytes = required()
    const free = view.destination.availableBytes
    let supplements = 0
    for (const entry of picked.values()) if (entry.supplementary) supplements++
    ui.space.textContent = `${plural(picked.size, 'edition')} selected`
      + (supplements ? `, including ${plural(supplements, 'supplement')}` : '') + ` · ${size(bytes)} needed · `
      + (free == null ? 'free space unknown.' : `${size(free)} free in Enve managed storage.`)
    if (ui.covers.checked && picked.size > supplements) {
      ui.space.textContent += ' Covers may use up to ' + size((picked.size - supplements) * 2 * 1024 * 1024) + ' in the database.'
    }
    ui.space.dataset.tone = free != null && bytes > free ? 'danger' : ''
    ui.copy.textContent = picked.size ? `Copy ${plural(picked.size, 'edition')}` : 'Copy editions'
    renderSaved()
    controls()
  }

  function toggle(item, on) {
    resetSearch()
    if (on) picked.set(keyOf(item), picked.get(keyOf(item)) ?? entryOf(item, view.page))
    else picked.delete(keyOf(item))
  }

  function row(item, index) {
    const id = `admin-migration-item-${index}`
    const meta = [item.authors.join(', '), kinds[item.kind], item.format, plural(item.files, 'file'), size(item.bytes)]
    if (selectable(item) && item.chapterCount !== undefined)
      meta.push(item.chapterCount ? plural(item.chapterCount, 'source chapter') : 'Invalid chapter list · using file chapters')
    const detail = item.detail && el('small', { id: id + '-detail', className: 'migration-detail', textContent: item.detail })
    const supplement = supplemental(item) && el('small', { id: id + '-supplement', className: 'migration-hint', textContent: supplementNote })
    const node = el('li', { className: 'migration-item' })
    node.dataset.status = item.status
    let title
    if (selectable(item)) {
      const box = el('input', { type: 'checkbox', id, checked: picked.has(keyOf(item)) })
      const described = [supplement && supplement.id, detail && detail.id].filter(Boolean).join(' ')
      if (described) box.setAttribute('aria-describedby', described)
      box.onchange = () => { toggle(item, box.checked); renderSelection() }
      boxes.set(keyOf(item), box)
      node.append(box)
      title = el('label', { htmlFor: id, textContent: item.title })
    } else {
      node.append(el('span', { className: 'migration-gap' }))
      title = el('strong', { textContent: item.title })
    }
    let extra = null
    if (item.status === 'review' || item.status === 'skipped') {
      const skip = item.status === 'review'
      const action = button(skip ? 'Skip for 30 days' : 'Undo skip', 'ghost btn-small')
      action.setAttribute('aria-label', `${action.textContent}: ${item.title}`)
      action.onclick = () => decide(item, skip)
      decisions.set(keyOf(item), action)
      extra = el('div', { className: 'migration-review' }, item.comparison && comparisonOf(item.comparison), action)
    }
    node.append(el('div', { className: 'migration-text' }, title, supplement && tag('Supplement', 'supplement'),
      el('small', { textContent: meta.filter(Boolean).join(' · ') }), supplement, detail, catalogDetails(item), extra), tag(statusLabels[item.status], item.status))
    return node
  }

  function render(next) {
    let moved = ''
    if (saved !== undefined && (saved?.version ?? null) !== (next.batch?.version ?? null))
      moved = next.batch ? 'The saved selection was changed in another session.' : 'The saved selection was finished or discarded in another session.'
    resetSearch()
    if (audit && (audit.basis.total !== next.total || audit.basis.pages !== next.pages ||
        audit.basis.reportScope !== next.reportScope))
      dropAudit('The source or destination changed since the check. Check the whole library again.')
    view = next
    saved = next.batch
    const { source, destination } = next
    ui.compare.hidden = !source.canCompare
    report = linker = undefined
    resetGrants()
    ui.comparison.replaceChildren()
    ui.comparison.hidden = true
    ui.facts.replaceChildren(
      el('div', {}, el('dt', { textContent: 'From' }), el('dd', { textContent: `${source.name} · signed in as ${source.username}` })),
      el('div', {}, el('dt', { textContent: 'Into' }), el('dd', { textContent: destination.name })),
      el('div', {}, el('dt', { textContent: 'Source titles' }), el('dd', { textContent: numbers.format(next.total) })))

    let notice = ''
    const fingerprint = destination.audienceRevision
    if (audience !== fingerprint) {
      if (audience !== undefined && ui.consent.checked) notice = 'Who can open the destination changed. Review it and confirm again.'
      audience = fingerprint
      ui.consent.checked = false
    }
    const more = destination.readerCount - destination.readers.length
    ui.audienceText.textContent = destination.readerCount
      ? `${plural(destination.readerCount, 'account')} can already open ${destination.name}, including administrators. Every copied edition becomes visible to them.`
      : `No accounts can open ${destination.name} yet. Copied titles stay hidden until you grant access.`
    if (destination.invitationCount) ui.audienceText.textContent +=
      ' Access is also included in ' + plural(destination.invitationCount, 'pending invitation') + '.'
    ui.readers.replaceChildren(...destination.readers.map((name) => el('li', { textContent: name })))
    if (more > 0) ui.readers.append(el('li', { textContent: 'and ' + numbers.format(more) + ' more' }))
    ui.consentText.textContent = 'Share these editions with everyone who has access to this library.'
    ui.consentRow.hidden = !destination.readerCount
    ui.coversBox.hidden = !next.canCopyCovers
    if (!next.canCopyCovers) ui.covers.checked = false

    boxes = new Map()
    decisions = new Map()
    ui.items.replaceChildren(...next.items.map(row))
    if (!next.items.length) ui.items.append(el('li', { className: 'migration-hint', textContent: next.total ? 'No titles on this page.' : 'This library has no titles.' }))
    ui.pager.hidden = next.pages <= 1
    ui.pageLabel.textContent = `Page ${numbers.format(next.page + 1)} of ${numbers.format(next.pages)}`
    ui.review.hidden = ui.confirm.hidden = false
    renderSelection()
    return [notice, moved].filter(Boolean).join(' ')
  }

  async function task(message, failure, work) {
    const current = scope
    const seen = ++generation
    loader?.abort()
    loader = new AbortController()
    const { signal } = loader
    const guard = (value) => {
      if (!live(current) || seen !== generation) throw new DOMException('Superseded', 'AbortError')
      return value
    }
    const hadFocus = root.contains(document.activeElement)
    busy = true
    controls()
    status.textContent = message
    try {
      const result = await work((path, method, data, discard) => call(path, method, data, signal).then((value) => {
        if (discard && (!live(current) || seen !== generation)) discard(value)
        return guard(value)
      }), signal)
      status.textContent = guard(result)
    } catch (error) {
      if (!live(current) || seen !== generation || error.name === 'AbortError') return
      status.textContent = `${failure} ${error.message}`
    } finally {
      if (live(current) && seen === generation) {
        busy = false
        controls()
        const target = focusNext
        focusNext = undefined
        const lost = !document.activeElement || document.activeElement === document.body
        if (target) target.focus()
        else if (hadFocus && lost) ui.heading.focus({ preventScroll: true })
      }
    }
  }

  function loadSources() {
    const shown = ui
    shown.retry.hidden = true
    task('Loading migration sources…', 'Could not load migration sources.', async (fetch) => {
      let result
      try {
        result = await fetch(base + '/sources')
        sources = result.sources.filter((entry) => guides[entry.id])
      } catch (error) {
        shown.retry.hidden = false
        throw error
      }
      ui.sourceList.replaceChildren(...sources.map((entry) => {
        const radio = el('input', { type: 'radio', name: 'admin-migration-from', id: 'admin-migration-from-' + entry.id, value: entry.id })
        return el('label', { className: 'migration-source', htmlFor: radio.id }, radio,
          el('span', { className: 'migration-text' }, el('strong', { textContent: entry.name }),
            el('small', { textContent: address(entry.origin).full })))
      }))
      if (!sources.length) {
        ui.sourceList.append(el('p', { className: 'migration-hint', textContent: 'No migration sources are configured on this server.' }))
        return 'No migration sources are configured.'
      }
      if (result.queue) {
        const radio = [...ui.sourceList.querySelectorAll('input')].find(input => input.value === result.queue.source)
        if (radio) {
          radio.checked = true
          pick(result.queue.source)
          follow(result.queue)
          return status.textContent
        }
      }
      if (sources.length > 1) return `${plural(sources.length, 'source')} available. Choose where to move media from.`
      ui.sourceList.querySelector('input').checked = true
      pick(sources[0].id)
      return `Ready to connect to ${sources[0].name}.`
    })
  }

  function pick(id) {
    provider = sources.find((entry) => entry.id === id)
    const { host, full } = address(provider.origin)
    const guide = guides[provider.id]
    ui.key.value = ui.username.value = ui.password.value = ''
    ui.heading.textContent = 'Move from ' + provider.name
    ui.intro.textContent = guide.intro
    ui.loginHint.textContent = guide.login ?? ''
    ui.after.textContent = guide.after
    ui.fromLabel.textContent = 'From ' + provider.name
    kindOptions(ui.readyKind, keyed())
    ui.supplementHint.hidden = !keyed()
    for (const [line, secret] of [[ui.keyHost, 'API key'], [ui.loginHost, 'username and password']]) {
      line.replaceChildren(`Your ${secret} will be sent to `, el('strong', { textContent: host }),
        ' through this Enve Library.', el('small', { textContent: full }))
    }
    ui.connectForm.hidden = !keyed()
    ui.loginForm.hidden = keyed()
    ui.results.hidden = true
  }

  function open(request, accept) {
    const { name, origin } = provider
    task(`Connecting to ${name}…`, `Could not connect to ${name}.`, async (fetch) => {
      const local = fetch('/enve/admin/libraries')
      local.catch(() => {})
      const remote = await request(fetch)
      const libraries = await local.catch((error) => {
        if (remote.connection) release(remote.connection)
        throw error
      })
      const session = accept(remote, address(origin).host)
      options(ui.source, remote.libraries)
      options(ui.destination, libraries)
      ui.sessionText.textContent = session
      ui.connectForm.hidden = ui.loginForm.hidden = ui.results.hidden = true
      ui.session.hidden = ui.choose.hidden = false
      focusNext = ui.source
      if (!remote.libraries.length) return `${session} ${apiKey ? 'This key' : 'This account'} cannot open any libraries there.`
      if (!libraries.length) return `${session} Add an Enve library under Libraries before migrating.`
      return `${session} ${plural(remote.libraries.length, 'library', 'libraries')} available.`
    })
  }

  function connect(event) {
    event.preventDefault()
    const key = ui.key.value.trim()
    if (!key || busy || running) return
    open((fetch) => fetch('/enve/sources/audiobookshelf/live/libraries', 'POST', { apiKey: key }), (remote, host) => {
      apiKey = key
      ui.key.value = ''
      return `Connected to ${provider.name} at ${host}.`
    })
  }

  function signIn(event) {
    event.preventDefault()
    const username = ui.username.value.trim()
    const password = ui.password.value
    if (!username || !password || busy || running) return
    ui.password.value = ''
    focusNext = ui.password
    const body = { source: provider.id, username, password }
    open((fetch) => fetch(base + '/connect', 'POST', body, (result) => release(result.connection)), (remote, host) => {
      connection = remote.connection
      ui.username.value = ''
      return `Signed in to ${provider.name} at ${host} as ${remote.username}.`
    })
  }

  function resetPreview() {
    ui.covers.checked = false
    picked.clear()
    recovery = view = target = audience = saved = report = linker = undefined
    resetGrants()
    dropAudit()
    ui.savedNote.textContent = ui.selectNote.textContent = ''
    boxes = new Map()
    decisions = new Map()
    stale = false
    ui.consent.checked = false
    ui.review.hidden = ui.confirm.hidden = true
    ui.items.replaceChildren()
    ui.readers.replaceChildren()
    ui.comparison.replaceChildren()
    ui.facts.replaceChildren()
    controls()
  }

  function disconnect() {
    if (connection) release(connection)
    apiKey = connection = undefined
    ui.key.value = ui.username.value = ui.password.value = ''
    chosen = { source: '', destination: '' }
    ui.source.replaceChildren()
    ui.destination.replaceChildren()
    resetPreview()
    ui.session.hidden = ui.choose.hidden = true
    ui.connectForm.hidden = !keyed()
    ui.loginForm.hidden = keyed()
  }

  function change(event) {
    const select = event.target
    const name = select === ui.source ? 'source' : 'destination'
    if (picked.size && !window.confirm(`Changing libraries discards ${plural(picked.size, 'selected edition')}. Continue?`)) {
      select.value = chosen[name]
      return
    }
    chosen[name] = select.value
    resetPreview()
  }

  function apply(next) {
    let dropped = 0
    if (audience && audience !== next.destination.audienceRevision) {
      dropped = picked.size
      picked.clear()
    }
    for (const item of next.items) {
      const entry = picked.get(keyOf(item))
      if (entry && (!selectable(item) || entry.revision !== item.revision)) {
        picked.delete(keyOf(item))
        dropped++
      }
    }
    if (!view || view.page !== next.page) focusNext = ui.itemsTitle
    stale = false
    const notice = render(next)
    return [notice,
      dropped && `${plural(dropped, 'selected edition')} changed since you picked ${dropped === 1 ? 'it' : 'them'} and ${dropped === 1 ? 'was' : 'were'} unselected.`,
    ].filter(Boolean).join(' ')
  }

  function load(page, requested) {
    if (!(apiKey || connection) || !target) return
    const { libraryId, destinationId } = target
    task('Previewing titles…', 'Could not preview.', async (fetch) => {
      const next = await fetch(base + '/preview', 'POST', { ...access(), libraryId, destinationId, page })
      const notice = apply(next)
      if (!requested) return notice
      const index = audit ? next.items.findIndex(item => findReportRow(audit.data, next, item) === requested) : -1
      if (index < 0) {
        const message = 'This edition moved or changed. Check the whole library again before reviewing it.'
        dropAudit(message)
        focusNext = ui.itemsTitle
        return [message, notice].filter(Boolean).join(' ')
      }
      const node = ui.items.children[index]
      const compare = node.querySelector('.migration-review details')
      if (compare) compare.open = true
      node.tabIndex = -1
      audit.attach(node, requested)
      focusNext = node
      return notice
    })
  }

  function decide(item, skip) {
    if (busy || running || writes() || stale || !view) return
    const key = keyOf(item)
    const { itemId, kind, revision, title } = item
    task(skip ? 'Skipping edition…' : 'Undoing skip…', skip ? 'Could not skip this edition.' : 'Could not undo the skip.', async (fetch) => {
      let result
      try {
        result = await fetch(base + '/decision', 'POST', { ...access(), ...target, itemId, kind, revision, skip })
      } catch (error) {
        if (error.status !== 409) throw error
        invalidate()
        const notice = apply(await fetch(base + '/preview', 'POST', { ...access(), ...target, page: view.page }))
        focusNext = decisions.get(key) ?? ui.itemsTitle
        return [`${error.message} The preview was refreshed. Review this edition and try again.`, notice].filter(Boolean).join(' ')
      }
      const removed = skip && picked.delete(key)
      ui.consent.checked = false
      const index = view.items.findIndex((entry) => keyOf(entry) === key)
      const old = decisions.get(key).closest('li')
      const expanded = old.querySelector('.migration-review details')?.open
      boxes.delete(key)
      decisions.delete(key)
      view.items[index] = result.item
      const node = row(result.item, index)
      if (expanded) node.querySelector('.migration-review details')?.setAttribute('open', '')
      old.replaceWith(node)
      adopt(result.batch)
      if (audit && applyDecision(audit.data, view, item, result.item)) audit.refresh(old, node)
      else if (audit) dropAudit(`${title} changed. Check the whole library again for a current report.`)
      renderSelection()
      focusNext = decisions.get(key) ?? ui.itemsTitle
      if (!skip) return `Undid the skip for ${title}.` + (selectable(result.item) ? ' You can select it again.' : '')
      return [`Skipped ${title} for 30 days.`, removed && 'Removed it from your selection.',
        view.destination.readerCount && 'Confirm sharing again before copying.'].filter(Boolean).join(' ')
    })
  }

  function previewFirst(event) {
    event.preventDefault()
    if (busy || running) return
    target = { libraryId: ui.source.value, destinationId: Number(ui.destination.value) }
    load(0)
  }

  function selectPage() {
    for (const item of view.items) {
      if (item.status !== 'ready' || supplemental(item)) continue
      toggle(item, true)
      boxes.get(keyOf(item)).checked = true
    }
    renderSelection()
  }

  function clearSelection() {
    resetSearch()
    picked.clear()
    for (const box of boxes.values()) box.checked = false
    renderSelection()
  }

  async function selectAcross() {
    if (busy || running || writes() || stale || !view || picked.size >= batchLimit) return
    const start = view
    const kind = ui.readyKind.value
    const span = Math.min(batchPages, start.pages - start.page)
    const shown = ui
    let count = 0
    ui.selectNote.textContent = ''
    Object.assign(ui.selectMeter, { hidden: false, max: span, value: 0 })
    ui.stopSelect.hidden = false
    ui.stopSelect.focus()
    await task('Selecting ready editions…', 'Could not select ready editions. Your picks were not changed.', async (fetch, signal) => {
      const preview = async (page) => {
        signal.throwIfAborted()
        status.textContent = ui.selectNote.textContent =
          `Checking page ${numbers.format(page + 1)} · ${numbers.format(count + 1)} of up to ${plural(span, 'page')}…`
        const next = await fetch(base + '/preview', 'POST', { ...access(), ...target, page })
        ui.selectMeter.value = ++count
        return next
      }
      let result
      try {
        result = await selectReady({ view: start, picked, kind, preview })
      } catch (error) {
        if (ui === shown && !signal.aborted && error.name !== 'AbortError') {
          if (error.status === 409 || error.status === 403) invalidate()
          ui.selectNote.textContent = `${error.message} Your picks were not changed.`
        }
        throw error
      }
      signal.throwIfAborted()
      const { additions, skipped, filtered, already, supplements, checked, last, stop, left, next, remaining } = result
      for (const [key, entry] of additions) picked.set(key, entry)
      if (additions.size) ui.consent.checked = false
      focusNext = last.page === start.page ? ui.selectAcross : ui.itemsTitle
      const notice = render(last)
      const range = checked === 1 ? `page ${numbers.format(start.page + 1)}`
        : `pages ${numbers.format(start.page + 1)}–${numbers.format(start.page + checked)}`
      const where = stop !== 'end' && numbers.format(next + 1)
      const report = [
        `Added ${plural(additions.size, kind === 'supplement' ? 'ready supplement' : 'ready edition')} from ${range}.`,
        kind === 'supplement' && additions.size > 0 && 'Each becomes a separate ebook with no automatic reading history.',
        already && `${plural(already, 'edition')} already selected.`,
        skipped && `Skipped ${plural(skipped, 'edition')} without Ready status.`,
        filtered && (kind === 'supplement' ? `Excluded ${plural(filtered, 'edition')} that ${filtered === 1 ? 'is not a supplement' : 'are not supplements'}.`
          : `Excluded ${plural(filtered, 'edition')} in the other format.`),
        supplements && `Left ${plural(supplements, 'ready supplement')} unselected. Check them one at a time or choose Supplements only.`,
        stop === 'end' && 'Reached the last page.',
        stop === 'pages' && `${plural(remaining, 'page')} left. Choose Next to continue on page ${where}.`,
        stop === 'limit' && `Stopped at page ${where}. Its ${plural(left, 'ready edition')} would pass the ${numbers.format(batchLimit)}-edition limit, so none were added.`,
        stop === 'span' && `Stopped at page ${where}. A saved selection can span up to ${plural(batchPages, 'preview page')}, so none of its ${plural(left, 'ready edition')} were added.`,
        (stop === 'limit' || stop === 'span') && `Copy this selection first, then continue from page ${where}.`,
        additions.size > 0 && view.destination.readerCount > 0 && 'Confirm sharing again before copying.',
        'Nothing is copied or saved until you choose.',
      ].filter(Boolean).join(' ')
      ui.selectNote.textContent = report
      return [notice, report].filter(Boolean).join(' ')
    })
    if (ui === shown) {
      ui.stopSelect.hidden = ui.selectMeter.hidden = true
      controls()
      if (document.activeElement === document.body) (ui.selectAcross.disabled ? ui.refresh : ui.selectAcross).focus()
    }
  }

  function dropAudit(note = '') {
    audit?.navigation.remove()
    audit = undefined
    ui.checkBody.replaceChildren()
    ui.checkNote.textContent = note
  }

  async function checkWhole() {
    if (busy || running || writes() || stale || !view) return
    const start = view
    const body = { ...access(), ...target }
    const shown = ui
    const verify = ui.verifyFiles.checked
    dropAudit()
    Object.assign(ui.checkMeter, { hidden: false, max: start.pages * 2, value: 0 })
    ui.stopCheck.hidden = false
    ui.stopCheck.focus()
    await task(verify ? 'Checking the whole library and verifying destination files…' : 'Checking the whole library…', 'Could not check the library.', async (fetch, signal) => {
      let data
      try {
        data = await checkLibrary(start, async (page, verifyFiles) =>
          fetch(base + '/preview', 'POST', { ...body, page, verifyFiles: verifyFiles === true }), signal, (checked, pages) => {
          if (ui !== shown || signal.aborted) return
          Object.assign(ui.checkMeter, { max: pages, value: checked })
          const second = checked > start.pages
          status.textContent = ui.checkNote.textContent = `Pass ${second ? 2 : 1} of 2${second && verify ? ' · Verifying destination files' : ''} · Page ${numbers.format((checked - 1) % start.pages + 1)} of ${numbers.format(start.pages)}…`
        }, verify)
      } catch (error) {
        if (ui === shown && !signal.aborted && error.name !== 'AbortError')
          ui.checkNote.textContent = `${error.message} Your picks and sharing confirmation are unchanged.`
        throw error
      }
      signal.throwIfAborted()
      ui.checkNote.textContent = ''
      const open = showAudit(data, start)
      const supplements = data.supplements && Object.values(data.supplements).reduce((sum, count) => sum + count, 0)
      return [`Checked ${plural(data.editions, 'edition')} in ${plural(data.titles, 'title')}.`,
        supplements && `${plural(supplements, 'edition')} ${supplements === 1 ? 'is a supplement' : 'are supplements'}.`,
        `${plural(open, 'edition')} without a visible managed copy. ${plural(data.extraFiles, 'extra file')} outside the transfer.`,
        data.integrity && integritySummary(data.integrity), 'Nothing was selected, copied or saved.'].filter(Boolean).join(' ')
    })
    if (ui === shown) {
      ui.stopCheck.hidden = ui.checkMeter.hidden = true
      controls()
      if (document.activeElement === document.body) ui.checkAll.focus()
    }
  }

  function showAudit(data, start) {
    const label = (name) => auditLabels[name] ?? name
    const fact = (term, value) => el('div', {}, el('dt', { textContent: term }), el('dd', { textContent: value }))
    const counts = (totals) => Object.entries(totals).filter(([, count]) => count)
      .map(([name, count]) => `${label(name)} ${numbers.format(count)}`).join(' · ') || 'None'
    const folded = data.rows.map(row => [row.title, row.author].join(' ').toLocaleLowerCase())
    const { integrity } = data
    const failedFiles = integrity ? integrityFailures.reduce((sum, name) => sum + integrity[name], 0) : 0
    const heading = el('h5', { id: 'admin-migration-check-report', tabIndex: -1, textContent: `Report · ${moments.format(new Date(data.checkedAt))}` })
    const kind = el('select', { id: 'admin-migration-check-kind' })
    kindOptions(kind, Boolean(data.supplements))
    const state = el('select', { id: 'admin-migration-check-status' })
    const search = el('input', { id: 'admin-migration-check-search', type: 'search', autocomplete: 'off', spellcheck: false })
    const review = button('Needs review', 'ghost btn-small')
    const facts = el('dl', { className: 'migration-facts' })
    const gaps = el('p')
    const list = el('ol', { className: 'migration-items' })
    list.setAttribute('aria-labelledby', heading.id)
    const shown = el('p', { className: 'migration-hint', tabIndex: -1 })
    shown.setAttribute('aria-live', 'polite')
    const previous = button('Previous items', 'ghost btn-small')
    const next = button('More items', 'ghost btn-small')
    const where = el('span', { className: 'migration-hint' })
    const pager = el('nav', { className: 'migration-pager' }, previous, where, next)
    pager.setAttribute('aria-label', 'Report pages')
    const download = button('Download JSON report', 'ghost btn-small')
    const back = button('Back to results', 'ghost btn-small')
    const advance = button('Next result', 'ghost btn-small')
    const navigation = el('div', { className: 'migration-actions' }, back, advance)
    const current = audit = { data, navigation, basis: { total: start.total, pages: start.pages, reportScope: start.reportScope }, page: 0 }
    let opened, following

    function summarize() {
      const tallies = new Map()
      for (const totals of Object.values(data.totals)) {
        for (const [name, count] of Object.entries(totals)) if (count) tallies.set(name, (tallies.get(name) ?? 0) + count)
      }
      const unresolved = [...tallies].filter(([name]) => name !== 'copied')
      const open = unresolved.reduce((sum, [, count]) => sum + count, 0)
      facts.replaceChildren(fact('Source titles', numbers.format(data.titles)),
        fact('Editions', numbers.format(data.editions)), fact('Extra files', numbers.format(data.extraFiles)),
        ...Object.entries(data.totals).map(([name, totals]) => fact(kinds[name] + 's', counts(totals))),
        ...(data.supplements ? [fact('Supplements', counts(data.supplements))] : []),
        ...(integrity ? [fact('Destination files', Object.keys(integrityLabels).filter((name) => integrity[name])
          .map((name) => `${integrityLabels[name]} ${numbers.format(integrity[name])}`).join(' · ') || 'Nothing to verify')] : []))
      gaps.textContent = open ? 'Without a visible managed copy · ' + unresolved.map(([name, count]) => `${label(name)} ${numbers.format(count)}`).join(' · ')
        : 'All listed editions have visible managed copy records.'
      const chosen = state.value
      const names = [...tallies.keys()]
      if (chosen && !tallies.has(chosen) && chosen !== 'extras' && chosen !== 'integrity') names.push(chosen)
      state.replaceChildren(el('option', { value: '', textContent: 'Every status' }),
        ...(data.extraFiles ? [el('option', { value: 'extras', textContent: 'Titles with extra files' })] : []),
        ...(failedFiles ? [el('option', { value: 'integrity', textContent: 'Failed file verification' })] : []),
        ...names.map((name) => el('option', { value: name, textContent: label(name) })))
      state.value = chosen
      return open
    }

    function rows(focus, reveal = false) {
      kind.disabled = state.value === 'extras'
      if (kind.disabled) kind.value = ''
      const query = search.value.trim().toLocaleLowerCase()
      const type = kind.value
      const filter = state.value
      let pending = 0
      let passed = false
      following = undefined
      const matches = data.rows.filter((row, index) => {
        if (row === opened) passed = true
        if (query && !folded[index].includes(query)) return false
        if (type && (type === 'supplement' ? !row.supplementary : type !== row.kind)) return false
        if (row.status === 'review') pending++
        if (filter === 'extras') {
          if (!row.extraFiles) return false
        } else if (filter === 'integrity') {
          if (!integrityFailures.includes(row.integrity)) return false
        } else if (filter && filter !== row.status) return false
        if (passed && row !== opened && !following) following = row
        return true
      })
      review.textContent = filter === 'review' ? 'Show all statuses' : `Needs review · ${numbers.format(pending)}`
      review.disabled = !pending && filter !== 'review'
      advance.hidden = !following
      if (reveal) {
        const at = matches.indexOf(opened)
        if (at >= 0) current.page = Math.floor(at / auditLimit)
      }
      const pages = Math.max(1, Math.ceil(matches.length / auditLimit))
      current.page = Math.min(current.page, pages - 1)
      const from = current.page * auditLimit
      const slice = matches.slice(from, from + auditLimit)
      list.replaceChildren(...slice.map((row) => {
        const number = numbers.format(row.page + 1)
        const jump = button('Open edition', 'ghost btn-small')
        jump.dataset.jump = ''
        jump.disabled = busy || running || writes()
        jump.setAttribute('aria-label', `Open edition · ${row.title} · ${kinds[row.kind]} · ${row.format}`)
        jump.onclick = () => !busy && !running && !writes() && load(row.page, row)
        const node = el('li', { className: 'migration-item' }, el('span', { className: 'migration-gap' }),
          el('div', { className: 'migration-text' }, el('strong', { textContent: row.title }),
            row.supplementary && tag('Supplement', 'supplement'),
            el('small', { textContent: [kinds[row.kind], row.format, row.author, `Preview page ${number}`,
              row.extraFiles > 0 && plural(row.extraFiles, 'extra file')].filter(Boolean).join(' · ') }),
            row.detail && el('small', { className: 'migration-detail', textContent: row.detail }), jump),
          tag(label(row.status), row.status))
        node.dataset.status = row.status
        if (row.integrity) {
          const files = el('div', { className: 'migration-inline' },
            tag(integrityLabels[row.integrity], row.integrity === 'verified' ? 'copied' : 'failed'))
          files.style.gridColumn = '2'
          node.append(files)
        }
        return node
      }))
      shown.textContent = matches.length
        ? `Showing ${numbers.format(from + 1)}–${numbers.format(from + slice.length)} of ${plural(matches.length, 'item')}.` : 'No items match these filters.'
      where.textContent = `Page ${numbers.format(current.page + 1)} of ${numbers.format(pages)}`
      pager.hidden = pages < 2
      previous.disabled = !current.page
      next.disabled = current.page >= pages - 1
      if (focus) (focus.disabled ? heading : focus).focus()
    }

    const filter = () => { current.page = 0; rows() }
    kind.onchange = state.onchange = filter
    search.oninput = filter
    review.onclick = () => {
      state.value = state.value === 'review' ? '' : 'review'
      filter()
    }
    back.onclick = () => shown.focus()
    advance.onclick = () => {
      if (following && !busy && !running && !writes()) load(following.page, following)
    }
    current.attach = (node, row) => {
      opened = row
      node.querySelector('.migration-text').append(navigation)
      rows(null, true)
    }
    current.refresh = (old, node) => {
      if (old.contains(navigation)) node.querySelector('.migration-text').append(navigation)
      data.changedAt = new Date().toISOString()
      summarize()
      rows()
    }
    previous.onclick = () => { current.page--; rows(previous) }
    next.onclick = () => { current.page++; rows(next) }
    download.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      const link = el('a', { href: url, download: `enve-library-check-${data.checkedAt.slice(0, 10)}.json` })
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    ui.checkBody.replaceChildren(heading,
      facts, gaps,
      ...(integrity ? [el('p', { textContent: integritySummary(integrity) +
        (failedFiles ? ' Choose Failed file verification under Status to list them.' : '') })] : []),
      ...(data.supplements ? [el('p', { textContent: 'Supplements are ebooks attached to an Audiobookshelf title and are counted under Ebooks. ' +
        'Each one copies as a separate ebook and receives no automatic reading history. Bulk selection leaves them out, so pick them in the preview or select Supplements only across pages. Choose Supplements only under Kind to list them here.' })] : []),
      ...(data.extraFiles ? [el('p', { textContent: 'Extra files stay on the source server. Keep a separate copy before retiring it.' })] : []),
      el('div', { className: 'admin-grid' }, field('Title or author', search), field('Kind', kind), field('Status', state)),
      el('p', { className: 'migration-hint', textContent: 'Keep this report private. The download includes all titles and hidden copy information, regardless of search or filters.' }),
      el('div', { className: 'migration-actions' }, review, download), shown, list, pager)
    const open = summarize()
    rows()
    focusNext = heading
    return open
  }

  const readerBody = (page) => ({ ...access(), ...target, audienceRevision: audience, page })

  function compareReaders(page) {
    if (busy || running || !view?.source.canCompare || stale) return
    closeLinker()
    ui.consent.checked = false
    task('Comparing library access…', 'Could not compare access.', async (fetch) => {
      showReaders(await fetch(base + '/readers', 'POST', readerBody(page)))
      return 'Compared reader access. Confirm sharing before copying.'
    })
  }

  function showReaders(data) {
    report = data
    linker = undefined
    resetGrants()
    const { page, pages: total } = data
    const name = view.destination.name
    const heading = el('h4', { tabIndex: -1, textContent: 'Reader access · ' + name })
    const counts = Object.entries(data.counts).filter(([, count]) => count)
      .map(([key, count]) => readerLabels[key] + ' · ' + numbers.format(count)).join('  /  ')
    const rows = el('ul', { className: 'migration-access-list' }, ...data.items.map(readerRow))
    const pages = el('div', { className: 'migration-pager', hidden: total < 2 })
    function pageButton(text, index) {
      const action = button(text, 'ghost btn-small')
      action.onclick = () => compareReaders(index)
      return action
    }
    if (page) pages.append(pageButton('Previous readers', page - 1))
    pages.append(el('span', { textContent: 'Page ' + (page + 1) + ' of ' + total }))
    if (page + 1 < total) pages.append(pageButton('More readers', page + 1))
    if (grantBoxes.size) {
      const count = el('small', { id: 'admin-migration-grant-count' })
      const review = button('Review access', 'primary btn-small')
      review.setAttribute('aria-describedby', count.id)
      review.onclick = reviewGrants
      grantBar = { count, review, node: el('div', { className: 'migration-actions migration-grant-bar' }, count, review) }
      grantCount()
    }
    ui.comparison.replaceChildren(heading, el('p', { className: 'migration-hint', textContent:
      'Usernames suggest possible matches. Check identities and source restrictions before sharing. Comparing, linking and unlinking change no accounts or permissions.' }),
      grantBar && el('p', { className: 'migration-hint', textContent:
        `Granting is optional. Linked readers whose Enve account cannot open ${name} can be checked, then reviewed before anything changes.` }),
      el('p', { textContent: counts }), rows, grantBar?.node, pages)
    ui.comparison.hidden = false
    focusNext = heading
  }

  function readerRow(item, index) {
    const who = el('div', { className: 'migration-reader' }, el('bdi', { textContent: item.username }))
    if (item.status === 'unavailable') who.append(el('small', { textContent: 'Enve account · the source reader was removed or lost access' }))
    else if (item.localUsername) who.append(el('small', {}, 'Enve account ', el('bdi', { textContent: item.localUsername })))
    if (item.restricted || item.status === 'limited') who.append(el('small', { className: 'migration-detail migration-restricted', textContent:
      `Source restrictions prevent a whole-library grant. Access added in Accounts opens every book in ${view.destination.name}.` }))
    if (item.grantReason) who.append(el('small', { className: 'migration-detail migration-restricted', textContent: item.grantReason }))
    const side = el('div', { className: 'migration-reader-actions' }, tag(readerLabels[item.status], readerTones[item.status] ?? 'review'))
    if (item.linked && !linkStates.has(item.status)) side.append(tag('Linked', 'ready'))
    if (item.canGrant === true && item.sourceKey) {
      const box = el('input', { type: 'checkbox', id: 'admin-migration-grant-pick-' + index })
      box.setAttribute('aria-label', `Grant ${item.username} access to ${view.destination.name}`)
      box.onchange = () => pickGrant(item.sourceKey, box.checked)
      grantBoxes.set(item.sourceKey, box)
      side.append(el('label', { className: 'migration-grant-pick', htmlFor: box.id }, box, 'Grant access'))
    }
    const act = (text, run) => {
      const node = button(text, 'ghost btn-small')
      node.setAttribute('aria-label', `${text}: ${item.username}`)
      node.onclick = () => run(node)
      side.append(node)
    }
    if (item.sourceKey && !['ambiguous', 'additional', 'unavailable'].includes(item.status))
      act(item.linked ? 'Change link' : 'Link reader', (node) => openLinker(item, node))
    if (item.sourceKey && item.linked) act('Unlink', () => relink(item, null))
    return el('li', {}, who, side)
  }

  function closeLinker(refocus) {
    if (!linker) return
    const { panel, trigger } = linker
    linker = undefined
    panel.remove()
    if (refocus && trigger.isConnected) trigger.focus()
  }

  function openLinker(item, trigger) {
    if (busy || running || stale) return
    closeLinker()
    closeGrant()
    const title = el('h5', { id: 'admin-migration-linker-title', tabIndex: -1 },
      item.linked ? 'Change link for ' : 'Link ', el('bdi', { textContent: item.username }))
    const query = el('input', { type: 'search', id: 'admin-migration-reader-query', maxLength: 256, autocomplete: 'off', spellcheck: false, autocapitalize: 'off' })
    const legend = el('legend', { textContent: 'Enve accounts' })
    const choices = el('fieldset', { className: 'migration-linker-choices' }, legend)
    const previous = button('Previous accounts', 'ghost btn-small')
    const next = button('More accounts', 'ghost btn-small')
    const where = el('span')
    const pager = el('div', { className: 'migration-pager', hidden: true }, previous, where, next)
    const save = button('Save link', 'primary btn-small')
    const cancel = button('Cancel', 'ghost btn-small')
    const search = el('form', { className: 'migration-field', role: 'search' },
      el('label', { htmlFor: query.id, textContent: 'Search Enve usernames' }),
      el('div', { className: 'migration-inline' }, query, el('button', { type: 'submit', className: 'btn btn-ghost btn-small', textContent: 'Search' })))
    const panel = el('section', { className: 'migration-linker' }, title,
      el('p', { className: 'migration-host' }, 'Source reader ', el('bdi', { textContent: item.username }),
        item.sourceId && el('small', {}, 'Source ID ', el('bdi', { textContent: item.sourceId }))),
      el('p', { className: 'migration-hint', textContent: 'Choose the Enve account that belongs to this reader. ' + linkScope
        + (item.restricted ? ' The source limits what this reader can open, so the link keeps Source restrictions.' : '') }),
      search, choices, pager, el('div', { className: 'migration-actions' }, cancel, save))
    panel.setAttribute('aria-labelledby', title.id)
    const current = linker = { item, trigger, panel, query, legend, choices, previous, next, where, pager, save, text: '', page: 0, choice: null }
    search.addEventListener('submit', (event) => {
      event.preventDefault()
      findAccounts(query.value.trim(), 0, query)
    })
    query.addEventListener('input', () => {
      if (query.value.trim() === current.text) return
      current.choice = null
      choices.replaceChildren(legend, el('p', { className: 'migration-hint', textContent: 'Search to list matching accounts.' }))
      pager.hidden = true
      controls()
    })
    previous.onclick = () => findAccounts(current.text, current.page - 1)
    next.onclick = () => findAccounts(current.text, current.page + 1)
    save.onclick = () => current.choice && relink(item, current.choice)
    cancel.onclick = () => closeLinker(true)
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !busy && !(event.target === query && query.value)) {
        event.preventDefault()
        closeLinker(true)
      }
    })
    trigger.closest('li').append(panel)
    title.focus()
    findAccounts('', 0, title)
  }

  function findAccounts(text, page, focus) {
    if (busy || running || stale || !linker) return
    const current = linker
    task('Searching Enve accounts…', 'Could not search Enve accounts.', async (fetch) => {
      const data = await fetch(base + '/reader-options', 'POST',
        { destinationId: target.destinationId, audienceRevision: audience, query: text, page })
      const name = view.destination.name
      Object.assign(current, { text, page: data.page, choice: null })
      current.choices.replaceChildren(current.legend, ...data.items.map((account, index) => {
        const radio = el('input', { type: 'radio', name: 'admin-migration-reader-choice', id: 'admin-migration-reader-choice-' + index })
        radio.onchange = () => { current.choice = account; controls() }
        return el('label', { className: 'migration-source', htmlFor: radio.id }, radio, el('span', { className: 'migration-text' },
          el('strong', {}, el('bdi', { textContent: account.username })),
          el('small', { textContent: [account.admin && 'Administrator', account.access ? 'Can open ' + name : 'No access to ' + name].filter(Boolean).join(' · ') })))
      }))
      if (!data.items.length) current.choices.append(el('p', { className: 'migration-hint', textContent: text ? 'No Enve accounts match.' : 'No Enve accounts found.' }))
      current.previous.hidden = !data.page
      current.next.hidden = data.page + 1 >= data.pages
      current.where.textContent = `Page ${numbers.format(data.page + 1)} of ${numbers.format(data.pages)}`
      current.pager.hidden = data.pages < 2
      focusNext = focus ?? current.choices.querySelector('input') ?? current.query
      return `${plural(data.total, 'Enve account')} found. Choose one to link.`
    })
  }

  function relink(item, account) {
    if (busy || running || stale || !report) return
    const who = item.username + (item.sourceId ? ` (source ID ${item.sourceId})` : '')
    const question = account ? `Link source reader ${who} to the Enve account ${account.username}?` : `Remove the link for ${who}?`
    if (!window.confirm(question + '\n\n' + linkScope)) return
    const sent = report
    ui.consent.checked = false
    task(account ? 'Saving reader link…' : 'Removing reader link…', account ? 'Could not save the link.' : 'Could not remove the link.', async (fetch) => {
      let data, note
      try {
        data = await fetch(base + '/reader-link', 'POST',
          { ...readerBody(sent.page), sourceKey: item.sourceKey, revision: sent.revision, accountId: account?.id ?? null })
      } catch (error) {
        if (error.status !== 409) throw error
        data = await fetch(base + '/readers', 'POST', readerBody(sent.page))
        note = `${error.message} The comparison was refreshed. Review it and try again.`
      }
      showReaders(data)
      return (note ?? (account ? `Linked ${item.username} to ${account.username}.` : `Removed the link for ${item.username}.`))
        + ' Confirm sharing again before copying.'
    })
  }

  function resetGrants() {
    closeGrant()
    grantPicks.clear()
    grantBoxes = new Map()
    grantBar = undefined
  }

  function closeGrant(refocus) {
    if (!grantReview) return false
    const { panel, trigger } = grantReview
    grantReview = undefined
    panel.remove()
    if (refocus && trigger.isConnected) trigger.focus()
    return true
  }

  function grantCount() {
    const count = grantPicks.size
    grantBar.count.textContent = count ? `${plural(count, 'reader')} selected · up to ${grantLimit} per page.`
      : `Check linked readers to grant access · up to ${grantLimit} per page.`
    grantBar.review.textContent = count ? `Review access for ${plural(count, 'reader')}` : 'Review access'
  }

  function pickGrant(key, on) {
    if (on) grantPicks.add(key)
    else grantPicks.delete(key)
    if (closeGrant()) status.textContent = 'Reader selection changed. Review access again before granting.'
    grantCount()
    controls()
  }

  function dropComparison() {
    closeLinker()
    resetGrants()
    report = undefined
    ui.comparison.replaceChildren()
    ui.comparison.hidden = true
  }

  function reviewGrants() {
    if (busy || running || writes() || stale || !report || !grantPicks.size || grantPicks.size > grantLimit) return
    closeLinker()
    closeGrant()
    const sent = report
    const sourceKeys = [...grantPicks]
    task('Reviewing reader access…', 'Could not review reader access.', async (fetch) => {
      let data
      try {
        data = await fetch(base + '/reader-grant-preview', 'POST', { ...readerBody(sent.page), revision: sent.revision, sourceKeys })
      } catch (error) {
        if (error.status !== 409) throw error
        invalidate()
        dropComparison()
        focusNext = ui.refresh
        return `${error.message} Preview again, compare reader access and select readers again.`
      }
      openGrant(sent, sourceKeys, data)
      return `Review granting ${data.library.name} to ${plural(data.readers.length, 'reader')}. Nothing changes until you confirm.`
    })
  }

  function openGrant(sent, sourceKeys, data) {
    const { library, bookCount, readers } = data
    const title = el('h5', { id: 'admin-migration-grant-title', tabIndex: -1, textContent: 'Grant access to ' + library.name })
    const pairs = el('ul', { className: 'migration-grant-list' }, ...readers.map((reader) => {
      const privileges = permissionNames(reader.permissions)
      return el('li', {},
        el('span', { className: 'migration-grant-pair' }, el('bdi', { textContent: reader.username }), ' → ', el('bdi', { textContent: reader.localUsername })),
        el('small', { textContent: 'Enve privileges · ' + (privileges.length ? privileges.join(', ') : 'none beyond reading and listening') }))
    }))
    pairs.setAttribute('aria-label', 'Source reader → Enve account')
    const consent = el('input', { type: 'checkbox', id: 'admin-migration-grant-consent' })
    consent.onchange = controls
    const apply = button('Grant access to ' + plural(readers.length, 'reader'), 'primary btn-small')
    apply.onclick = applyGrant
    const cancel = button('Cancel', 'ghost btn-small')
    cancel.onclick = () => closeGrant(true)
    const panel = el('section', { className: 'migration-grant' }, title,
      el('p', { className: 'migration-hint', textContent: 'Source reader → Enve account' }), pairs,
      el('ul', { className: 'migration-grant-warnings' },
        el('li', { textContent: `These readers will have access to all of ${library.name}. That includes ${plural(bookCount, 'book')} today and every book added later.` }),
        el('li', { textContent: 'Their existing Enve privileges apply in this library, including any download or metadata editing listed above.' }),
        el('li', { textContent: 'No reading history, progress, notes or source permissions are moved. You can remove this access later in Reader access grants.' })),
      el('label', { className: 'migration-check' }, consent,
        el('span', { textContent: `I confirm that ${plural(readers.length, 'account')} can access all of ${library.name} with existing privileges.` })),
      el('div', { className: 'migration-actions' }, cancel, apply))
    panel.setAttribute('aria-labelledby', title.id)
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        closeGrant(true)
      }
    })
    grantBar.node.after(panel)
    grantReview = { sent, sourceKeys, data, panel, consent, apply, trigger: grantBar.review }
    focusNext = title
  }

  function applyGrant() {
    const review = grantReview
    if (busy || running || writes() || stale || !review || review.sent !== report || !review.consent.checked) return
    const { sent, sourceKeys, data } = review
    task(`Granting access to ${plural(data.readers.length, 'reader')}…`, 'Could not grant access.', async (fetch) => {
      let result
      try {
        result = await fetch(base + '/reader-grant-apply', 'POST',
          { ...readerBody(sent.page), revision: sent.revision, sourceKeys, grantRevision: data.revision, confirm: true })
      } catch (error) {
        if (error.name === 'AbortError' || (error.status !== 409 && error.status != null && error.status < 500)) throw error
        invalidate()
        dropComparison()
        grants.refresh()
        focusNext = ui.refresh
        throw Object.assign(new Error(error.status === 409
          ? `${error.message} Preview again, compare reader access and review again.`
          : `${error.message} Preview again and check Reader access grants to see whether it was applied.`), { status: error.status })
      }
      invalidate()
      dropComparison()
      grants.refresh()
      focusNext = ui.refresh
      return `Granted ${data.library.name} to ${plural(result.granted, 'reader')}. Preview again and confirm sharing before copying.`
    })
  }

  function saveSelection() {
    if (busy || running || !view || !unsaved() || saveReason()) return
    const kept = new Set([...picked.values()].map((entry) => entry.revision))
    const lost = saved?.entries.filter((entry) => !kept.has(entry.revision)).length ?? 0
    if (lost && !window.confirm(`Saving replaces the saved selection. ${plural(lost, 'saved edition')} you have not picked now will be removed from it. Continue?`)) return
    const entries = [...picked.values()].map(({ page, revision }) => ({ page, revision }))
    ui.savedNote.textContent = ''
    task('Saving selection…', 'Could not save the selection.', async (fetch) => {
      const result = await fetch(base + '/batch', 'POST', { ...access(), ...target, version: saved?.version ?? null, entries })
      adopt(result.batch)
      return `Saved ${plural(entries.length, 'edition')}. Reconnect and preview these libraries to resume, even after a restart.`
    })
  }

  function discardSaved() {
    if (busy || running || !view || !saved || stale) return
    const count = saved.entries.length
    if (!window.confirm(`Discard the saved selection${count ? ` of ${plural(count, 'edition')}` : ''}? Your picks on this screen stay selected.`)) return
    ui.savedNote.textContent = ''
    task('Discarding saved selection…', 'Could not discard the saved selection.', async (fetch) => {
      const result = await fetch(base + '/batch', 'POST', { ...access(), ...target, version: saved?.version ?? null, entries: [] })
      adopt(result.batch)
      return 'Saved selection discarded.' + (picked.size ? ` ${plural(picked.size, 'edition')} still selected here.` : '')
    })
  }

  async function resumeSaved(prior) {
    if (busy || running || !view || !saved?.entries.length) return
    if (prior && (prior !== recovery || stale || prior.restored.size !== picked.size ||
        [...prior.restored].some(([key, item]) => picked.get(key) !== item))) return
    if (!prior && unsaved() && !window.confirm('Replace your current selection with the saved editions?')) return
    const { libraryId, destinationId } = target
    const expected = saved
    ui.consent.checked = false
    ui.savedNote.textContent = ''
    const shown = ui
    ui.cancelSearch.hidden = false
    ui.cancelSearch.focus()
    await task('Resuming saved selection…', 'Could not resume the saved selection. Your current picks were kept.', async (fetch, signal) => {
      const search = async page => {
        signal.throwIfAborted()
        status.textContent = ui.savedNote.textContent = `Checking page ${numbers.format(page + 1)} for saved editions…`
        const next = await fetch(base + '/preview', 'POST', { ...access(), libraryId, destinationId, page })
        signal.throwIfAborted()
        if (next.batch?.version !== expected.version || next.batch.entries.length !== expected.entries.length) {
          adopt(next.batch)
          throw Object.assign(new Error('The saved selection changed in another session. Preview again.'), { status: 409 })
        }
        return next
      }
      let result
      try {
        result = await recoverSelection(expected.entries, view, search, prior)
      } catch (error) {
        if (ui === shown && !signal.aborted && error.name !== 'AbortError') {
          if (error.status === 409 || error.status === 403) invalidate()
          ui.savedNote.textContent = error.message
        }
        throw error
      }
      const { restored, moved, first, gone, unavailable, missing, unresolved } = result
      picked.clear()
      for (const [key, entry] of restored) picked.set(key, entry)
      stale = false
      ui.consent.checked = false
      focusNext = ui.itemsTitle
      const notice = render(first ?? view)
      recovery = result.continuation
      const where = (set) => `${set.size === 1 ? 'page' : 'pages'} ${[...set].map((page) => numbers.format(page)).join(', ')}`
      const report = [
        `Restored ${numbers.format(restored.size)} of ${plural(expected.entries.length, 'saved edition')}.`,
        moved && `Found ${plural(moved, 'edition')} on a different page.`,
        moved && !missing && !gone && (saveReason() || 'Save again to update the page numbers.'),
        missing && `Could not verify ${plural(missing, 'edition')} from ${where(unresolved)} in the pages checked.`,
        recovery && `${plural(recovery.remaining, 'page')} left to search. Choose Search more pages to check up to ${searchPages} at a time.`,
        missing && !recovery && 'All pages checked. Select changed editions again.',
        gone && `Skipped ${plural(gone, 'edition')} on ${where(unavailable)} that ${gone === 1 ? 'is' : 'are'} already copied, skipped or no longer supported.`,
        (missing || gone) && 'Skipped editions stay in the saved selection until you save or discard it.',
      ].filter(Boolean).join(' ')
      ui.savedNote.textContent = report
      const next = view.destination.readerCount
        ? 'Confirm who will be able to see the copied editions before copying.'
        : 'Nothing is copied until you choose Copy.'
      return [notice, report, next].filter(Boolean).join(' ')
    })
    if (ui === shown) {
      ui.cancelSearch.hidden = true
      controls()
      if (recovery && !stale) ui.more.focus()
      else if (document.activeElement === document.body) ui.resume.focus()
    }
  }

  async function copyAll() {
    if (busy || running || writes() || reason()) return
    const current = scope
    resetSearch()
    const { libraryId, destinationId } = target
    const entries = [...picked.values()].map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))
    const includeCovers = Boolean(view.canCopyCovers && ui.covers.checked)
    running = true
    stopping = false
    controls()
    status.textContent = `Starting to copy ${plural(entries.length, 'edition')}…`
    let started
    try {
      started = await call(base + '/queue', 'POST', { ...access(), libraryId, destinationId, entries, ...(includeCovers && { includeCovers: true }) })
    } catch (error) {
      if (!live(current)) return
      running = false
      if (error.status === 409) invalidate()
      controls()
      status.textContent = `Could not start copying. ${error.message}` + (error.status == null || error.status >= 500
        ? ' Reopen this screen to check whether the queue started.' : '')
      return
    }
    if (!live(current)) return
    connection = undefined
    disconnect()
    follow({ ...started, source: provider.id, total: entries.length, state: 'copying', stopping: false, transferred: 0, bytes: 0, results: [] })
    ui.stop.focus()
  }

  function record(title, state, ...details) {
    ui.outcomes.append(el('li', { className: 'migration-outcome' },
      el('div', { className: 'migration-head' }, el('strong', { textContent: title }), tag(outcomeLabels[state], state)),
      ...details.filter(Boolean).map((text) => el('small', { textContent: text }))))
  }

  function follow(next) {
    job = next
    reported = 0
    running = next.state === 'copying'
    ui.outcomes.replaceChildren()
    ui.summary.textContent = ''
    ui.results.hidden = false
    ui.meter.hidden = !running
    if (running) ui.connectForm.hidden = ui.loginForm.hidden = true
    update(next)
    if (running) poll()
  }

  function update(next) {
    job = next
    stopping = next.stopping
    for (const result of next.results.slice(reported)) {
      if (result.review) {
        record(result.title, 'review', kinds[result.kind] + ' · Matches an earlier copy in this run. Reconnect and compare the editions before copying.')
        continue
      }
      const chapters = result.chapterCount
      record(result.title, result.duplicate ? 'existing' : 'copied', chapters === undefined ? '' : chapters ?
        plural(chapters, 'source chapter') + ' saved' : 'Source chapters did not fit this recording. Kept the file chapters.',
        coverNotes[result.coverStatus])
    }
    reported = next.results.length
    if (next.state !== 'copying') return finish(next)
    Object.assign(ui.meter, { max: next.total, value: reported + (next.bytes ? next.transferred / next.bytes : 0) })
    ui.summary.textContent = status.textContent = reported === next.total ? 'Closing the source connection…'
      : [`Copying ${numbers.format(reported + 1)} of ${numbers.format(next.total)}`, next.title].filter(Boolean).join(' · ')
      + (next.bytes ? ' · ' + size(next.transferred) + ' of ' + size(next.bytes) : '')
    controls()
  }

  function finish(next) {
    const reviews = next.results.filter(result => result.review).length
    const existing = next.results.filter(result => result.duplicate).length
    const copied = next.results.length - existing - reviews
    const failed = next.state === 'failed'
    if (failed && next.title) record(next.title, 'failed', next.message)
    const done = [plural(copied, 'edition') + ' copied', existing && `${numbers.format(existing)} already in Enve Library`,
      reviews && `${plural(reviews, 'edition')} held for review`].filter(Boolean).join(' · ')
    const left = next.total - next.results.length - (failed && next.title ? 1 : 0)
    settle(next.state === 'completed' ? `Finished. ${done}. ${closedBy(next)}` : [
      failed ? 'Stopped after a problem.' : 'Stopped.', done + '.',
      failed && !next.title && next.message,
      left > 0 && `${plural(left, 'selected edition')} not started.`, closedBy(next),
      failed ? 'Review the last edition in a new preview before selecting it again.'
        : 'Reconnect and preview again to continue. A saved selection keeps the editions not copied yet.',
    ].filter(Boolean).join(' '))
  }

  function closedBy(next) {
    return next.source === 'audiobookshelf' ? 'The source key was cleared.' : 'Signed out of the source server.'
  }

  function settle(summary) {
    const followed = running
    running = stopping = false
    job = undefined
    ui.meter.hidden = ui.check.hidden = true
    disconnect()
    ui.summary.textContent = status.textContent = summary
    controls()
    history.refresh()
    if (followed) ui.resultsTitle.focus()
  }

  async function poll() {
    if (polling || !running) return
    const current = scope
    const { id } = job
    const tracking = () => live(current) && job?.id === id
    polling = true
    ui.check.hidden = true
    try {
      let delay = 150
      while (tracking() && running) {
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = 1000
        if (!tracking()) return
        let next
        try {
          next = await call(base + '/jobs/' + id)
        } catch (error) {
          if (!tracking()) return
          if (error.status === 404) return settle('Copy status expired. Reconnect and preview again to check what was saved.')
          ui.check.hidden = false
          status.textContent = `Could not check copy progress. ${error.message} The queue keeps running on the server.`
          return
        }
        if (tracking()) update(next)
      }
    } finally {
      if (live(current)) polling = false
    }
  }

  async function stop() {
    if (!running || !job || stopping) return
    const current = scope
    const { id } = job
    stopping = true
    controls()
    status.textContent = 'Stopping after the current edition…'
    try {
      await call(base + '/jobs/' + id + '/stop', 'POST', {})
    } catch (error) {
      if (!live(current) || job?.id !== id) return
      stopping = false
      controls()
      status.textContent = `Could not stop the queue. ${error.message} Try again.`
    }
  }

  function clear() {
    loader?.abort()
    controller?.abort()
    generation++
    history.clear()
    grants.clear()
    picked.clear()
    grantPicks.clear()
    if (connection && !running) release(connection)
    apiKey = connection = provider = sources = grantBoxes = grantBar = grantReview = undefined
    recovery = ui = view = target = audience = boxes = decisions = focusNext = loader = controller = listeners = scope = saved = report = linker = job = audit = undefined
    chosen = { source: '', destination: '' }
    busy = running = stopping = polling = stale = false
    reported = 0
    root.removeAttribute('aria-busy')
    root.replaceChildren()
  }

  function show(signal) {
    clear()
    scope = signal
    controller = new AbortController()
    listeners = { signal: controller.signal }
    ui = build()
    ui.intro.after(history.show(signal), grants.show(signal))
    signal.addEventListener('abort', () => scope === signal && clear(), { once: true, ...listeners })
    ui.from.addEventListener('change', (event) => pick(event.target.value), listeners)
    ui.retry.addEventListener('click', loadSources, listeners)
    ui.connectForm.addEventListener('submit', connect, listeners)
    ui.loginForm.addEventListener('submit', signIn, listeners)
    ui.disconnect.addEventListener('click', () => {
      if (unsaved() && !window.confirm('Disconnect and lose unsaved changes to your selection?')) return
      const note = closed()
      const first = keyed() ? ui.key : ui.username
      disconnect()
      status.textContent = 'Disconnected. ' + note
      first.focus()
    }, listeners)
    ui.source.addEventListener('change', change, listeners)
    ui.destination.addEventListener('change', change, listeners)
    ui.covers.addEventListener('change', renderSelection, listeners)
    ui.choose.addEventListener('submit', previewFirst, listeners)
    ui.refresh.addEventListener('click', () => {
      dropAudit()
      load(view.page)
    }, listeners)
    ui.previous.addEventListener('click', () => load(view.page - 1), listeners)
    ui.next.addEventListener('click', () => load(view.page + 1), listeners)
    ui.selectPage.addEventListener('click', selectPage, listeners)
    ui.clearPicks.addEventListener('click', clearSelection, listeners)
    ui.selectAcross.addEventListener('click', selectAcross, listeners)
    ui.stopSelect.addEventListener('click', () => {
      loader.abort()
      status.textContent = ui.selectNote.textContent = 'Stopped selecting. Your picks were not changed.'
      focusNext = ui.selectAcross
    }, listeners)
    ui.checkAll.addEventListener('click', checkWhole, listeners)
    ui.stopCheck.addEventListener('click', () => {
      loader.abort()
      status.textContent = ui.checkNote.textContent = 'Stopped checking. Your picks and sharing confirmation are unchanged.'
      focusNext = ui.checkAll
    }, listeners)
    ui.compare.addEventListener('click', () => compareReaders(0), listeners)
    ui.save.addEventListener('click', saveSelection, listeners)
    ui.resume.addEventListener('click', () => resumeSaved(), listeners)
    ui.more.addEventListener('click', () => resumeSaved(recovery), listeners)
    ui.cancelSearch.addEventListener('click', () => {
      loader.abort()
      status.textContent = ui.savedNote.textContent = 'Search stopped. Your picks and saved selection are unchanged.'
      focusNext = recovery ? ui.more : ui.resume
    }, listeners)
    ui.discard.addEventListener('click', discardSaved, listeners)
    window.addEventListener('beforeunload', (event) => { if (!job && unsaved()) event.preventDefault() }, listeners)
    ui.consent.addEventListener('change', controls, listeners)
    ui.copy.addEventListener('click', copyAll, listeners)
    ui.stop.addEventListener('click', stop, listeners)
    ui.check.addEventListener('click', poll, listeners)
    loadSources()
  }

  return { show, clear }
}
