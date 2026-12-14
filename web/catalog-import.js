import { audiobookshelfSource, pairedEdition } from './audiobookshelf-import.js'
import { TRUNCATED_NOTE, editionLabels, editionSummary } from './import-edition.js'
import { STATUS_LABELS } from './editions.js'
import { libraryHistorySource } from './library-history.js'

const PAGE_SIZE = 50
const MAX_BYTES = 16 * 1024 * 1024
const STATUSES = [['review', 'Review'], ['matched', 'Matched'], ['unmatched', 'Unmatched'], ['skipped', 'Skipped']]
const COUNT_LABELS = [['books', 'book', 'books'], ['statuses', 'status', 'statuses'], ['ratings', 'rating', 'ratings'],
  ['finishes', 'finish date', 'finish dates'], ['sessions', 'session', 'sessions'],
  ['textPositions', 'reading position', 'reading positions'], ['narrationPositions', 'narration position', 'narration positions'],
  ['audioPositions', 'listening position', 'listening positions'], ['rejectedPositions', 'position not carried', 'positions not carried'],
  ['highlights', 'highlight', 'highlights'], ['bookmarks', 'bookmark', 'bookmarks'], ['audioBookmarks', 'audio bookmark', 'audio bookmarks'],
  ['unplacedHighlights', 'highlight kept to reattach', 'highlights kept to reattach'],
  ['skippedMarks', 'mark skipped', 'marks skipped'],
  ['createdCollections', 'private collection created', 'private collections created'],
  ['collectionMemberships', 'book added to a collection', 'books added to collections'],
  ['existingMemberships', 'book already in its collection', 'books already in their collections'],
  ['unconfirmedMemberships', 'collection addition unconfirmed', 'collection additions unconfirmed'],
  ['skippedMemberships', 'collection addition skipped', 'collection additions skipped']]
const NOT_CARRIED = new Set(['rejectedPositions', 'skippedMarks', 'existingMemberships', 'unconfirmedMemberships', 'skippedMemberships'])
const NAME_LIMIT = 100
const NEW_COLLECTION = 'new'
const names = new Intl.Collator(undefined, { sensitivity: 'accent' })
const sameName = (a, b) => names.compare(a, b) === 0
const reservedName = (name) => sameName(name, 'Kobo')

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((child) => child != null))
  return node
}

function button(text, className, props = {}) {
  return el('button', { type: 'button', className: 'btn ' + className, textContent: text, ...props })
}

const authorsText = (authors) => (authors ?? []).join(', ')
const formatsText = (formats) => (formats ?? []).join(', ')
const dateText = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function countsText(counts) {
  const parts = COUNT_LABELS.filter(([key]) => counts?.[key])
    .map(([key, one, many]) => `${counts[key]} ${counts[key] === 1 ? one : many}`)
  return parts.length ? parts.join(' · ') : 'no changes'
}

export function catalogImportDialog({ api, apiJson, jsonBody, state }) {
  const status = el('p', { className: 'catalog-import-status', role: 'status' })
  const cancel = button('Cancel', 'btn-ghost btn-small', { hidden: true })
  const closeButton = button('Close', 'btn-ghost btn-small')

  const library = el('select', { required: true })
  const file = el('input', { type: 'file', accept: '.json,application/json', required: true })
  const fileLabel = el('span', { textContent: 'Enve catalog export' })
  const fileField = el('label', { className: 'catalog-import-field' }, fileLabel, file)
  const perform = (task) => run((signal) => task((path, options) => apiJson(path, { ...options, signal })))
  const remotes = ['library', 'grimmory'].map((kind) => libraryHistorySource({
    kind, prefix: 'catalog-import', api, jsonBody, state, perform,
    classes: { field: 'catalog-import-field', hint: 'catalog-import-summary', group: 'catalog-import-remote' },
  }))
  const historyFile = el('input', { type: 'file', accept: '.json,application/json' })
  const calibre = {
    value: 'calibre', label: 'Calibre-Web Automated', allowed: () => Boolean(state.user?.standalone),
    reset() { historyFile.value = '' },
    fields: [
      el('p', { className: 'catalog-import-summary' },
        'Use tools/calibre-history.mjs on local database backups to export one reader’s statuses, approximate EPUB progress and private shelves. Keep both databases on your computer.'),
      el('label', { className: 'catalog-import-field' }, el('span', { textContent: 'Converted reading history (JSON)' }), historyFile),
    ],
  }
  const source = audiobookshelfSource({
    prefix: 'catalog-import', file, fileField, fileLabel, requireUsername: true, includeReading: true,
    allowed: () => ({ backup: Boolean(state.user?.canImportAudiobookshelf), live: Boolean(state.user?.canImportAudiobookshelfLive) }),
    perform,
    note: 'Resume and bookmarks are checked against the destination audio tracks.',
    classes: { field: 'catalog-import-field', hint: 'catalog-import-summary' },
    extras: [...remotes, calibre],
  })
  const preview = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Preview' })
  const outcome = el('p', { className: 'catalog-import-outcome', hidden: true })
  const setup = el('form', { className: 'catalog-import-setup' },
    el('p', { className: 'catalog-import-summary' }, 'Bring your ratings, status, finish dates, reading or listening history, highlights, bookmarks, and collections into this library. Existing ratings and statuses stay in place.'),
    el('label', { className: 'catalog-import-field' }, el('span', { textContent: 'Destination library' }), library),
    source.option,
    fileField,
    ...source.fields,
    el('div', { className: 'dialog-actions' }, preview))

  const summary = el('p', { className: 'catalog-import-summary' })
  const tabs = el('div', { className: 'admin-tabs', role: 'group', 'aria-label': 'Rows by status' })
  const filter = el('input', { type: 'search', placeholder: 'Filter by title or author', 'aria-label': 'Filter rows by title or author' })
  const rows = el('ul', { className: 'admin-list catalog-import-rows' })
  const previous = button('Previous', 'btn-ghost btn-small')
  const next = button('Next', 'btn-ghost btn-small')
  const pageLabel = el('span', { 'aria-live': 'polite' })
  const pager = el('nav', { className: 'catalog-import-pager', 'aria-label': 'Preview pages' }, previous, pageLabel, next)
  const collectionList = el('ul', { className: 'admin-list catalog-import-collection-list' })
  const collectionNote = el('p', { className: 'catalog-import-summary' })
  const copyAll = button('Create private copies', 'btn-ghost btn-small')
  const copyActions = el('div', { hidden: true }, copyAll)
  const creating = el('p', { className: 'catalog-import-summary', 'aria-live': 'polite', hidden: true })
  const collections = el('section', { className: 'catalog-import-collections', hidden: true, 'aria-labelledby': 'catalog-import-collections-title' },
    el('h3', { id: 'catalog-import-collections-title', textContent: 'Collections' }),
    collectionNote, copyActions, collectionList, creating)
  const back = button('Back', 'btn-ghost')
  const apply = button('Import', 'btn-primary')
  const review = el('section', { className: 'catalog-import-review', hidden: true, 'aria-label': 'Import preview' },
    summary, tabs, filter, rows, pager, collections,
    el('div', { className: 'catalog-import-bar' }, back, apply))

  const history = el('ul', { className: 'admin-list' })
  const historySection = el('section', { className: 'catalog-import-history', 'aria-labelledby': 'catalog-import-history-title' },
    el('h3', { id: 'catalog-import-history-title', textContent: 'Previous imports' }), history)

  const body = el('fieldset', { className: 'catalog-import-body' }, setup, outcome, review, historySection)
  const dialog = el('dialog', { className: 'admin-dialog catalog-import', 'aria-labelledby': 'catalog-import-title' },
    el('div', { className: 'admin-heading' },
      el('h2', { id: 'catalog-import-title', textContent: 'Import reading data' }),
      el('div', { className: 'catalog-import-heading-actions' }, cancel, closeButton)),
    status, body)
  document.body.append(dialog)

  let scope
  let request
  let busy = false
  let libraries = []
  let playlistEntries = null
  let plan = null
  let groups = {}
  let choices = new Map()
  let mappings = new Map()
  let drafts = new Map()
  let nameInputs = new Map()
  let collectionSources = []
  let collectionDestinations = []
  let canCreate = false
  let current = 'matched'
  let page = 0
  let needle = ''

  function say(message, tone) {
    status.textContent = message
    status.dataset.tone = tone ?? ''
  }

  function setBusy(on) {
    busy = on
    body.disabled = on
    dialog.setAttribute('aria-busy', String(on))
    cancel.hidden = !on
  }

  function describe(error) {
    if (error.status === 400) return 'Choose a valid Enve catalog JSON export or review the selected matches.'
    if (error.status === 403 || error.status === 404) return 'This library or import is unavailable.'
    if (error.status === 408) return 'The request timed out. Try a smaller library or export.'
    if (error.status === 413) return 'The library or export is too large for this import.'
    if (error.status === 429) return 'Another import is running. Wait for it to finish.'
    return error.message
  }

  async function run(action) {
    if (busy) return
    const session = scope
    const controller = new AbortController()
    const stop = () => controller.abort()
    session.signal.addEventListener('abort', stop, { once: true })
    request = controller
    setBusy(true)
    say('Working…')
    try {
      const message = await action(controller.signal)
      if (!session.signal.aborted) say(message ?? '')
    } catch (error) {
      if (!session.signal.aborted) say(controller.signal.aborted ? 'Cancelled.' : describe(error), 'error')
    } finally {
      session.signal.removeEventListener('abort', stop)
      if (!session.signal.aborted) setBusy(false)
    }
  }

  async function loadLibraries(signal) {
    const selected = libraries[library.selectedIndex]?.id
    libraries = await apiJson('/libraries', { signal })
    library.replaceChildren(...libraries.map(({ name }, index) => new Option(name, String(index))))
    const keep = libraries.findIndex(({ id }) => id === selected)
    if (keep >= 0) library.selectedIndex = keep
    preview.disabled = !libraries.length
    if (!libraries.length) throw new Error('No libraries are available.')
  }

  async function loadHistory(signal) {
    const { items } = await apiJson('/enve/catalog-import/history', { signal })
    history.replaceChildren(...items.map(historyRow))
    if (!items.length) history.append(el('li', { textContent: 'No previous imports.' }))
  }

  function historyRow(item) {
    const when = dateText(item.createdAt)
    const detail = [when, countsText(item.counts)]
    if (item.undoneAt) detail.push('Undone ' + dateText(item.undoneAt))
    else if (item.collectionsPending) detail.push('Collection work pending')
    const row = el('li', {},
      el('div', { className: 'catalog-import-meta' },
        el('strong', { textContent: item.libraryName }),
        el('small', { textContent: detail.join(' · ') })))
    if (!item.undoneAt && (item.counts?.books > 0 || item.collectionsPending || item.counts?.unconfirmedMemberships)) {
      const undo = button('Undo', 'btn-ghost btn-small', { 'aria-label': `Undo import into ${item.libraryName} from ${when}` })
      undo.onclick = () => {
        if (busy || !window.confirm(`Undo the import into ${item.libraryName} from ${when}?`)) return
        run(async (signal) => {
          const result = await apiJson(`/enve/catalog-import/${encodeURIComponent(item.id)}/undo`, {
            method: 'POST', signal, ...jsonBody({}),
          })
          await loadHistory(signal)
          return `Undo restored ${result.restored} and skipped ${result.skipped}.`
        })
      }
      row.append(undo)
    }
    if (!item.undoneAt && item.collectionsPending) {
      const retry = button('Retry collection work', 'btn-ghost btn-small', {
        'aria-label': `Retry collection work for the import into ${item.libraryName} from ${when}`,
      })
      retry.onclick = () => run(async (signal) => {
        const result = await apiJson(`/enve/catalog-import/${encodeURIComponent(item.id)}/collections/retry`, {
          method: 'POST', signal, ...jsonBody({}),
        })
        await loadHistory(signal)
        return `Collection retry: ${countsText(result.counts)}.${result.collectionsPending ? ' Some work is still pending.' : ''}`
      })
      row.append(retry)
    }
    return row
  }

  function showSetup() {
    plan = null
    review.hidden = true
    setup.hidden = false
    historySection.hidden = false
  }

  function showPreview(result, positions = null) {
    playlistEntries = positions
    plan = result.plan
    groups = Object.fromEntries(STATUSES.map(([key]) => [key, []]))
    choices = new Map()
    for (const item of result.items) {
      item.search = [item.title, authorsText(item.authors), pairedEdition(item, '').label].join(' ').toLowerCase()
      groups[item.status]?.push(item)
      if (item.status === 'matched') choices.set(item.row, item.target.id)
    }
    current = STATUSES.find(([key]) => groups[key].length)?.[0] ?? 'matched'
    page = 0
    needle = filter.value = ''
    summary.textContent = result.library.name
    tabs.replaceChildren(...STATUSES.filter(([key]) => result.counts[key] > 0).map(([key, label]) => {
      const tab = button(`${label} ${result.counts[key]}`, 'btn-ghost btn-small', { 'aria-pressed': String(key === current) })
      tab.onclick = () => {
        current = key
        page = 0
        for (const other of tabs.children) other.setAttribute('aria-pressed', String(other === tab))
        renderRows()
      }
      return tab
    }))
    setup.hidden = true
    outcome.hidden = true
    historySection.hidden = true
    review.hidden = false
    renderRows()
    renderCollections(result.collectionSources ?? [], result.collectionDestinations ?? [], result.canCreateCollections === true)
    renderSelection()
  }

  function renderCollections(sources, destinations, create) {
    mappings = new Map()
    drafts = new Map()
    collectionSources = sources
    collectionDestinations = destinations
    canCreate = create
    collections.hidden = !sources.length
    copyActions.hidden = !create || Boolean(playlistEntries)
    if (playlistEntries && create && sources.length === 1) {
      const [source] = sources
      drafts.set(source.id, distinctName(source.name, destinations.map(item => item.name)))
      mappings.set(source.id, { create: true })
    }
    if (!sources.length) {
      nameInputs = new Map()
      collectionList.replaceChildren()
      renderCreating()
      return
    }
    collectionNote.textContent = create
      ? 'Choose an existing private collection or create one for each list. Only selected books are added. Empty lists are skipped. Undo removes new collections unless you’ve edited them.'
      : destinations.length
        ? 'Copy books from each source collection into one of your private collections. Only books you import are added. Several sources can share a destination. Undo keeps collections you edit after the import.'
        : 'You have no private collections to copy into. Create one first, then preview again.'
    if (create && !playlistEntries && sources.some(source => source.playlist)) {
      collectionNote.textContent += ' Choose a new collection to keep playlist order and repeats. Existing collections receive each book once.'
    }
    renderCollectionList()
  }

  function renderCollectionList() {
    nameInputs = new Map()
    collectionList.replaceChildren(...collectionSources.map(collectionRow))
    renderCreating()
  }

  function collectionRow(source) {
    const mapping = mappings.get(source.id)
    const select = el('select', {
      'aria-label': `Destination collection for ${source.name}`,
      disabled: !collectionDestinations.length && !canCreate,
    },
    new Option('Skip', ''),
    canCreate ? new Option('New private collection', NEW_COLLECTION) : null,
    ...collectionDestinations.map(({ name }, index) => new Option(name, String(index))))
    select.value = !mapping ? '' : mapping.create ? NEW_COLLECTION
      : String(collectionDestinations.findIndex(({ id }) => id === mapping.destinationId))
    const meta = el('div', { className: 'catalog-import-meta' },
      el('strong', { textContent: source.name }),
      el('small', { textContent: `${source.playlist ? 'Playlist · ' : ''}${source.books} ${source.books === 1 ? 'book' : 'books'} matched or in review` }))
    let field = null
    if (canCreate) {
      const input = el('input', {
        type: 'text', maxLength: NAME_LIMIT, required: true, autocomplete: 'off',
        value: drafts.get(source.id) ?? source.name.slice(0, NAME_LIMIT),
        'aria-label': `New private collection name for ${source.name}`,
      })
      input.oninput = () => {
        drafts.set(source.id, input.value)
        input.removeAttribute('aria-invalid')
        renderCreating()
      }
      nameInputs.set(source.id, input)
      field = el('label', { className: 'catalog-import-field', hidden: !mapping?.create },
        el('span', { textContent: 'New collection name', 'aria-hidden': 'true' }), input)
      meta.append(field)
    }
    select.onchange = () => {
      if (select.value === NEW_COLLECTION) {
        if (!drafts.has(source.id)) drafts.set(source.id, nameInputs.get(source.id).value)
        mappings.set(source.id, { create: true })
      } else {
        const destination = collectionDestinations[select.value]
        if (destination) mappings.set(source.id, { destinationId: destination.id })
        else mappings.delete(source.id)
      }
      if (field) field.hidden = select.value !== NEW_COLLECTION
      renderCreating()
    }
    return el('li', {}, meta, playlistEntries && canCreate ? null : select)
  }

  const creatingNames = () => collectionSources
    .filter(({ id }) => mappings.get(id)?.create)
    .map(({ id }) => ({ id, name: (drafts.get(id) ?? '').trim() }))

  function renderCreating() {
    const names = creatingNames()
    copyAll.disabled = collectionSources.every(({ id }) => mappings.has(id))
    creating.hidden = !names.length
    const shown = names.map(({ name }) => name).filter(Boolean)
    creating.textContent = names.length
      ? `New private collections with selected books will be created on import. ${shown.join(' · ')}`
      : ''
  }

  function distinctName(base, taken) {
    const root = base.trim() || 'Imported collection'
    for (let copy = 1; ; copy++) {
      const suffix = copy === 1 ? '' : ` (${copy})`
      const name = root.slice(0, NAME_LIMIT - suffix.length).trimEnd() + suffix
      if (!reservedName(name) && !taken.some((other) => sameName(other, name))) return name
    }
  }

  function newNameProblem() {
    const used = []
    for (const { id, name } of creatingNames()) {
      const problem = !name ? 'Name each new private collection.'
        : name.length > NAME_LIMIT ? `Keep new collection names to ${NAME_LIMIT} characters.`
          : reservedName(name) ? 'Kobo is reserved. Choose another collection name.'
            : collectionDestinations.some((destination) => sameName(destination.name, name))
              ? `You already have a private collection named ${name}.`
              : used.some((other) => sameName(other, name)) ? `More than one new collection is named ${name}.` : null
      if (problem) {
        const input = nameInputs.get(id)
        input.setAttribute('aria-invalid', 'true')
        input.focus()
        return problem
      }
      used.push(name)
    }
    return null
  }

  copyAll.onclick = () => {
    const taken = [...collectionDestinations.map(({ name }) => name), ...creatingNames().map(({ name }) => name)]
    let added = 0
    for (const source of collectionSources) {
      if (mappings.has(source.id)) continue
      const name = distinctName(drafts.get(source.id) ?? source.name, taken)
      drafts.set(source.id, name)
      mappings.set(source.id, { create: true })
      taken.push(name)
      added++
    }
    renderCollectionList()
    if (added) say(`${added} skipped ${added === 1 ? 'collection is' : 'collections are'} set to new private copies. Review the names, then import.`)
  }

  function renderSelection() {
    const count = choices.size
    apply.textContent = count ? `Import ${count} ${count === 1 ? 'book' : 'books'}` : 'Import'
    const duplicate = new Set(choices.values()).size !== count
    if (playlistEntries && canCreate) {
      const selected = [...choices.keys()].reduce((total, row) => total + playlistEntries[row], 0)
      const total = playlistEntries.reduce((sum, entries) => sum + entries, 0)
      collectionNote.textContent = `${selected} of ${total} entries selected. A new private collection keeps the order and repeats of selected books. Unmatched books are skipped.`
    }
    apply.disabled = !count || duplicate
    if (duplicate) say('Choose one source row for each destination book.', 'error')
    else if (status.textContent === 'Choose one source row for each destination book.') say('')
  }

  function renderRows() {
    const visible = needle ? groups[current].filter((item) => item.search.includes(needle)) : groups[current]
    const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
    page = Math.min(page, pages - 1)
    rows.replaceChildren(...visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(itemRow))
    if (!visible.length) rows.append(el('li', { className: 'catalog-import-empty', textContent: needle ? 'No rows match this filter.' : 'No rows.' }))
    pageLabel.textContent = `Page ${page + 1} of ${pages}`
    previous.disabled = page === 0
    next.disabled = page >= pages - 1
    pager.hidden = pages < 2
  }

  function itemRow(item) {
    const paired = pairedEdition(item, item.title || `Row ${item.row}`)
    const title = paired.name
    const lines = [el('strong', { textContent: item.title || `Row ${item.row}` })]
    if (paired.note) lines.push(el('small', { textContent: paired.note }))
    const byline = authorsText(item.authors)
    if (byline) lines.push(el('small', { textContent: byline }))
    if (item.incomingStatus) lines.push(el('small', { textContent: 'Source status · ' + STATUS_LABELS[item.incomingStatus] }))
    if (item.target) {
      lines.push(el('small', { className: 'catalog-import-target', textContent: `${item.target.title} · ${formatsText(item.target.formats)}` }))
    }
    if (item.reason) lines.push(el('small', { textContent: item.reason }))
    const detail = item.status === 'review'
      ? el('small', { className: 'catalog-import-target', id: `catalog-import-edition-${item.row}` })
      : null
    if (detail) {
      if (item.truncated) lines.push(el('small', { textContent: TRUNCATED_NOTE }))
      lines.push(detail)
    }
    if (Number.isInteger(item.positionCount) && item.positionCount > 0) {
      const saved = item.positionCount === 1 ? '1 saved position' : `${item.positionCount} saved positions`
      const proof = item.audioEvidence ? 'requires matching ordered audio tracks' : 'requires matching file bytes'
      const positionLabel = item.ebookPercentage != null
        ? `${item.ebookPercentage}% read · approximate · requires matching format and file size`
        : `${saved} · ${proof}`
      lines.push(el('small', { textContent: positionLabel }))
    }
    if (Number.isInteger(item.markCount) && item.markCount > 0) {
      const marks = item.markCount === 1 ? '1 highlight or bookmark' : `${item.markCount} highlights or bookmarks`
      lines.push(el('small', { textContent: marks }))
    }
    const row = el('li', {}, el('div', { className: 'catalog-import-meta' }, ...lines))

    if (item.status === 'matched') {
      const box = el('input', { type: 'checkbox', checked: choices.has(item.row), 'aria-label': `Import ${title}` })
      box.onchange = () => {
        if (box.checked) choices.set(item.row, item.target.id)
        else choices.delete(item.row)
        renderSelection()
      }
      row.append(el('label', { className: 'catalog-import-toggle' }, box, el('span', { textContent: 'Import', 'aria-hidden': 'true' })))
    } else if (item.status === 'review') {
      const select = el('select', { 'aria-label': `Match for ${title}`, 'aria-describedby': detail.id },
        new Option('Skip', ''),
        ...editionLabels(item).map((label, index) => new Option(label, String(index))))
      const summarize = () => { detail.textContent = editionSummary(item, item.candidates[select.value]) }
      const chosen = item.candidates.findIndex(({ id }) => id === choices.get(item.row))
      select.value = chosen >= 0 ? String(chosen) : ''
      summarize()
      select.onchange = () => {
        const candidate = item.candidates[select.value]
        if (candidate) choices.set(item.row, candidate.id)
        else choices.delete(item.row)
        summarize()
        renderSelection()
      }
      row.append(select)
    }
    return row
  }

  function turn(delta) {
    page += delta
    renderRows()
    tabs.scrollIntoView({ block: 'nearest' })
  }

  setup.onsubmit = (event) => {
    event.preventDefault()
    const convertedHistory = source.mode() === calibre.value
    const picked = (convertedHistory ? historyFile : file).files[0]
    if (convertedHistory && !picked) return say('Choose a converted Calibre history file.', 'error')
    const destination = libraries[library.selectedIndex]
    const remote = remotes.find(({ value }) => value === source.mode())
    if (remote) {
      const invalid = destination ? remote.check() : 'Choose a destination library.'
      if (invalid) {
        say(invalid, 'error')
        return
      }
      run(async (signal) => {
        say('Reading your history from the source server…')
        const result = await remote.preview((path, options) => apiJson(path, { ...options, signal }), destination.id)
        showPreview(result)
        const from = `${result.source.username} · ${result.source.name}`
        summary.textContent = `${result.library.name} for ${state.user.username}, from ${from}`
        const skipped = result.source.skipped
        if (skipped) {
          const omissions = [
            ['statuses', 'reading status', 'reading statuses'], ['sessions', 'session', 'sessions'],
            ['positions', 'position', 'positions'], ['marks', 'mark', 'marks'],
          ].filter(([key]) => skipped[key]).map(([key, one, many]) => skipped[key] + ' ' + (skipped[key] === 1 ? one : many))
          if (omissions.length) summary.textContent += '. This preview leaves out ' + new Intl.ListFormat('en').format(omissions) + '.'
        }
        return 'Review the matches before importing your history.'
      })
      return
    }
    const external = source.active()
    if (!destination || (!external && !picked)) return
    const invalid = external ? source.check() : picked.size > MAX_BYTES && 'Choose an export of 16 MiB or less.'
    if (invalid) {
      say(invalid, 'error')
      return
    }
    run(async (signal) => {
      let exported
      let converted
      let positions
      if (external) {
        say(source.progress())
        const conversion = await source.convert((path, options) => apiJson(path, { ...options, signal }))
        exported = conversion.document
        converted = source.summary(conversion.source)
        if (conversion.source.playlistName) positions = exported.books.map(book => book.collections[0].positions.length)
      } else {
        try {
          exported = JSON.parse(await picked.text())
        } catch {
          throw new Error('This file is not valid JSON.')
        }
      }
      if (convertedHistory && (exported?.source !== 'calibre-web-automated' || exported.schema !== 'enve-catalog-v1'))
        throw new Error('Choose the JSON file created by tools/calibre-history.mjs.')
      const result = await apiJson('/enve/catalog-import/preview', {
        method: 'POST', signal, ...jsonBody({ libraryId: destination.id, document: exported }),
      })
      showPreview(result, positions)
      if (exported?.source === 'calibre-web-automated') {
        const part = Number.isSafeInteger(exported.part) ? ' · Part ' + exported.part : ''
        summary.textContent = `Calibre-Web Automated${part} → ${result.library.name} for ${state.user.username}`
        return 'Review each edition and map shelves to private collections. For later files, reuse the collections you already created.'
      }
      return converted
    })
  }

  apply.onclick = () => {
    if (!plan || !choices.size) return
    const problem = newNameProblem()
    if (problem) {
      say(problem, 'error')
      return
    }
    const payload = { plan, choices: [...choices].map(([row, bookId]) => ({ row, bookId })) }
    const creates = [...mappings.values()].some(({ create }) => create)
    if (mappings.size) {
      payload.collectionMappings = [...mappings].map(([sourceId, mapping]) => mapping.create
        ? { sourceId, createName: drafts.get(sourceId).trim() }
        : { sourceId, destinationId: mapping.destinationId })
    }
    run(async (signal) => {
      let result
      try {
        result = await apiJson('/enve/catalog-import/apply', { method: 'POST', signal, ...jsonBody(payload) })
      } catch (error) {
        if (error.status === 400 && creates) {
          throw new Error('A new collection name is unavailable. Rename it, then import again.')
        }
        if (![404, 409].includes(error.status)) throw error
        showSetup()
        throw new Error('This preview is out of date. Preview the export again.')
      }
      showSetup()
      file.value = ''
      calibre.reset()
      const counts = result.counts ?? {}
      const listed = COUNT_LABELS.filter(([key]) => counts[key]).map(([key]) => key)
      outcome.textContent = listed.some((key) => !NOT_CARRIED.has(key))
        ? `Imported ${countsText(counts)}.${counts.books ? ` ${result.unchanged} unchanged.` : ''}`
        : listed.length
          ? `${countsText(counts)}. The existing library data stayed in place.`
          : 'These selections already have the data in this export.'
      if (result.collectionsPending) outcome.textContent += ' Some collection work is still pending. Retry it from Previous imports.'
      outcome.hidden = false
      await loadHistory(signal)
    })
  }

  back.onclick = showSetup
  previous.onclick = () => turn(-1)
  next.onclick = () => turn(1)
  filter.oninput = () => {
    needle = filter.value.trim().toLowerCase()
    page = 0
    renderRows()
  }
  cancel.onclick = () => request?.abort()
  closeButton.onclick = () => close()
  dialog.addEventListener('close', () => {
    scope?.abort()
    source.reset()
  })

  function open() {
    if (dialog.open) return
    scope?.abort()
    scope = new AbortController()
    setBusy(false)
    showSetup()
    setup.reset()
    source.reset()
    outcome.hidden = true
    rows.replaceChildren()
    history.replaceChildren()
    say('')
    dialog.showModal()
    run(async (signal) => {
      await Promise.all([loadLibraries(signal), loadHistory(signal)])
    })
  }

  function close() {
    scope?.abort()
    dialog.close()
  }

  return { open, close }
}
