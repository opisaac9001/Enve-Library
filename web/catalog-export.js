const COLUMN_LABELS = {
  title: 'Title',
  authors: 'Authors',
  formats: 'Format',
  series: 'Series',
  seriesIndex: 'Volume',
  publishedYear: 'Year',
  pageCount: 'Pages',
  tags: 'Tags',
  genres: 'Genres',
  narrators: 'Narrators',
  publisher: 'Publisher',
  language: 'Language',
  library: 'Library',
  addedAt: 'Added',
}
const SOURCE_NAMES = { library: 'library', collection: 'collection', smart: 'smart shelf' }
const COVER_LIMIT = 50
const LABELS_FEATURE = 'catalog-labels-v1'

let sequence = 0

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children)
  return node
}

const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`
const columnLabel = (key) => COLUMN_LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())

function size(bytes) {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte']
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return new Intl.NumberFormat(undefined, { style: 'unit', unit: units[unit], unitDisplay: 'short', maximumFractionDigits: unit ? 1 : 0 }).format(value)
}

function describeFailure(status, downloading, selected, source, covers) {
  const place = SOURCE_NAMES[source.kind]
  switch (status) {
    case 409:
      return downloading
        ? 'The catalog changed after your preview, so nothing was downloaded. Preview again to see the current count.'
        : 'The catalog changed while previewing. Preview again.'
    case 413:
      if (covers) return `Cover art exports are limited to ${COVER_LIMIT} books. Select fewer books, narrow the filters, or turn off Cover art.`
      return selected
        ? 'The export is too large. Select fewer books, or export a narrower filter.'
        : 'Too many books for one export. Narrow the filters, or select books and export those.'
    case 403:
      if (selected) return 'You no longer have access to some selected books.'
      return place ? `You no longer have access to this ${place}.` : 'You no longer have access to some of these books.'
    case 404:
      if (selected) return 'Some selected books are no longer available. Refresh the view and select again.'
      return place ? `This ${place} is no longer available.` : 'These books are no longer available.'
    case 408:
      return 'The export took too long. Narrow the filters and preview again.'
    case 429:
      return 'Another export is running. Try again when it finishes.'
    case 400:
    case 422:
      return 'These options cannot be exported. Adjust them and preview again.'
    default:
      return downloading
        ? 'The download did not finish. Check your connection and try again.'
        : 'Could not preview the export. Check your connection and try again.'
  }
}

export function catalogExportDialog({ api, apiJson, jsonBody }) {
  const id = `catalog-export-${++sequence}`
  let opts = null
  let preview = null
  let busy = ''
  let controller = null
  let run = 0
  let features = null

  const heading = el('h2', { id: `${id}-title`, tabIndex: -1 }, 'Export catalog')
  const subtitle = el('p', { id: `${id}-subtitle`, className: 'catalog-export-subtitle' })
  const closeButton = el('button', { type: 'button', className: 'btn-icon catalog-export-close', 'aria-label': 'Close' }, '×')

  function option(type, name, value, title, hint, ...extra) {
    const input = el('input', { type, name, value, id: `${id}-${name}-${value}` })
    const hintNode = el('span', { className: 'catalog-export-hint', id: `${input.id}-hint` }, hint)
    const titleNode = el('strong', { id: `${input.id}-label` }, title)
    input.setAttribute('aria-labelledby', titleNode.id)
    input.setAttribute('aria-describedby', hintNode.id)
    const label = el('label', { className: `catalog-export-${type === 'radio' ? 'choice' : 'toggle'}`, htmlFor: input.id },
      input, el('span', { className: 'catalog-export-choice-text' }, titleNode, hintNode, ...extra))
    return { input, label, hint: hintNode, title: titleNode }
  }

  const scopeAll = option('radio', 'scope', 'all', '', '')
  const scopeSelected = option('radio', 'scope', 'selected', '', '')

  const formatCsv = option('radio', 'format', 'csv', 'Spreadsheet (CSV)', 'One row per book. Opens in Numbers, Excel or Google Sheets.')
  const formatJson = option('radio', 'format', 'json', 'Structured (JSON)', 'Keeps lists and nested values intact. Best for scripts and other apps.')

  const columnChips = el('ol', { className: 'catalog-export-chips', 'aria-label': 'Columns in order' })
  const fieldsFull = option('radio', 'fields', 'full', 'Full catalog schema', 'Standard fields for a portable copy of the catalog.')
  const fieldsVisible = option('radio', 'fields', 'visible', '', '', columnChips)

  const reading = option('checkbox', 'reading', 'on', 'My reading data', 'Your status, ratings, dates, saved positions and reading or listening sessions.')
  const marks = option('checkbox', 'marks', 'on', 'Highlights and bookmarks', '')
  const verify = option('checkbox', 'verifyPositions', 'on', 'Verify files for exact locations', '')
  const context = option('checkbox', 'context', 'on', 'Collection context', 'Include accessible collection memberships and the current smart shelf.')
  const covers = option('checkbox', 'covers', 'on', 'Cover art', '')
  const labels = option('checkbox', 'labels', 'on', 'Series and contributor labels', '')

  const fieldsets = [
    el('fieldset', {}, el('legend', {}, 'Books'), el('div', { className: 'catalog-export-choices' }, scopeAll.label, scopeSelected.label)),
    el('fieldset', {}, el('legend', {}, 'Format'), el('div', { className: 'catalog-export-choices' }, formatCsv.label, formatJson.label)),
    el('fieldset', {}, el('legend', {}, 'Fields'), el('div', { className: 'catalog-export-choices' }, fieldsFull.label, fieldsVisible.label)),
    el('fieldset', {}, el('legend', {}, 'Include'), el('div', { className: 'catalog-export-toggles' }, reading.label, marks.label, verify.label, context.label, covers.label, labels.label)),
  ]

  const result = el('p', { className: 'catalog-export-result', role: 'status' })
  const panel = el('section', { className: 'catalog-export-panel', 'aria-label': 'Export preview' }, result)

  const message = el('p', { className: 'catalog-export-message', role: 'alert' })
  const cancel = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Cancel')
  const previewButton = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Preview')
  const download = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Download')
  const footer = el('footer', { className: 'catalog-export-footer' },
    message, el('div', { className: 'catalog-export-actions' }, cancel, previewButton, download))

  const form = el('form', { className: 'catalog-export-form', noValidate: true },
    el('header', { className: 'catalog-export-header' }, el('div', {}, heading, subtitle), closeButton),
    el('div', { className: 'catalog-export-body' }, ...fieldsets, panel),
    footer)
  const dialog = el('dialog', { className: 'catalog-export', 'aria-labelledby': heading.id, 'aria-describedby': subtitle.id }, form)

  const picked = (name) => form.elements[name].value
  const isJson = () => picked('format') === 'json'
  const includesMarks = () => isJson() && marks.input.checked
  const canVerify = () => opts?.canVerifyMedia && isJson() && (reading.input.checked || marks.input.checked)
  const includesCovers = () => opts?.canTransferCovers && isJson() && covers.input.checked
  const includesLabels = () => features?.has(LABELS_FEATURE) && isJson() && labels.input.checked
  const exportCount =() => picked('scope') === 'selected' ? opts.selected.length : opts.total

  function requestBody() {
    const body = {
      source: opts.source,
      filters: opts.filters,
      format: picked('format'),
      includeReading: reading.input.checked,
      includeContext: context.input.checked,
    }
    if (picked('scope') === 'selected') body.ids = opts.selected.map((book) => book.id)
    if (picked('fields') === 'visible') body.columns = opts.columns
    if (includesMarks()) body.includeMarks = true
    if (canVerify() && verify.input.checked) body.verifyPositions = true
    if (includesCovers()) body.includeCovers = true
    if (includesLabels()) body.includeLabels = true
    return body
  }

  function setResult(kind, ...content) {
    result.className = `catalog-export-result${kind ? ` is-${kind}` : ''}`
    result.replaceChildren(...content)
  }

  function sync() {
    download.disabled = !preview || busy !== ''
    previewButton.disabled = busy !== ''
    previewButton.textContent = preview ? 'Preview again' : 'Preview'
    cancel.textContent = busy ? 'Stop' : 'Cancel'
    for (const fieldset of fieldsets) fieldset.disabled = busy !== ''
    scopeSelected.input.disabled = !opts?.selected.length
    fieldsVisible.input.disabled = !opts?.columns.length
    const json = isJson()
    marks.input.disabled = !json
    marks.label.classList.toggle('is-unavailable', !json)
    marks.hint.textContent = json
      ? 'Highlights with their notes, and bookmarks. Bookmarks carry only to verified matching file bytes.'
      : 'Choose JSON to include highlights and bookmarks.'
    const verifiable = canVerify()
    verify.input.disabled = !verifiable
    verify.label.classList.toggle('is-unavailable', !verifiable)
    verify.hint.textContent = verifiable
      ? 'Checks the files behind your saved positions and marks so an import can restore exact spots against matching bytes. Without it, bookmarks are skipped. Large audiobooks may take longer.'
      : opts?.canVerifyMedia ? 'Choose JSON and include My reading data or Highlights and bookmarks.' : 'File verification requires download permission.'
    covers.label.hidden = !opts?.canTransferCovers
    covers.input.disabled = !json
    covers.label.classList.toggle('is-unavailable', !json)
    const count = opts ? exportCount() : null
    covers.hint.textContent = !json ? 'Choose JSON to include cover art.'
      : covers.input.checked && count > COVER_LIMIT ? `Limited to ${COVER_LIMIT} books, and this export has ${count.toLocaleString()}. Select fewer books or narrow the filters.`
        : `Book and audiobook covers as JPEG, for up to ${COVER_LIMIT} books.`
    labels.label.hidden = !features?.has(LABELS_FEATURE)
    labels.input.disabled = !json
    labels.label.classList.toggle('is-unavailable', !json)
    labels.hint.textContent = json
      ? 'Keep people and series with the same name separate when moving to another Enve Library.'
      : 'Choose JSON to include series and contributor labels.'
    dialog.setAttribute('aria-busy', String(busy !== ''))
  }

  function begin(kind) {
    controller?.abort()
    controller = new AbortController()
    busy = kind
    message.textContent = ''
    sync()
    return { token: ++run, signal: controller.signal }
  }

  function finish() {
    controller = null
    busy = ''
    sync()
  }

  function abort() {
    controller?.abort()
    run++
    finish()
  }

  const current = (token) => token === run && dialog.open

  function invalidate() {
    message.textContent = ''
    if (preview || result.textContent) {
      preview = null
      setResult('stale', 'Options changed. Preview again before downloading.')
    }
    sync()
  }

  function showPreview(data, body) {
    const notes = []
    if (picked('scope') === 'all' && opts.total != null && data.rows !== opts.total) {
      notes.push(`The view showed ${opts.total.toLocaleString()}; the catalog has changed since.`)
    }
    if (data.positionSummary?.fingerprinted) notes.push(`${plural(data.positionSummary.fingerprinted, 'position')} ready for file matching.`)
    if (data.positionSummary?.unavailable) notes.push(`${plural(data.positionSummary.unavailable, 'position')} could not be fingerprinted.`)
    if (body.includeCovers && typeof data.coverCount === 'number') {
      notes.push(data.coverCount ? `${plural(data.coverCount, 'cover')} included.` : 'None of these books have cover art to include.')
    }
    if (!data.rows) return setResult('empty', el('strong', {}, 'Nothing to export.'), ' No books match these options.')
    setResult('ready',
      el('strong', {}, `${plural(data.rows, 'book')} · ${size(data.bytes)}`),
      ...notes.map((note) => el('small', {}, note)))
  }

  async function loadPreview() {
    const { token, signal } = begin('preview')
    preview = null
    setResult('pending', 'Checking what will be exported…')
    const body = requestBody()
    try {
      const data = await apiJson('/enve/catalog-export/preview', { method: 'POST', ...jsonBody(body), signal })
      if (!current(token)) return
      preview = data.rows ? { ...data, body } : null
      finish()
      showPreview(data, body)
      if (preview) {
        panel.scrollIntoView({ block: 'nearest' })
        download.focus({ preventScroll: true })
      }
    } catch (error) {
      if (!current(token)) return
      finish()
      setResult('')
      message.textContent = describeFailure(error.status, false, !!body.ids, body.source, body.includeCovers)
    }
  }

  async function startDownload() {
    const { body, revision, bytes, rows } = preview
    const { token, signal } = begin('download')
    setResult('pending', 'Preparing download…')
    try {
      const response = await api('/enve/catalog-export/download', { method: 'POST', ...jsonBody({ ...body, revision }), signal })
      if (!response.ok) {
        response.body?.cancel().catch(() => {})
        throw Object.assign(new Error('export failed'), { status: response.status })
      }
      const file = await response.blob()
      if (!current(token)) return
      if (file.size !== bytes) throw new Error('incomplete export')
      const filename = 'enve-catalog.' + body.format
      const link = el('a', { href: URL.createObjectURL(file), download: filename })
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      finish()
      setResult('done', el('strong', {}, `Saved ${filename}`), ` · ${plural(rows, 'book')} · ${size(file.size)}`)
    } catch (error) {
      if (!current(token)) return
      if (error.status) preview = null
      finish()
      setResult('')
      message.textContent = describeFailure(error.status, true, !!body.ids, body.source, body.includeCovers)
      ;(error.status ? previewButton : download).focus()
    }
  }

  function stop() {
    const downloading = busy === 'download'
    abort()
    setResult('', downloading ? 'Download stopped. Your preview is still current.' : 'Preview stopped.')
  }

  function fillScope() {
    const { total, title, selected } = opts
    scopeAll.title.textContent = total != null ? `All ${plural(total, 'matching book')}` : 'All matching books'
    scopeAll.hint.textContent = `Across all pages in ${title || 'this view'}, using the current filters and sort.`
    scopeSelected.title.textContent = selected.length ? plural(selected.length, 'selected book') : 'Selected books'
    scopeSelected.hint.textContent = 'Only the checked books.'
    scopeSelected.label.hidden = !selected.length
    ;(selected.length ? scopeSelected : scopeAll).input.checked = true
  }

  function fillColumns() {
    const { columns } = opts
    fieldsVisible.title.textContent = 'Visible columns'
    fieldsVisible.hint.textContent = columns.length ? 'Matches the table as shown, in the same order.' : 'Switch to table view to choose columns.'
    fieldsVisible.label.classList.toggle('is-unavailable', !columns.length)
    columnChips.hidden = !columns.length
    columnChips.replaceChildren(...columns.map((key) => el('li', {}, columnLabel(key))))
    fieldsFull.input.checked = true
  }

  function reset() {
    abort()
    preview = null
    message.textContent = ''
    setResult('')
    formatCsv.input.checked = true
    reading.input.checked = false
    marks.input.checked = false
    verify.input.checked = false
    context.input.checked = false
    covers.input.checked = false
    labels.input.checked = false
  }

  async function discover() {
    if (features) return
    try {
      features = new Set((await apiJson('/enve')).features ?? [])
    } catch {
      return
    }
    if (dialog.open) sync()
  }

  function onNavigate() {
    dialog.close()
  }

  for (const fieldset of fieldsets) fieldset.addEventListener('change', invalidate)
  previewButton.addEventListener('click', loadPreview)
  cancel.addEventListener('click', () => (busy ? stop() : dialog.close()))
  closeButton.addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => {
    window.removeEventListener('hashchange', onNavigate)
    abort()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy) return
    if (preview) startDownload()
    else loadPreview()
  })

  return {
    open({ source, filters, selected = [], columns = [], title = '', total = null, canVerifyMedia = false, canTransferCovers = false }) {
      if (dialog.open) return
      opts = {
        source: { ...source },
        filters: structuredClone(filters ?? {}),
        selected: selected.map((book) => ({ id: book.id, title: book.title })),
        columns: [...columns],
        title,
        total,
        canVerifyMedia,
        canTransferCovers,
      }
      reset()
      subtitle.textContent = [title || 'Catalog', total != null && plural(total, 'matching book')].filter(Boolean).join(' · ')
      fillScope()
      fillColumns()
      sync()
      if (!dialog.isConnected) document.body.append(dialog)
      dialog.showModal()
      window.addEventListener('hashchange', onNavigate)
      discover()
      ;(opts.selected.length ? scopeSelected : scopeAll).input.focus()
    },
    close() {
      if (dialog.open) dialog.close()
      reset()
      opts = null
    },
  }
}
