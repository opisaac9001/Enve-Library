import { audiobookshelfSource, pairedEdition } from './audiobookshelf-import.js'
import { TRUNCATED_NOTE, editionLabels, editionSummary } from './import-edition.js'
import { absSidecar } from './abs-sidecar.js'

const PAGE_SIZE = 50
const BATCH = 50
const MAX_BYTES = 16 * 1024 * 1024
const GROUPS = [['matched', 'Matched'], ['review', 'Suggested'], ['unmatched', 'Unmatched'], ['skipped', 'Skipped']]
const GROUP_NOTES = {
  matched: 'Choose editions to include in this batch.',
  review: 'Title and author suggestions. Confirm the right edition or skip the row.',
  unmatched: 'No edition in this library matched these rows. They cannot be imported.',
  skipped: 'These rows were left out of matching.',
}
const FIELD_STATUS = { change: 'Change', locked: 'Locked', unchanged: 'Same', preserved: 'Kept', unavailable: 'Unavailable',
  same: 'Same', kept: 'Kept', unmatched: 'Unmatched', restore: 'Restore', changed: 'Changed' }
const LABELS = 'catalogLabels'
const LABELS_FEATURE = 'catalog-labels-v1'
const UNDO_FEATURE = 'metadata-import-undo-v1'
const ART_UNDO_FEATURE = 'metadata-import-art-undo-v1'
const COVER_KEYS = new Set(['cover', 'audiobookCover'])
const UNAVAILABLE = {
  cover: 'This book cover is unavailable for this edition.',
  audiobookCover: 'This audiobook cover is unavailable for this edition.',
}
const MAX_COVER_CHARS = 437000
const JPEG_DATA_URL = /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/
const RESULT = {
  failed: ['Failed', 'Review this edition again before applying.'],
  stale: ['Changed since review', 'The edition changed after your review, so it was left alone. Review it again before applying.'],
  partial: ['Partly saved', 'Review this edition again to see which fields still need changes.'],
  unverified: ['Unconfirmed', 'The write was interrupted before it could be checked.'],
  notAttempted: ['Not started', 'Resume to apply this edition if the reviewed values still match.'],
  updated: ['Updated', ''],
  skipped: ['No change', 'Values already matched or the fields are locked.'],
}
const RESULT_ORDER = Object.keys(RESULT)
const RESOLVED = new Set(['updated', 'skipped'])
const WARNINGS = [
  'These edits affect everyone who can see the editions. Server settings control which changes are saved to disk.',
  'Shared edits have no import undo. Changing edition details can also prevent undo for an earlier reading import.',
]
const UNDO_WARNING = 'You can undo this run from Previous runs while it is one of your 30 most recent. Undo restores only fields nobody changed since. Changing edition details can also prevent undo for an earlier reading import.'
const LABEL_UNDO_WARNING = 'You can undo this run from Previous runs while it is one of your 30 most recent. Undo restores only labels nobody changed since, for series and contributors still credited.'
const UNDO_WARNINGS = [
  'Restored values are shared with everyone who can see these editions. Server settings control which changes are saved to disk.',
  'Fields changed or locked since the import keep their current values. Cover art and series or contributor labels are not restored.',
  'A run can be undone once. Fields kept now cannot be restored later.',
]
const ART_UNDO_WARNING = 'Changed or locked fields keep their current values. Undo restores a previous custom cover or removes the imported image. Labels require the same series or contributor credit.'
const SCANNED_NOTE = 'Every row needs your confirmation and every field starts unchecked. Applied changes are shared with everyone who can see the editions, locked fields are kept'
const UNDO_NOTES = { changed: 'Changed since this import. Keeps its current value.', locked: 'Locked in the catalog. Keeps its current value.' }
const RESUME_NOTE = 'Resume checks interrupted writes and continues queued editions that still match the review. Review failed or changed editions again before applying.'
const MIB = 1024 * 1024
const SCANNED = 'scanned'
const SCANNED_SCHEMA = 'scanned-metadata-v1'
const SCANNED_FILES = { abs: 'metadata.json', calibre: 'metadata.opf' }
const SCANNED_REVIEW = 'Confirm the edition beside each metadata file. If several books share a folder, check which one the file describes.'
const SCANNED_TRAIL = 200
const CALIBRE_CATALOG = 'calibre-catalog'
const CALIBRE_CATALOG_FEATURE = 'calibre-catalog-v1'
const CALIBRE_CATALOG_INVALID = 'Choose a JSON file written by tools/calibre-catalog.mjs. Nothing was sent.'
const catalogColumns = ['title', 'publisher', 'language', 'description', 'publishedDate', 'series', 'isbn10', 'isbn13']
const catalogLists = ['authors', 'formats', 'tags']

function catalogBook(row) {
  if (!row || typeof row.title !== 'string') throw new Error(CALIBRE_CATALOG_INVALID)
  const book = {}
  for (const key of catalogColumns) if (typeof row[key] === 'string') book[key] = row[key]
  for (const key of ['publishedYear', 'seriesIndex', 'pageCount']) if (Number.isFinite(row[key])) book[key] = row[key]
  for (const key of catalogLists) {
    if (Array.isArray(row[key])) book[key] = row[key].filter(value => typeof value === 'string')
  }
  const ids = row.externalIds
  if (ids) book.externalIds = Object.fromEntries(['asin', 'googleId', 'openlibraryId']
    .filter(key => typeof ids[key] === 'string').map(key => [key, ids[key]]))
  return book
}

let sequence = 0

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

function button(text, className, props = {}) {
  return el('button', { type: 'button', className: 'btn ' + className, textContent: text, ...props })
}

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`
const listText = (values) => (values ?? []).join(', ')
const formatsText = (formats) => (formats ?? []).map((f) => String(f).toUpperCase()).join(' · ')
const dateText = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length)
const valueText = (v) => isEmpty(v) ? 'empty' : Array.isArray(v) ? v.join(', ') : String(v)
const isCoverUrl = (v) => typeof v === 'string' && v.length <= MAX_COVER_CHARS && JPEG_DATA_URL.test(v)

function tallyText(items) {
  const counts = {}
  for (const item of items) counts[item.status] = (counts[item.status] ?? 0) + 1
  return RESULT_ORDER.filter((s) => counts[s]).map((s) => `${counts[s]} ${RESULT[s][0].toLowerCase()}`).join(' · ') || 'No editions'
}

function describe(error) {
  switch (error.status) {
    case 400: return 'The server rejected this request. Check the export and your choices.'
    case 403: return 'You no longer have permission to edit shared metadata.'
    case 404: return 'This library, match or run is no longer available.'
    case 408: return 'The request timed out. Try again.'
    case 413: return 'This export is too large. Use one of 16 MiB and 5,000 rows or fewer.'
    case 429: return 'Another metadata import is running. Try again when it finishes.'
    default: return 'Something went wrong. Check your connection and try again.'
  }
}

const OPF = 'http://www.idpf.org/2007/opf'
const DC = 'http://purl.org/dc/elements/1.1/'
const sharedFields = new Set(['title', 'creator', 'contributor', 'subject', 'publisher', 'language', 'date', 'description', 'identifier'])

function sharedPackage(text, label) {
  const invalid = new Error(label + ' is not a valid OPF package. Nothing was sent.')
  if (text.includes('<!DOCTYPE')) throw invalid
  const root = new DOMParser().parseFromString(text, 'application/xml').documentElement
  if (root.localName !== 'package' || root.namespaceURI !== OPF || root.getElementsByTagName('parsererror').length) throw invalid
  const metadata = [...root.children].filter(node => node.namespaceURI === OPF && node.localName === 'metadata')
  if (metadata.length !== 1) throw invalid

  // Sidecars may also contain private annotations, custom columns and file paths.
  const clean = document.implementation.createDocument(OPF, 'package')
  const target = clean.createElementNS(OPF, 'metadata')
  clean.documentElement.setAttribute('version', '2.0')
  clean.documentElement.append(target)
  const sharedRole = role => /^(aut|edt|trl|ill|cov|nrt)$/i.test(role?.trim())
  const credited = new Set()
  for (const field of metadata[0].children) {
    if (field.namespaceURI === OPF && field.localName === 'meta' && field.getAttribute('property') === 'role'
        && sharedRole(field.textContent)) credited.add(field.getAttribute('refines'))
  }
  for (const field of metadata[0].children) {
    const key = field.localName
    if (field.namespaceURI === OPF && key === 'meta') {
      const name = field.getAttribute('name')
      const meta = clean.createElementNS(OPF, 'meta')
      const property = field.getAttribute('property')
      if (['calibre:series', 'calibre:series_index', 'calibre:fallback_language'].includes(name)) {
        meta.setAttribute('name', name)
        meta.setAttribute('content', field.getAttribute('content') ?? '')
      } else if (['belongs-to-collection', 'collection-type', 'group-position', 'role'].includes(property)) {
        meta.setAttribute('property', property)
        if (field.id) meta.setAttribute('id', field.id)
        if (field.hasAttribute('refines')) meta.setAttribute('refines', field.getAttribute('refines'))
        meta.textContent = field.textContent
      } else continue
      target.append(meta)
    } else if (field.namespaceURI === DC && sharedFields.has(key)) {
      const scheme = field.getAttributeNS(OPF, 'scheme') || field.getAttribute('scheme')
      const role = field.getAttributeNS(OPF, 'role') || field.getAttribute('role')
      if (key === 'identifier') {
        const type = scheme || /^(?:urn:)?([^:]+):/i.exec(field.textContent.trim())?.[1]
        if (!/^(isbn(10|13)?|google|openlibrary|applebooks)$/i.test(type)) continue
      }
      if (key === 'contributor' && !sharedRole(role) && !(field.id && credited.has('#' + field.id))) continue
      const entry = clean.createElementNS(DC, 'dc:' + key)
      if ((key === 'creator' || key === 'contributor') && field.id) entry.setAttribute('id', field.id)
      const event = field.getAttributeNS(OPF, 'event') || field.getAttribute('event')
      if (key === 'date' && event) entry.setAttributeNS(OPF, 'opf:event', event)
      if (scheme) entry.setAttributeNS(OPF, 'opf:scheme', scheme)
      if (role) entry.setAttributeNS(OPF, 'opf:role', role)
      entry.textContent = field.textContent
      target.append(entry)
    }
  }
  return new XMLSerializer().serializeToString(clean)
}

function absProject(text, label) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error(label + ' is not valid JSON. Nothing was sent.')
  }
  try {
    return absSidecar(value)
  } catch (error) {
    throw new Error(`${label} could not be used (${error.message.replace(/\.$/, '')}). Nothing was sent.`)
  }
}

const SIDECARS = [
  { value: 'calibre', label: 'Calibre metadata (.opf)', kind: 'Calibre metadata', schema: 'calibre-opf-v1', name: 'metadata.opf',
    ext: /\.opf$/i, accept: '.opf', limit: 500, bytes: MIB, total: 8 * MIB, folder: 'Or a Calibre library folder',
    kept: 'Private annotations, custom columns and book files', project: sharedPackage },
  { value: 'audiobookshelf-metadata', label: 'Audiobookshelf metadata (metadata.json)', kind: 'Audiobookshelf metadata',
    schema: 'audiobookshelf-metadata-v1', name: 'metadata.json', ext: /\.json$/i, accept: '.json,application/json', limit: 250,
    bytes: 2 * MIB, folder: 'Or an Audiobookshelf library folder', kept: 'Listening history, chapters, file paths and audio', project: absProject },
]

function sidecarSource(prefix, state, config) {
  const { value, kind, name: sidecar, ext, limit, bytes: maxBytes, total: totalLimit } = config
  const size = `${maxBytes / MIB} MiB`
  const files = el('input', { id: `${prefix}-${value}-files`, type: 'file', multiple: true, accept: config.accept })
  const folder = el('input', { id: `${prefix}-${value}-folder`, type: 'file', multiple: true, webkitdirectory: true })
  const scopeText = el('p', { className: 'meta-import-hint', role: 'status' })
  const group = el('div', { className: 'meta-import-step' },
    el('label', { className: 'meta-import-field', htmlFor: files.id }, el('span', { textContent: `${kind} files (${config.accept.split(',')[0]})` }), files),
    el('label', { className: 'meta-import-field', htmlFor: folder.id }, el('span', { textContent: config.folder }), folder),
    scopeText,
    el('p', { className: 'meta-import-hint', textContent:
      `Choose up to ${limit} files of ${size} each. For folders, Enve reads only ${sidecar}. Your browser sends catalog details for matching. ${config.kept} stay on this device.` }))
  const errors = {
    400: `Enve could not use one of these ${kind} files, so nothing was matched. Check that each file is an unmodified ${sidecar}.`,
    413: `These ${kind} files are too large. Use up to ${limit} files of ${size} each${totalLimit ? ` and ${totalLimit / MIB} MiB in total` : ''}.`,
  }
  const reply = new RegExp(`^${kind} file (\\d+) (.{1,100})$`)
  let picked = []
  let fromFolder = false

  const where = (index, name) => `File ${index + 1} (${name})`

  function clear() {
    files.value = folder.value = ''
    picked = []
    fromFolder = false
    scopeText.textContent = ''
  }

  files.onchange = () => {
    folder.value = ''
    fromFolder = false
    picked = [...files.files].map((file) => ({ file, name: file.name }))
    scopeText.textContent = picked.length ? `${plural(picked.length, 'file')} selected.` : ''
  }
  folder.onchange = () => {
    files.value = ''
    fromFolder = true
    const all = [...folder.files]
    picked = all.filter((file) => file.name === sidecar).map((file) => ({ file, name: file.webkitRelativePath || file.name }))
    const root = all[0]?.webkitRelativePath.split('/')[0]
    scopeText.textContent = all.length
      ? `${plural(picked.length, `${sidecar} file`)} in “${root}” (${plural(all.length, 'file')} scanned).`
      : ''
  }

  return {
    value,
    label: config.label,
    kind,
    fields: [group],
    allowed: () => Boolean(state.user?.standalone),
    reset: clear,
    count: () => picked.length,
    failure(status, message) {
      if (!errors[status]) return null
      const entry = reply.exec(message ?? '')
      if (entry && +entry[1] >= 1 && +entry[1] <= picked.length) return `${where(+entry[1] - 1, picked[+entry[1] - 1].name)} ${entry[2]}.`
      return errors[status]
    },
    check() {
      if (!picked.length) return fromFolder ? `No ${sidecar} files were found in this folder.` : `Choose ${kind} files or a library folder.`
      if (picked.length > limit) return `This selection has ${picked.length} metadata files. Choose ${limit} or fewer, for example a smaller folder.`
      let total = 0
      for (const [index, { file, name }] of picked.entries()) {
        if (!fromFolder && !ext.test(file.name)) return `${where(index, name)} does not end in ${config.accept.split(',')[0]}.`
        if (file.size > maxBytes) return `${where(index, name)} is larger than ${size}.`
        total += file.size
      }
      return totalLimit && total > totalLimit ? `These metadata files total more than ${totalLimit / MIB} MiB. Choose fewer files.` : ''
    },
    async document(signal) {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      const projected = []
      let payloadBytes = 0
      for (const [index, { file, name }] of picked.entries()) {
        signal.throwIfAborted()
        let bytes
        try {
          bytes = await file.arrayBuffer()
        } catch {
          throw new Error(`${where(index, name)} could not be read. Choose the files again.`)
        }
        let text
        try {
          text = decoder.decode(bytes)
        } catch {
          throw new Error(`${where(index, name)} is not UTF-8 text. Nothing was sent.`)
        }
        const row = config.project(text, where(index, name))
        payloadBytes += new Blob([JSON.stringify(row)]).size
        if (payloadBytes > MAX_BYTES) throw new Error('These metadata files are too large to send together. Choose fewer files.')
        projected.push(row)
      }
      signal.throwIfAborted()
      return { schema: config.schema, files: projected }
    },
  }
}

export function metadataImportDialog({ apiJson, jsonBody, state }) {
  const id = `meta-import-${++sequence}`
  const heading = el('h2', { id: `${id}-title`, tabIndex: -1, textContent: 'Import book details' })
  const status = el('p', { className: 'meta-import-status', role: 'status' })
  const cancel = button('Cancel', 'btn-ghost btn-small', { hidden: true })
  const closeButton = button('Close', 'btn-ghost btn-small')

  const library = el('select', { id: `${id}-library`, required: true })
  const file = el('input', { id: `${id}-file`, type: 'file', accept: '.json,application/json', required: true })
  const fileLabel = el('span', { textContent: 'Metadata file (JSON)' })
  const fileField = el('label', { className: 'meta-import-field', htmlFor: file.id }, fileLabel, file)
  const sidecars = SIDECARS.map((config) => sidecarSource(id, state, config))
  const sidecarFor = (mode) => sidecars.find((sidecar) => sidecar.value === mode)
  const catalogFile = el('input', { id: `${id}-calibre-catalog`, type: 'file', accept: '.json,application/json' })
  const calibreCatalog = {
    value: CALIBRE_CATALOG,
    label: 'Calibre catalog (JSON)',
    fields: [el('div', { className: 'meta-import-step' },
      el('p', { className: 'meta-import-hint', textContent:
        'Run node tools/calibre-catalog.mjs <metadata.db> <new-directory> on an offline backup. Choose one of the resulting JSON files. The database and reading history stay on your computer.' }),
      el('label', { className: 'meta-import-field', htmlFor: catalogFile.id }, el('span', { textContent: 'Calibre catalog file (.json)' }), catalogFile))],
    allowed: () => Boolean(state.user?.standalone) && features.has(CALIBRE_CATALOG_FEATURE),
    reset() {
      catalogFile.value = ''
    },
  }
  const [opfSidecar, ...otherSidecars] = sidecars
  const scannedFormat = el('select', { id: `${id}-scanned-format` },
    new Option('Audiobookshelf (metadata.json)', 'abs'), new Option('Calibre (metadata.opf)', 'calibre'))
  const scannedNote = el('p', { className: 'meta-import-hint' })
  const scanned = {
    value: SCANNED,
    label: 'Metadata files in scanned folders',
    fields: [el('div', { className: 'meta-import-step' },
      el('label', { className: 'meta-import-field', htmlFor: scannedFormat.id }, el('span', { textContent: 'Metadata file type' }), scannedFormat),
      el('p', { className: 'meta-import-hint', textContent:
        'Enve checks up to 50 editions at a time in this library’s scanned folders and reads only the chosen file from each edition’s own subfolder. Files at the folder root, links, excluded folders and unreadable files are skipped. Nothing is uploaded from this device.' }),
      scannedNote)],
    allowed: () => Boolean(state.user?.canImportScannedMetadata),
    reset() {
      scannedFormat.value = 'abs'
    },
  }
  const source = audiobookshelfSource({
    prefix: id, file, fileField, fileLabel, requireUsername: false, includeReading: false,
    allowed: () => ({ backup: Boolean(state.user?.canImportAudiobookshelf), live: Boolean(state.user?.canImportAudiobookshelfLive) }),
    canTransferCovers: () => Boolean(state.user?.canTransferCovers),
    perform: (task) => run(task),
    classes: { field: 'meta-import-field', hint: 'meta-import-hint', toggle: 'meta-import-toggle' },
    extras: [opfSidecar, calibreCatalog, ...otherSidecars, scanned],
  })
  const hint = el('p', { className: 'meta-import-hint', textContent:
    'You can also choose one book.metadata.json sidecar. Enve checks its file fingerprint in this library. For a Grimmory sidecar, review the suggested match. Upload artwork separately.' })
  const submit = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Match export' })
  const setup = el('form', { className: 'meta-import-step' },
    el('p', { className: 'meta-import-intro', textContent: 'Copy authors, series, tags and other shared fields from a catalog export into matching editions.' }),
    el('label', { className: 'meta-import-field', htmlFor: library.id }, el('span', { textContent: 'Library' }), library),
    source.option,
    fileField,
    hint,
    ...source.fields,
    el('div', { className: 'meta-import-bar' }, submit))
  const history = el('ul', { className: 'admin-list meta-import-history' })
  const historySection = el('section', { className: 'meta-import-step', 'aria-labelledby': `${id}-history` },
    el('h3', { id: `${id}-history`, textContent: 'Previous runs' }),
    el('p', { className: 'meta-import-hint', textContent: RESUME_NOTE }),
    history)

  const matchSummary = el('p', { className: 'meta-import-lead' })
  const tabs = el('div', { className: 'admin-tabs', role: 'group', 'aria-label': 'Rows by match result' })
  const groupNote = el('p', { className: 'meta-import-hint' })
  const filter = el('input', { type: 'search', placeholder: 'Search title or author', 'aria-label': 'Search rows by title or author' })
  const batchCount = el('span', { className: 'meta-import-count', 'aria-live': 'polite' })
  const selectPage = button('Select this page', 'btn-ghost btn-small')
  const clearBatch = button('Clear batch', 'btn-ghost btn-small')
  const rows = el('ul', { className: 'admin-list meta-import-rows', tabIndex: -1, 'aria-label': 'Export rows' })
  const previous = button('Previous', 'btn-ghost btn-small')
  const next = button('Next', 'btn-ghost btn-small')
  const pageLabel = el('span')
  const pager = el('nav', { className: 'meta-import-pager', 'aria-label': 'Row pages' }, previous, pageLabel, next)
  const folderBack = button('Previous folders', 'btn-ghost btn-small')
  const folderForward = button('Next folders', 'btn-ghost btn-small')
  const folderLabel = el('span')
  const folderNote = el('p', { className: 'meta-import-hint', 'aria-live': 'polite' })
  const folderSection = el('div', { hidden: true },
    el('nav', { className: 'meta-import-pager meta-folder-pager', 'aria-label': 'Folder pages' }, folderBack, folderLabel, folderForward),
    folderNote)
  const restart = button('Start over', 'btn-ghost')
  const toOptions = button('Choose fields', 'btn-primary')
  const matchStep = el('section', { className: 'meta-import-step', 'aria-label': 'Choose editions' },
    matchSummary, folderSection, tabs, groupNote, filter,
    el('div', { className: 'meta-import-batch' }, batchCount, el('span', { className: 'meta-import-batch-actions' }, selectPage, clearBatch)),
    rows, pager,
    el('div', { className: 'meta-import-bar' }, restart, toOptions))

  const fieldList = el('div', { className: 'meta-import-checks' })
  const coverNote = el('p', { className: 'meta-import-hint',
    textContent: 'Covers start unchecked. Check them only if this batch should change cover art. In Fill mode, a cover counts as empty only when the edition has none.' })
  const labelBox = el('input', { type: 'checkbox', value: LABELS })
  const labelTitle = el('strong')
  const labelPass = el('fieldset', { hidden: true }, el('legend', { textContent: 'Separate pass' }),
    el('label', { className: 'meta-import-choice' }, labelBox, el('span', {}, labelTitle,
      el('small', { textContent: 'Import labels after the series names and contributor credits match. Only the same person’s credit in the same role can receive a label.' }),
      el('small', { textContent: 'Choose labels or metadata fields for each review.' }))))
  const modeName = `${id}-mode`
  const modeFill = el('input', { type: 'radio', name: modeName, value: 'fill', checked: true })
  const modeReplace = el('input', { type: 'radio', name: modeName, value: 'replace' })
  const backToMatches = button('Back to editions', 'btn-ghost')
  const toReview = button('Preview changes', 'btn-primary')
  const optionsStep = el('section', { className: 'meta-import-step', 'aria-label': 'Choose fields' },
    el('fieldset', {}, el('legend', { textContent: 'Fields to copy' }), fieldList, coverNote),
    labelPass,
    el('fieldset', {}, el('legend', { textContent: 'How to copy' }),
      el('label', { className: 'meta-import-choice' }, modeFill, el('span', {},
        el('strong', { textContent: 'Fill empty fields' }),
        el('small', { textContent: 'Only fields that are empty in the catalog get the export value.' }))),
      el('label', { className: 'meta-import-choice' }, modeReplace, el('span', {},
        el('strong', { textContent: 'Replace with export values' }),
        el('small', { textContent: 'Every field the export fills in overwrites the catalog value. Lists such as authors and tags are replaced as a whole.' })))),
    el('p', { className: 'meta-import-hint', textContent: 'Blank, missing or invalid export values never clear a field in either mode.' }),
    el('div', { className: 'meta-import-bar' }, backToMatches, toReview))

  const reviewSummary = el('p', { className: 'meta-import-lead' })
  const viewName = `${id}-view`
  const views = el('div', { className: 'meta-import-views', role: 'radiogroup', 'aria-label': 'Show' })
  const editions = el('ul', { className: 'meta-import-editions', 'aria-label': 'Before and after by edition' })
  const ack = el('input', { type: 'checkbox', id: `${id}-ack` })
  const ackText = el('span')
  const ackLabel = el('label', { className: 'meta-import-ack', htmlFor: ack.id, hidden: true }, ack, ackText)
  const failure = el('p', { className: 'meta-import-failure', role: 'alert', hidden: true })
  const backToOptions = button('Back to fields', 'btn-ghost')
  const reviewAgain = button('Review again', 'btn-ghost', { hidden: true })
  const matchAgain = button('Back to start', 'btn-ghost', { hidden: true })
  const apply = button('Apply', 'btn-primary')
  const reviewStep = el('section', { className: 'meta-import-step', 'aria-label': 'Review changes' },
    el('ul', { className: 'meta-import-warnings', 'aria-label': 'Before you apply' }),
    reviewSummary, views, editions, ackLabel, failure,
    el('div', { className: 'meta-import-bar' }, backToOptions, matchAgain, reviewAgain, apply))

  const reportSummary = el('p', { className: 'meta-import-lead' })
  const reportNote = el('p', { className: 'meta-import-hint' })
  const resume = button('Resume', 'btn-primary', { hidden: true })
  const reportUndo = button('Review undo', 'btn-ghost', { hidden: true })
  const reportList = el('ul', { className: 'meta-import-report', 'aria-label': 'Result by edition' })
  const nextBatch = button('Back to editions', 'btn-ghost')
  const done = button('Done', 'btn-ghost')
  const reportStep = el('section', { className: 'meta-import-step', 'aria-label': 'Results' },
    reportSummary, reportNote, reportList,
    el('div', { className: 'meta-import-bar' }, done, nextBatch, reportUndo, resume))

  const undoSummary = el('p', { className: 'meta-import-lead' })
  const undoNote = el('p', { className: 'meta-import-hint' })
  const undoList = el('ul', { className: 'meta-import-editions', 'aria-label': 'Current and original values by edition' })
  const undoAck = el('input', { type: 'checkbox', id: `${id}-undo-ack` })
  const undoAckText = el('span')
  const undoAckLabel = el('label', { className: 'meta-import-ack', htmlFor: undoAck.id }, undoAck, undoAckText)
  const undoFailure = el('p', { className: 'meta-import-failure', role: 'alert', hidden: true })
  const undoBack = button('Cancel', 'btn-ghost')
  const undoRetry = button('Review again', 'btn-ghost', { hidden: true })
  const undoConfirm = button('Restore', 'btn-primary')
  const undoWarnings = el('ul', { className: 'meta-import-warnings', 'aria-label': 'Before you undo' })
  const undoStep = el('section', { className: 'meta-import-step', 'aria-label': 'Review undo' },
    undoWarnings, undoSummary, undoNote, undoList, undoAckLabel, undoFailure,
    el('div', { className: 'meta-import-bar' }, undoBack, undoRetry, undoConfirm))

  const steps = { setup: [setup, historySection], match: [matchStep], options: [optionsStep], review: [reviewStep], report: [reportStep], undo: [undoStep] }
  const titles = { setup: 'Import book details', match: 'Choose editions', options: 'Choose fields', review: 'Review changes', report: 'Results', undo: 'Review undo' }
  const body = el('fieldset', { className: 'meta-import-body' }, setup, historySection, matchStep, optionsStep, reviewStep, reportStep, undoStep)
  const dialog = el('dialog', { className: 'admin-dialog meta-import', 'aria-labelledby': heading.id },
    el('div', { className: 'admin-heading' }, heading, el('div', { className: 'meta-import-heading-actions' }, cancel, closeButton)),
    status, body)

  let scope = null
  let request = null
  let busy = false
  let account = null
  let onClose = null
  let changed = false
  let libraries = []
  let match = null
  let groups = {}
  let fieldLabels = new Map()
  let choices = new Map()
  let skips = new Set()
  let outcomes = new Map()
  let current = 'matched'
  let page = 0
  let needle = ''
  let matchScroll = 0
  let pageControls = []
  let reviewRequest = null
  let review = null
  let reportRun = null
  let writing = false
  let features = new Set()
  let folders = null
  let undoTarget = null
  let undoPreview = null
  let undoRestore = 0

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

  function show(step) {
    for (const [name, nodes] of Object.entries(steps)) for (const node of nodes) node.hidden = name !== step
    heading.textContent = titles[step]
  }

  async function run(action, aborted = 'Cancelled.') {
    if (busy) return
    const session = scope
    const owner = account
    const controller = new AbortController()
    const stop = () => controller.abort()
    session.signal.addEventListener('abort', stop, { once: true })
    request = controller
    const live = () => !session.signal.aborted && state.user?.id === owner
    const get = async (path, options = {}) => {
      const data = await apiJson(path, { ...options, signal: controller.signal })
      if (!live()) throw new DOMException('Superseded', 'AbortError')
      return data
    }
    setBusy(true)
    say('Working…')
    try {
      const message = await action(get)
      if (live()) say(message ?? '')
    } catch (error) {
      if (live()) say(controller.signal.aborted ? aborted : error.status ? describe(error) : error.message, 'error')
    } finally {
      session.signal.removeEventListener('abort', stop)
      request = null
      if (!session.signal.aborted) setBusy(false)
    }
  }

  async function write(action, aborted) {
    if (busy) return
    writing = true
    closeButton.disabled = true
    try {
      await run(action, aborted)
    } finally {
      writing = false
      closeButton.disabled = false
    }
  }

  async function loadLibraries(get) {
    const selected = libraries[library.selectedIndex]?.id
    libraries = await get('/libraries')
    library.replaceChildren(...libraries.map(({ name }, index) => new Option(name, String(index))))
    const keep = libraries.findIndex(({ id }) => id === selected)
    if (keep >= 0) library.selectedIndex = keep
    if (!libraries.length) throw new Error('No libraries are available.')
  }

  async function loadHistory(get) {
    const { items } = await get('/enve/metadata-import/history')
    history.replaceChildren(...items.map(historyRow))
    if (!items.length) history.append(el('li', { className: 'meta-import-empty', textContent: 'No previous runs.' }))
  }

  function historyRow(runItem) {
    const when = dateText(runItem.createdAt)
    const open = runItem.items.filter((item) => !RESOLVED.has(item.status))
    const meta = el('div', { className: 'meta-import-meta' },
      el('strong', { textContent: runItem.libraryName }),
      el('small', { textContent: [when, tallyText(runItem.items), runItem.pending && 'Interrupted'].filter(Boolean).join(' · ') }))
    if (runItem.undo) {
      const { restored, kept, unavailable } = runItem.undo
      meta.append(el('small', { textContent: [`Undo finished. ${plural(restored, 'field')} restored`,
        kept && `${kept} kept`, unavailable && `${unavailable} unavailable`].filter(Boolean).join(' · ') }))
    }
    if (open.length) {
      meta.append(el('details', {},
        el('summary', { textContent: `${plural(open.length, 'edition')} not fully applied` }),
        el('ul', { className: 'meta-import-report' }, ...open.map((item) => reportRow(item, runItem.pending)))))
    }
    const row = el('li', {}, meta)
    if (runItem.pending) {
      const go = button('Resume', 'btn-ghost btn-small', { 'aria-label': `Resume the run into ${runItem.libraryName} from ${when}` })
      go.onclick = () => resumeRun(runItem.run, 'history')
      row.append(go)
    } else if (canUndo(runItem)) {
      const go = button('Review undo', 'btn-ghost btn-small', { 'aria-label': `Review undo for the run into ${runItem.libraryName} from ${when}` })
      go.onclick = () => reviewUndo(runItem.run, 'history')
      row.append(go)
    }
    return row
  }

  function showSetup() {
    show('setup')
    heading.focus()
    run(async (get) => {
      await Promise.all([loadLibraries(get), loadFeatures(get).then(() => loadHistory(get))])
    })
  }

  async function loadFeatures(get) {
    const info = await get('/enve').catch(() => null)
    features = new Set(info?.features ?? [])
    syncCatalogOption()
    scannedNote.textContent = !undoable() ? `${SCANNED_NOTE}, and there is no import undo.`
      : artUndoable() ? `${SCANNED_NOTE}. You can undo a run from Previous runs.`
        : `${SCANNED_NOTE}. You can undo a run from Previous runs, except cover art.`
    const [shared, kept, once] = UNDO_WARNINGS
    undoWarnings.replaceChildren(...[shared, artUndoable() ? ART_UNDO_WARNING : kept, once].map((text) => el('li', { textContent: text })))
  }

  // Features arrive after the picker is built, so add or drop the option without clearing other choices.
  function syncCatalogOption() {
    const picker = source.option.querySelector('select')
    const listed = [...picker.options].find((option) => option.value === CALIBRE_CATALOG)
    if (calibreCatalog.allowed() === Boolean(listed)) return
    if (listed?.selected) {
      source.reset()
      syncHint()
    } else if (listed) listed.remove()
    else {
      const opf = [...picker.options].find((option) => option.value === opfSidecar.value)
      picker.add(new Option(calibreCatalog.label, CALIBRE_CATALOG), opf?.nextElementSibling ?? null)
      source.option.hidden = false
    }
  }

  const undoable = () => features.has(UNDO_FEATURE) && Boolean(state.user?.standalone)
  const artUndoable = () => undoable() && features.has(ART_UNDO_FEATURE)
  const canUndo = (result) => undoable() && result.canUndo === true && !result.pending

  function showMatches(result, session = null) {
    const samePages = Boolean(session) && session === folders
    folders = session
    match = result
    fieldLabels = new Map(result.fields.map(({ key, label }) => [key, label]))
    groups = Object.fromEntries(GROUPS.map(([key]) => [key, []]))
    for (const item of result.items) {
      item.search = [item.title, listText(item.authors), pairedEdition(item, '').label].join(' ').toLowerCase()
      groups[item.status]?.push(item)
    }
    choices = new Map()
    skips = new Set()
    if (!samePages) outcomes = new Map()
    folderSection.hidden = !folders
    if (folders) {
      const { checked, missing, skipped } = result.folderPage
      folderLabel.textContent = [`Folder page ${folders.number}`, `${plural(checked, 'edition')} checked`,
        `${missing} without ${SCANNED_FILES[folders.format]}`, `${skipped} skipped`].join(' · ')
    }
    current = GROUPS.find(([key]) => groups[key].length)?.[0] ?? 'matched'
    page = 0
    needle = filter.value = ''
    matchScroll = 0
    matchSummary.textContent = `${result.library.name} · ${GROUPS.map(([key, label]) => `${result.counts[key] ?? 0} ${label.toLowerCase()}`).join(' · ')}`
    tabs.replaceChildren(...GROUPS.filter(([key]) => groups[key].length).map(([key, label]) => {
      const tab = button(`${label} ${groups[key].length}`, 'btn-ghost btn-small', { 'aria-pressed': String(key === current), value: key })
      tab.onclick = () => {
        current = key
        page = 0
        for (const other of tabs.children) other.setAttribute('aria-pressed', String(other === tab))
        renderRows()
      }
      return tab
    }))
    fieldList.replaceChildren(...result.fields.filter(({ key }) => key !== LABELS).map(({ key, label, optIn }) =>
      el('label', {}, el('input', { type: 'checkbox', value: key, checked: !optIn && !COVER_KEYS.has(key) }), el('span', { textContent: label }))))
    const labelField = features.has(LABELS_FEATURE) && result.fields.find(({ key }) => key === LABELS)
    labelPass.hidden = !labelField
    labelTitle.textContent = labelField ? labelField.label : ''
    labelBox.checked = false
    coverNote.hidden = !result.fields.some(({ key }) => COVER_KEYS.has(key))
    modeFill.checked = true
    show('match')
    renderRows()
    syncBatch()
    heading.focus()
  }

  function returnToMatches(focus) {
    show('match')
    renderRows()
    syncBatch()
    dialog.scrollTop = matchScroll
    const target = focus ?? heading
    target.focus({ preventScroll: true })
  }

  function visibleRows() {
    return needle ? groups[current].filter((item) => item.search.includes(needle)) : groups[current]
  }

  function renderRows() {
    const list = visibleRows()
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE))
    page = Math.min(page, pages - 1)
    pageControls = []
    rows.replaceChildren(...list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(itemRow))
    const empty = needle ? 'No rows match this search.' : folders ? 'No metadata files to review on this folder page.' : 'No rows.'
    if (!list.length) rows.append(el('li', { className: 'meta-import-empty', textContent: empty }))
    groupNote.textContent = !folders ? GROUP_NOTES[current] : match.items.length ? (current === 'review' ? SCANNED_REVIEW : GROUP_NOTES[current]) : ''
    pageLabel.textContent = `Page ${page + 1} of ${pages} · ${plural(list.length, 'row')}`
    previous.disabled = page === 0
    next.disabled = page >= pages - 1
    pager.hidden = pages < 2
    selectPage.hidden = current !== 'matched'
    syncBatch()
  }

  function itemRow(item) {
    const paired = pairedEdition(item, item.title || `Row ${item.row}`)
    const title = paired.name
    const lines = [el('strong', { textContent: item.title || `Row ${item.row}` })]
    if (paired.note) lines.push(el('small', { textContent: paired.note }))
    const byline = listText(item.authors)
    if (byline) lines.push(el('small', { textContent: byline }))
    if (item.target) {
      lines.push(el('small', { className: 'meta-import-target',
        textContent: ['Catalog: ' + item.target.title, listText(item.target.authors), formatsText(item.target.formats), '#' + item.target.id].filter(Boolean).join(' · ') }))
    }
    if (item.reason) lines.push(el('small', { textContent: item.reason }))
    const detail = item.status === 'review'
      ? el('small', { className: 'meta-import-target', id: `${id}-edition-${item.row}` })
      : null
    if (detail) {
      if (item.truncated) lines.push(el('small', { textContent: TRUNCATED_NOTE }))
      lines.push(detail)
    }
    const chosenId = choices.get(item.row) ?? item.target?.id
    const last = chosenId != null && outcomes.get(chosenId)
    if (last) lines.push(el('small', { className: `meta-import-last is-${last}`, textContent: `Last batch: ${RESULT[last]?.[0] ?? last}` }))
    const row = el('li', {}, el('div', { className: 'meta-import-meta' }, ...lines))

    if (item.status === 'matched') {
      const box = el('input', { type: 'checkbox', checked: choices.has(item.row), 'aria-label': `Include ${title} in this batch` })
      box.onchange = () => {
        if (box.checked) choices.set(item.row, item.target.id)
        else choices.delete(item.row)
        syncBatch()
      }
      pageControls.push({ item, control: box })
      row.append(el('label', { className: 'meta-import-toggle' }, box, el('span', { textContent: 'Include', 'aria-hidden': 'true' })))
    } else if (item.status === 'review') {
      const select = el('select', { 'aria-label': `Edition for ${title}`, 'aria-describedby': detail.id },
        new Option('Decide later', ''),
        new Option('Skip this row', 'skip'),
        ...editionLabels(item).map((label, index) => new Option(label, String(index))))
      const summarize = () => {
        detail.textContent = select.value === 'skip' ? 'This row will be skipped.' : editionSummary(item, item.candidates[select.value])
      }
      const chosen = item.candidates.findIndex(({ id }) => id === choices.get(item.row))
      select.value = chosen >= 0 ? String(chosen) : skips.has(item.row) ? 'skip' : ''
      summarize()
      select.onchange = () => {
        const candidate = item.candidates[select.value]
        if (candidate && !choices.has(item.row) && choices.size >= BATCH) {
          select.value = skips.has(item.row) ? 'skip' : ''
          say(`This batch already has ${BATCH} editions. Review and apply it, then come back for the next batch.`, 'error')
          return
        }
        choices.delete(item.row)
        skips.delete(item.row)
        if (candidate) choices.set(item.row, candidate.id)
        else if (select.value === 'skip') skips.add(item.row)
        summarize()
        syncBatch()
      }
      row.append(select)
    }
    return row
  }

  function duplicates() {
    const seen = new Set()
    const repeated = new Set()
    for (const bookId of choices.values()) (seen.has(bookId) ? repeated : seen).add(bookId)
    return repeated
  }

  function syncBatch() {
    const full = choices.size >= BATCH
    for (const { item, control } of pageControls) control.disabled = !choices.has(item.row) && full
    const repeated = duplicates()
    const decided = groups.review?.filter((item) => choices.has(item.row) || skips.has(item.row)).length ?? 0
    batchCount.textContent = [`${choices.size} of ${BATCH} in this batch`,
      groups.review?.length && `${decided} of ${groups.review.length} suggestions decided`].filter(Boolean).join(' · ')
    selectPage.disabled = full || pageControls.every(({ item }) => choices.has(item.row))
    clearBatch.disabled = !choices.size
    toOptions.disabled = !choices.size || repeated.size > 0
    if (folders) {
      folderBack.disabled = Boolean(choices.size) || folders.trail.length < 2
      folderForward.disabled = Boolean(choices.size) || match.folderPage.next == null
      folderNote.textContent = choices.size
        ? 'Apply or clear this batch before moving to another folder page.'
        : match.folderPage.next == null ? 'This is the last folder page.' : ''
    }
    if (repeated.size) say(`Two rows point at the same edition (#${[...repeated].join(', #')}). Keep one of them in this batch.`, 'error')
    else if (status.dataset.tone === 'error' && status.textContent.startsWith('Two rows')) say('')
  }

  function turn(delta) {
    page += delta
    renderRows()
    rows.focus({ preventScroll: true })
    tabs.scrollIntoView({ block: 'nearest' })
  }

  function selectedFields() {
    if (!labelPass.hidden && labelBox.checked) return [LABELS]
    return [...fieldList.querySelectorAll('input:checked')].map((input) => input.value)
  }

  function requestReview() {
    run(async (get) => {
      try {
        review = await get('/enve/metadata-import/review', { method: 'POST', ...jsonBody(reviewRequest) })
      } catch (error) {
        if (![404, 409].includes(error.status)) throw error
        if (folders) {
          const session = folders
          showMatches(await folderPage(get, session, session.trail.at(-1)), session)
          return 'Editions changed since this folder page was checked. Enve checked it again, so choose the editions again.'
        }
        match = null
        show('setup')
        heading.focus()
        await Promise.all([loadLibraries(get), loadHistory(get)])
        return 'The catalog changed since this export was matched. Match the export again.'
      }
      show('review')
      renderReview()
      heading.focus()
    })
  }

  function sourceFor(bookId) {
    for (const [row, chosen] of choices) {
      if (chosen !== bookId) continue
      const item = match.items.find((candidate) => candidate.row === row)
      if (item) return `${folders ? 'From this edition’s folder metadata' : `From export row ${item.row + 1}`}: ${[item.title, listText(item.authors)].filter(Boolean).join(' · ')}`
    }
    return ''
  }

  const changedEditions = () => review.items.filter((item) => item.fields.some((f) => f.status === 'change'))

  function renderReview() {
    const labels = reviewRequest.fields.includes(LABELS)
    const covers = reviewRequest.fields.some((key) => COVER_KEYS.has(key))
    const art = artUndoable()
    const undo = undoable() && (art || !labels) && review.items.some(item => item.fields.some(f => f.status === 'change' && (art || !COVER_KEYS.has(f.key))))
    const warnings = labels
      ? ['Everyone who can see these editions will see the labels. Files and credited names stay unchanged.',
        undo ? LABEL_UNDO_WARNING : 'Label imports have no undo. Export existing labels before replacing them.']
      : undo ? [WARNINGS[0], UNDO_WARNING, covers && !art && 'Cover art changes have no undo.'].filter(Boolean) : WARNINGS
    reviewStep.querySelector('.meta-import-warnings').replaceChildren(...warnings.map(text => el('li', { textContent: text })))
    const changes = changedEditions()
    let overwrites = 0
    for (const item of review.items) for (const f of item.fields) if (f.status === 'change' && !isEmpty(f.before)) overwrites++
    const locked = review.items.filter((item) => item.fields.some((f) => f.status === 'locked')).length
    const unmatched = review.items.reduce((n, item) => n + item.fields.filter((f) => f.status === 'unmatched').length, 0)
    reviewSummary.textContent = [
      `${plural(changes.length, 'edition')} will change`,
      overwrites && `${plural(overwrites, 'filled field')} overwritten`,
      locked && `${plural(locked, 'edition')} with locked fields`,
      unmatched && `${plural(unmatched, 'label')} unmatched, import metadata first`,
      reviewRequest.mode === 'replace' ? 'Replace mode' : 'Fill mode',
    ].filter(Boolean).join(' · ')
    const initial = changes.length ? 'change' : 'all'
    views.replaceChildren(...[['change', `Changes (${changes.length})`], ['all', `All (${review.items.length})`]].map(([value, text]) =>
      el('label', { className: 'meta-import-view' }, el('input', { type: 'radio', name: viewName, value, checked: value === initial }), el('span', { textContent: text }))))
    ack.checked = false
    ackLabel.hidden = !review.replaces
    ackText.textContent = undo
      ? `I understand ${plural(overwrites, 'filled field')} will be overwritten in the shared catalog. Undo restores only fields nobody changed since${covers && !art ? ', and never cover art' : ''}.`
      : `I understand ${plural(overwrites, 'filled field')} will be overwritten in the shared catalog and this import cannot be undone.`
    failure.hidden = reviewAgain.hidden = matchAgain.hidden = true
    backToOptions.hidden = false
    renderEditions(initial)
    syncApply()
  }

  function syncApply() {
    const n = review ? changedEditions().length : 0
    apply.hidden = !n || !failure.hidden
    apply.textContent = `Apply to ${plural(n, 'edition')}`
    apply.disabled = review?.replaces && !ack.checked
  }

  function renderEditions(view) {
    const preserved = reviewRequest.mode === 'replace'
      ? 'Keeps its current value. The export has no usable value for this field.'
      : 'Keeps its current value. Fill only writes empty fields, and blank or invalid export values are ignored.'
    const kept = reviewRequest.mode === 'replace'
      ? 'Keeps its current label. The export has no usable label for it.'
      : 'Keeps its current label. Fill only sets labels that are empty.'
    const notes = { locked: 'Locked in the catalog. Keeps its current value.', preserved, unchanged: 'Already matches the export.',
      unavailable: 'This edition has no format that uses this field.', same: 'Already matches the export.', kept,
      unmatched: 'No series or contributor here has this name and role. Import metadata first, then run labels again.' }
    const note = (f) => (f.status === 'unavailable' && UNAVAILABLE[f.key]) || notes[f.status]
    const value = (f) => COVER_KEYS.has(f.key) ? renderCovers(f)
      : f.status === 'change' ? renderDiff(f.before, f.after)
        : renderValue(f.status === 'unmatched' ? f.after : f.before)
    const list = []
    for (const item of review.items) {
      const fields = view === 'all' ? item.fields : item.fields.filter((f) => f.status === 'change')
      if (!fields.length) continue
      const source = sourceFor(item.id)
      list.push(el('li', { className: 'meta-import-edition' },
        el('h4', { textContent: `${item.title} · #${item.id}` }),
        source && el('p', { className: 'meta-import-hint', textContent: source }),
        el('dl', {}, ...fields.flatMap((f) => [
          el('dt', {}, fieldLabels.get(f.key) ?? f.key,
            f.subject && el('span', { className: 'meta-import-subject', textContent: String(f.subject) }), badge(f)),
          el('dd', { className: `is-${f.status}` }, value(f), note(f) && el('small', { textContent: note(f) })),
        ]))))
    }
    editions.replaceChildren(...(list.length ? list : [el('li', { className: 'meta-import-empty', textContent: 'Nothing would change for these editions.' })]))
  }

  function badge(f) {
    const overwrite = f.status === 'change' && !isEmpty(f.before)
    return el('span', { className: `meta-import-badge is-${overwrite ? 'overwrite' : f.status}`, textContent: overwrite ? 'Overwrite' : FIELD_STATUS[f.status] ?? f.status })
  }

  function renderValue(value) {
    if (isEmpty(value)) return el('em', { className: 'meta-import-blank', textContent: 'empty' })
    if (!Array.isArray(value)) return el('span', { textContent: String(value) })
    return el('span', { className: 'meta-import-chips' }, ...value.map((v) => el('span', { className: 'meta-import-chip', textContent: String(v) })))
  }

  function chip(tag, value, label) {
    return el(tag, { className: 'meta-import-chip' }, el('span', { className: 'visually-hidden', textContent: `${label}: ` }), String(value))
  }

  function renderDiff(before, after) {
    if (Array.isArray(before) || Array.isArray(after)) {
      const was = Array.isArray(before) ? before : isEmpty(before) ? [] : [before]
      const now = Array.isArray(after) ? after : isEmpty(after) ? [] : [after]
      return el('span', { className: 'meta-import-chips' },
        ...was.filter((v) => !now.includes(v)).map((v) => chip('del', v, 'Removed')),
        ...now.filter((v) => was.includes(v)).map((v) => el('span', { className: 'meta-import-chip', textContent: String(v) })),
        ...now.filter((v) => !was.includes(v)).map((v) => chip('ins', v, 'Added')))
    }
    return el('span', { className: 'meta-import-scalar' },
      isEmpty(before) ? el('em', { className: 'meta-import-blank', textContent: 'empty' })
        : el('del', {}, el('span', { className: 'visually-hidden', textContent: 'Was ' }), String(before)),
      el('span', { className: 'meta-import-arrow', 'aria-hidden': 'true', textContent: '→' }),
      el('ins', {}, el('span', { className: 'visually-hidden', textContent: 'Becomes ' }), valueText(after)))
  }

  function renderCovers(f) {
    const label = fieldLabels.get(f.key) ?? f.key
    const cover = (value, caption, empty) => el('figure', {},
      isCoverUrl(value)
        ? el('img', { src: value, alt: `${label}, ${caption.toLowerCase()}`, decoding: 'async' })
        : el('span', { className: 'meta-import-cover-empty', textContent: isEmpty(value) ? empty : 'Preview unavailable' }),
      el('figcaption', { textContent: caption }))
    return el('span', { className: `meta-import-covers${f.key === 'audiobookCover' ? ' is-square' : ''}` },
      cover(f.before, 'Current', 'No cover'),
      cover(f.after, 'Incoming', 'None in export'))
  }

  function applyFailed(message) {
    failure.textContent = message
    failure.hidden = false
    reviewAgain.hidden = false
    matchAgain.hidden = false
    backToOptions.hidden = true
    syncApply()
    reviewAgain.focus()
  }

  function reportRow(item, pending) {
    const [label, detail] = RESULT[item.status] ?? [item.status, '']
    const note = item.status === 'unverified'
      ? (pending ? 'The write was interrupted. Resume to check what was saved.' : 'Could not be confirmed. Check this edition in the catalog before reviewing it again.')
      : detail
    return el('li', { className: `meta-import-result is-${item.status}` },
      el('span', { className: 'meta-import-badge', textContent: label }),
      el('span', {}, el('strong', { textContent: `${item.title} · #${item.id}` }), note && el('small', { textContent: note })))
  }

  function showReport(result, origin) {
    reportRun = result.run
    const open = result.items.filter((item) => !RESOLVED.has(item.status))
    reportSummary.textContent = `${result.libraryName} · ${dateText(result.createdAt)} · ${tallyText(result.items)}`
    reportNote.textContent = result.pending
      ? `${RESUME_NOTE}`
      : open.length
        ? `${plural(open.length, 'edition')} still need attention. Review them again and apply a new batch.`
        : 'All editions in this batch are saved in the catalog. File updates depend on server settings.'
    const sorted = [...result.items].sort((a, b) => RESULT_ORDER.indexOf(a.status) - RESULT_ORDER.indexOf(b.status))
    reportList.replaceChildren(...sorted.map((item) => reportRow(item, result.pending)))
    resume.hidden = !result.pending
    reportUndo.hidden = !canUndo(result)
    nextBatch.hidden = !match
    nextBatch.textContent = match ? 'Next batch' : 'Back to editions'
    done.textContent = origin === 'history' && !match ? 'Back to start' : 'Done'
    done.dataset.origin = origin
    for (const item of result.items) outcomes.set(item.id, item.status)
    show('report')
    heading.focus()
  }

  function resumeRun(runId, origin) {
    write(async (get) => {
      const result = await get(`/enve/metadata-import/${encodeURIComponent(runId)}/resume`, { method: 'POST', ...jsonBody({}) })
      changed = true
      showReport(result, origin)
      return result.pending ? 'Some writes are still unconfirmed. You can resume again.' : 'Resume finished.'
    }, 'Stopped waiting. The server may still finish resuming. Check Previous runs.')
  }

  const undoPath = (suffix) => `/enve/metadata-import/${encodeURIComponent(undoTarget.run)}/${suffix}`

  function reviewUndo(runId, origin) {
    if (busy) return
    undoTarget = { run: runId, origin, unknown: false }
    run(async (get) => {
      await loadUndo(get)
      show('undo')
      heading.focus()
    })
  }

  async function loadUndo(get) {
    try {
      undoPreview = await get(undoPath('undo-preview'), { method: 'POST', ...jsonBody({}) })
    } catch (error) {
      if (error.status === 404) {
        await leaveUndo(get)
        throw new Error('This run can no longer be undone. It may already be undone or be older than your 30 most recent runs.')
      }
      if (error.status === 409) throw new Error('Nothing in this run can be restored now.')
      throw error
    }
    renderUndo()
  }

  async function leaveUndo(get) {
    const { origin } = undoTarget
    undoPreview = null
    undoList.replaceChildren()
    if (origin === 'history') {
      show('setup')
      await loadHistory(get)
    } else {
      reportUndo.hidden = true
      show('report')
    }
    heading.focus()
  }

  function renderUndo() {
    const { items, unavailable, libraryName } = undoPreview
    let kept = 0
    undoRestore = 0
    for (const item of items) for (const f of item.fields) f.status === 'restore' ? undoRestore++ : kept++
    undoSummary.textContent = [libraryName, `${plural(undoRestore, 'field')} to restore`, kept && `${kept} kept`].filter(Boolean).join(' · ')
    undoNote.textContent = [
      !undoRestore && 'No fields are eligible for restoration.',
      unavailable && `${plural(unavailable, 'edition')} from this run ${unavailable === 1 ? 'is' : 'are'} no longer available and will be left alone.`,
    ].filter(Boolean).join(' ')
    undoNote.hidden = !undoNote.textContent
    undoList.replaceChildren(...items.map((item) => el('li', { className: 'meta-import-edition' },
      el('h4', { textContent: `${item.title} · #${item.id}` }),
      el('dl', {}, ...item.fields.flatMap((f) => [
        el('dt', {}, f.label ?? f.key, badge(f)),
        el('dd', { className: `is-${f.status}` },
          f.status === 'restore' ? renderDiff(f.before, f.after) : renderValue(f.before),
          UNDO_NOTES[f.status] && el('small', { textContent: UNDO_NOTES[f.status] }),
          f.status === 'changed' && el('small', { textContent: `Before the import: ${valueText(f.after)}` })),
      ])))))
    if (!items.length) undoList.append(el('li', { className: 'meta-import-empty', textContent: 'No editions in this run can be shown.' }))
    undoAck.checked = false
    undoAckText.textContent = `I understand ${plural(undoRestore, 'field')} will be restored in the shared catalog. This run can be undone only once${kept ? `, so ${plural(kept, 'kept field')} cannot be restored later` : ''}.`
    undoAckLabel.hidden = !undoRestore
    undoFailure.hidden = undoRetry.hidden = true
    undoBack.textContent = 'Cancel'
    syncUndo()
  }

  function syncUndo() {
    undoConfirm.hidden = !undoRestore || !undoFailure.hidden
    undoConfirm.textContent = `Restore ${plural(undoRestore, 'field')}`
    undoConfirm.disabled = !undoAck.checked
  }

  function undoFailed(message, retry) {
    undoFailure.textContent = message
    undoFailure.hidden = false
    undoRetry.hidden = !retry
    undoAckLabel.hidden = true
    undoBack.textContent = 'Back'
    syncUndo()
    ;(retry ? undoRetry : undoBack).focus()
  }

  function confirmUndo() {
    if (!undoPreview || undoConfirm.disabled) return
    const target = undoTarget
    const { revision, items } = undoPreview
    write(async (get) => {
      let result
      try {
        result = await get(undoPath('undo'), { method: 'POST', ...jsonBody({ revision }) })
      } catch (error) {
        if (error.status === 409) {
          undoFailed('These editions changed after your preview, so nothing was restored. Review again to see current values.', true)
          return ''
        }
        if (error.status === 404) {
          await leaveUndo(get)
          throw new Error('This run can no longer be undone. It may already be undone.')
        }
        if (error.status !== 403) {
          target.unknown = true
          undoFailed('The outcome of this undo is unknown. Check Previous runs before trying again.', false)
        }
        throw error
      }
      changed = true
      for (const item of items) outcomes.delete(item.id)
      if (target.origin !== 'history') reportNote.textContent = 'This run was undone. Fields that changed since the import kept their current values.'
      await leaveUndo(get)
      return [`Undo finished. ${plural(result.restored, 'field')} restored`, result.kept && `${result.kept} kept`,
        result.unavailable && `${plural(result.unavailable, 'edition')} unavailable`].filter(Boolean).join(' · ') + '.'
    }, 'Stopped waiting. The server may still finish this undo. Check Previous runs before trying again.')
  }

  const syncHint = () => {
    const mode = source.mode()
    hint.hidden = !state.user?.standalone || Boolean(sidecarFor(mode)) || mode === SCANNED || mode === CALIBRE_CATALOG
    submit.textContent = mode === SCANNED ? 'Check folders' : 'Match export'
  }
  source.option.addEventListener('change', syncHint)
  setup.addEventListener('change', () => say(''))

  function matchSidecars(sidecar, destination) {
    const invalid = sidecar.check()
    if (invalid) {
      say(invalid, 'error')
      return
    }
    run(async (get) => {
      const count = sidecar.count()
      say(`Reading ${plural(count, 'metadata file')}…`)
      const payload = jsonBody({ libraryId: destination.id, document: await sidecar.document(request.signal) })
      if (new Blob([payload.body]).size > MAX_BYTES) throw new Error('These metadata files are too large to send together. Choose fewer files.')
      try {
        showMatches(await get('/enve/metadata-import/match', { method: 'POST', ...payload }))
      } catch (error) {
        if (!sidecar.failure(error.status)) throw error
        const body = await error.response?.json().catch(() => null)
        throw new Error(sidecar.failure(error.status, body?.message))
      }
      return `Read ${plural(count, `${sidecar.kind} file`)}. ${plural(match.items.length, 'row')} matched against ${match.library.name}. Choose up to ${BATCH} editions per batch.`
    })
  }

  function matchCatalog(destination) {
    const picked = catalogFile.files[0]
    const invalid = !picked ? 'Choose a Calibre catalog JSON file.'
      : !/\.json$/i.test(picked.name) ? 'Choose the .json file written by tools/calibre-catalog.mjs, not the Calibre database.'
        : picked.size > MAX_BYTES && 'Choose a catalog of 16 MiB or less.'
    if (invalid) {
      say(invalid, 'error')
      return
    }
    run(async (get) => {
      say('Reading the Calibre catalog…')
      let exported
      try {
        exported = JSON.parse(await picked.text())
      } catch {
        throw new Error(CALIBRE_CATALOG_INVALID)
      }
      if (exported?.schema !== 'enve-catalog-v1' || exported.source !== 'calibre' || !Array.isArray(exported.books))
        throw new Error(CALIBRE_CATALOG_INVALID)
      if (!exported.books.length || exported.books.length > 5000) throw new Error(CALIBRE_CATALOG_INVALID)
      const books = exported.books.map(catalogBook)
      const catalog = { schema: exported.schema, source: exported.source, books }
      showMatches(await get('/enve/metadata-import/match', { method: 'POST', ...jsonBody({ libraryId: destination.id, document: catalog }) }))
      return `Read the Calibre catalog. ${plural(match.items.length, 'row')} matched against ${match.library.name}. Choose up to ${BATCH} editions per batch.`
    })
  }

  async function folderPage(get, session, after) {
    const scan = { schema: SCANNED_SCHEMA, format: session.format, after }
    let result
    try {
      result = await get('/enve/metadata-import/match', { method: 'POST', ...jsonBody({ libraryId: session.libraryId, document: scan }) })
    } catch (error) {
      if (error.status !== 400) throw error
      throw new Error('Enve could not check these folders. Start over and choose the library and file type again.')
    }
    const page = result.folderPage
    if (page?.format !== session.format || page.after !== after) throw new Error('This folder page is out of date. Start over from the first page.')
    return result
  }

  function folderMessage(result) {
    if (result.items.length) return `${plural(result.items.length, 'edition')} to review in ${result.library.name}.`
    return result.folderPage.next == null ? 'No metadata files to review on this folder page.' : 'No metadata files to review on this folder page. Check the next page.'
  }

  function matchFolders(destination) {
    const session = { libraryId: destination.id, format: scannedFormat.value, trail: [0], number: 1 }
    run(async (get) => {
      say(`Checking ${SCANNED_FILES[session.format]} files…`)
      const result = await folderPage(get, session, 0)
      showMatches(result, session)
      return folderMessage(result)
    })
  }

  function turnFolders(forward) {
    const session = folders
    if (!session || choices.size) return
    const after = forward ? match.folderPage.next : session.trail.at(-2)
    if (after == null) return
    run(async (get) => {
      const result = await folderPage(get, session, after)
      if (forward) session.trail.push(after)
      else session.trail.pop()
      if (session.trail.length > SCANNED_TRAIL) session.trail.shift()
      session.number += forward ? 1 : -1
      showMatches(result, session)
      return folderMessage(result)
    })
  }

  setup.onsubmit = (event) => {
    event.preventDefault()
    const picked = file.files[0]
    const destination = libraries[library.selectedIndex]
    if (destination && source.mode() === SCANNED) {
      matchFolders(destination)
      return
    }
    if (destination && source.mode() === CALIBRE_CATALOG) {
      matchCatalog(destination)
      return
    }
    const sidecar = sidecarFor(source.mode())
    if (destination && sidecar) {
      matchSidecars(sidecar, destination)
      return
    }
    const external = source.active()
    if (!destination || (!external && !picked)) return
    const invalid = external ? source.check() : picked.size > MAX_BYTES && 'Choose an export of 16 MiB or less.'
    if (invalid) {
      say(invalid, 'error')
      return
    }
    run(async (get) => {
      let exported
      let converted = ''
      if (external) {
        say(source.progress())
        const conversion = await source.convert(get)
        exported = conversion.document
        converted = source.summary(conversion.source) + ' '
      } else {
        try {
          exported = JSON.parse(await picked.text())
        } catch {
          throw new Error('This file is not valid JSON.')
        }
      }
      showMatches(await get('/enve/metadata-import/match', { method: 'POST', ...jsonBody({ libraryId: destination.id, document: exported }) }))
      return `${converted}${plural(match.items.length, 'row')} matched against ${match.library.name}. Choose up to ${BATCH} editions per batch.`
    })
  }

  toOptions.onclick = () => {
    if (!choices.size || duplicates().size) return
    matchScroll = dialog.scrollTop
    show('options')
    say('')
    heading.focus()
  }

  toReview.onclick = () => {
    const fields = selectedFields()
    if (!fields.length) {
      say('Choose at least one field to copy.', 'error')
      fieldList.querySelector('input')?.focus()
      return
    }
    reviewRequest = {
      plan: match.plan,
      choices: [...choices].map(([row, bookId]) => ({ row, bookId })),
      fields,
      mode: modeReplace.checked ? 'replace' : 'fill',
    }
    requestReview()
  }

  apply.onclick = () => {
    if (!review || apply.disabled) return
    const payload = { review: review.review, allowReplace: Boolean(review.replaces && ack.checked) }
    write(async (get) => {
      let result
      try {
        result = await get('/enve/metadata-import/apply', { method: 'POST', ...jsonBody(payload) })
      } catch (error) {
        if (error.status === 409) {
          applyFailed('These editions or this match changed after your review, so nothing was applied. Review again to see current values. If that fails, match the export again.')
          return ''
        }
        applyFailed('The outcome of this apply is unknown. Check Previous runs from the start screen before applying again, and resume the run if it was interrupted.')
        throw error
      }
      changed = true
      for (const row of reviewRequest.choices.map(({ row }) => row)) choices.delete(row)
      review = null
      showReport(result, 'apply')
    }, 'Stopped waiting. The server may still apply this batch. Check Previous runs before applying again.')
  }

  labelBox.onchange = () => {
    const others = labelBox.checked ? [...fieldList.querySelectorAll('input:checked')] : []
    for (const box of others) box.checked = false
    say(others.length ? 'Series and contributor labels run as a separate pass, so the other fields were cleared.' : '')
  }
  fieldList.addEventListener('change', (event) => {
    if (!event.target.checked || !labelBox.checked) return
    labelBox.checked = false
    say('Series and contributor labels were cleared. Run them as a separate pass.')
  })
  views.addEventListener('change', (event) => renderEditions(event.target.value))
  ack.addEventListener('change', syncApply)
  restart.onclick = showSetup
  backToMatches.onclick = () => returnToMatches(toOptions)
  backToOptions.onclick = () => {
    review = null
    show('options')
    heading.focus()
  }
  reviewAgain.onclick = requestReview
  matchAgain.onclick = () => {
    review = null
    showSetup()
  }
  resume.onclick = () => resumeRun(reportRun, done.dataset.origin)
  reportUndo.onclick = () => reviewUndo(reportRun, 'report')
  undoAck.addEventListener('change', syncUndo)
  undoConfirm.onclick = confirmUndo
  undoRetry.onclick = () => run(async (get) => {
    await loadUndo(get)
    heading.focus()
  })
  undoBack.onclick = () => {
    const { origin, unknown } = undoTarget
    undoPreview = null
    undoList.replaceChildren()
    say('')
    if (origin === 'history') {
      if (unknown) return showSetup()
      show('setup')
      heading.focus()
      return
    }
    if (unknown) reportUndo.hidden = true
    show('report')
    ;(reportUndo.hidden ? heading : reportUndo).focus()
  }
  nextBatch.onclick = () => returnToMatches()
  done.onclick = () => {
    if (done.dataset.origin === 'history' && !match) showSetup()
    else finish()
  }
  selectPage.onclick = () => {
    for (const { item } of pageControls) {
      if (choices.size >= BATCH) break
      choices.set(item.row, item.target.id)
    }
    for (const { item, control } of pageControls) control.checked = choices.has(item.row)
    syncBatch()
  }
  clearBatch.onclick = () => {
    choices.clear()
    renderRows()
    rows.focus({ preventScroll: true })
  }
  previous.onclick = () => turn(-1)
  next.onclick = () => turn(1)
  folderBack.onclick = () => turnFolders(false)
  folderForward.onclick = () => turnFolders(true)
  filter.oninput = () => {
    needle = filter.value.trim().toLowerCase()
    page = 0
    renderRows()
  }
  cancel.onclick = () => request?.abort()
  closeButton.onclick = () => finish()
  dialog.addEventListener('cancel', (event) => {
    if (writing) event.preventDefault()
  })
  dialog.addEventListener('close', () => {
    scope?.abort()
    setBusy(false)
    source.reset()
    const notify = onClose
    onClose = null
    match = review = reviewRequest = folders = undoTarget = undoPreview = null
    groups = {}
    choices.clear()
    outcomes.clear()
    rows.replaceChildren()
    editions.replaceChildren()
    undoList.replaceChildren()
    reportList.replaceChildren()
    notify?.(changed)
  })

  function finish() {
    if (dialog.open) dialog.close()
  }

  return {
    open(options = {}) {
      if (dialog.open) return
      if (!dialog.isConnected) document.body.append(dialog)
      scope?.abort()
      scope = new AbortController()
      account = state.user?.id
      onClose = options.onClose ?? null
      changed = false
      setBusy(false)
      setup.reset()
      source.reset()
      syncHint()
      history.replaceChildren()
      say('')
      dialog.showModal()
      showSetup()
    },
    close() {
      onClose = null
      finish()
    },
  }
}
