const PAGE_SIZE = 8

const FIELDS = [
  { key: 'title', label: 'Title', max: 300, required: true },
  { key: 'authors', label: 'Authors', list: true, max: 120 },
  { key: 'seriesName', label: 'Series', max: 240 },
  { key: 'seriesNumber', label: 'Series number', number: true },
  { key: 'publisher', label: 'Publisher', max: 240 },
  { key: 'language', label: 'Language', max: 32 },
  { key: 'tags', label: 'Tags', list: true, max: 100 },
]
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]))

const PATTERNS = [
  ['', 'Keep current metadata'],
  ['title-author', 'Title - Author'],
  ['author-title', 'Author - Title'],
  ['series-number-title', 'Series - Number - Title'],
]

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

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`
const parseList = (text) => [...new Set(text.split('\n').map((s) => s.trim()).filter(Boolean))]
const isGroup = (item) => Array.isArray(item.tracks)
const stemOf = (name) => name.replace(/\.[^.]+$/, '')
const displayName = (item) => isGroup(item) ? stemOf(item.fileName) : item.fileName

function countText(list) {
  const groups = list.filter(isGroup).length
  const files = list.length - groups
  return [files && plural(files, 'file'), groups && plural(groups, 'audiobook')].filter(Boolean).join(' and ')
}

function groupFacts(item) {
  const formats = new Set(item.tracks.map(t => t.fileName.split('.').at(-1).toUpperCase()))
  const discs = new Set(item.tracks.map((t) => t.disc)).size
  return ['Audiobook', plural(item.tracks.length, 'track'), [...formats].join(' / '), discs > 1 && plural(discs, 'disc')]
    .filter(Boolean).join(' · ')
}

function toDraft(metadata) {
  const m = metadata ?? {}
  return Object.fromEntries(FIELDS.map(({ key, list }) => [key,
    list ? (Array.isArray(m[key]) ? m[key].map(String) : []) : m[key] == null ? '' : String(m[key])]))
}

function toMetadata(draft) {
  return Object.fromEntries(FIELDS.map(({ key, list, number }) => {
    if (list) return [key, draft[key]]
    const text = draft[key].trim()
    return [key, !text ? null : number ? Number(text) : text]
  }))
}

function fieldError(field, value) {
  const values = field.list ? value : [value.trim()]
  if (values.some(entry => /[\p{Cc}\u2028\u2029]/u.test(entry))) return 'Use single-line text.'
  if (field.list) {
    if (value.length > 80) return 'Enter up to 80 values.'
    if (new Set(value.map(entry => entry.toLowerCase())).size !== value.length) return 'Enter each value once.'
    if (field.key === 'tags' && value.some(tag => tag.includes(','))) return 'Enter one tag per line without commas.'
    const long = value.find(entry => entry.length > field.max)
    return long ? `Use ${field.max} characters or fewer per value.` : ''
  }
  const text = value.trim()
  if (field.required && !text) return `Enter a ${field.label.toLowerCase()}.`
  if (field.number && text && !(Number.isFinite(Number(text)) && Number(text) >= 0 && Number(text) <= 100000)) return 'Enter a number from 0 to 100,000.'
  return text.length > (field.max ?? Infinity) ? `Use ${field.max} characters or fewer.` : ''
}

function previewFailure(status) {
  if (status === 403) return 'You no longer have BookDrop access.'
  if (status === 404 || status === 409) return 'BookDrop changed since you selected these files. Close and review again.'
  return 'Could not load the preview.'
}

function importFailure(status, ordered) {
  if (status === 409) return 'BookDrop changed after this preview, so nothing was imported. Close and review again.'
  if (status === 400 || status === 422) return `The server rejected some values. Check the fields${ordered ? ' and track order' : ''}, then import again.`
  if (status === 403) return 'You no longer have BookDrop access.'
  return 'Could not confirm the import. Close and check BookDrop before importing again.'
}

export function bookdropReview({ apiJson, jsonBody, state }) {
  const id = `bookdrop-review-${++sequence}`
  let request = null
  let onDone = null
  let account = null
  let revision = null
  let items = []
  let originals = new Map()
  let drafts = new Map()
  let previewPattern = ''
  let selected = new Set()
  let expanded = new Set()
  let trackLists = new Set()
  let orders = new Map()
  let picks = new Map()
  let confirmed = new Set()
  let page = 0
  let busy = false
  let stale = false
  let confirmReload = false
  let run = 0
  let controller = null

  const heading = el('h2', { id: `${id}-title`, tabIndex: -1 }, 'Review import')
  const subtitle = el('p', { id: `${id}-subtitle`, className: 'bd-review-subtitle' })
  const closeButton = el('button', { type: 'button', className: 'btn-icon', 'aria-label': 'Close review' }, '×')

  const patternSelect = el('select', { id: `${id}-pattern` }, ...PATTERNS.map(([value, text]) => el('option', { value }, text)))
  const reread = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Reread names')
  const patternBar = el('div', { className: 'bd-review-pattern' },
    el('label', { htmlFor: patternSelect.id }, 'File name pattern'), patternSelect, reread)

  const selectAll = el('input', { type: 'checkbox', id: `${id}-all` })
  const selectAllText = el('span')
  const batchField = el('select', { id: `${id}-batch-field` },
    el('option', { value: '' }, 'Choose a field'), ...FIELDS.map((f) => el('option', { value: f.key }, f.label)))
  const batchInput = el('input', { id: `${id}-batch-value`, type: 'text', autocomplete: 'off', 'aria-describedby': `${id}-batch-hint` })
  const batchList = el('textarea', { id: `${id}-batch-list`, rows: 2, spellcheck: false, hidden: true, 'aria-describedby': `${id}-batch-hint` })
  const batchLabel = el('label', { htmlFor: batchInput.id }, 'New value')
  const batchHint = el('p', { id: `${id}-batch-hint`, className: 'bd-review-hint' })
  const batchApply = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Apply to selected')
  const batchLegend = el('legend', {}, 'Change selected files')
  const batch = el('fieldset', { className: 'bd-review-batch' },
    batchLegend,
    el('label', { className: 'bd-review-all', htmlFor: selectAll.id }, selectAll, selectAllText),
    el('div', { className: 'bd-review-batch-row' },
      el('div', {}, el('label', { htmlFor: batchField.id }, 'Field'), batchField),
      el('div', {}, batchLabel, batchInput, batchList),
      batchApply),
    batchHint)

  const list = el('ul', { className: 'bd-review-files', tabIndex: -1, 'aria-label': 'Files to import' })
  const previous = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Previous')
  const next = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Next')
  const pageText = el('p', { className: 'bd-review-page', 'aria-live': 'polite' })
  const pager = el('nav', { className: 'bd-review-pager', 'aria-label': 'Review pages' }, previous, pageText, next)

  const status = el('p', { className: 'bd-review-status', role: 'status' })
  const message = el('p', { className: 'bd-review-message', role: 'alert' })
  const retry = el('button', { type: 'button', className: 'btn btn-ghost', hidden: true }, 'Load preview again')
  const cancel = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Cancel')
  const submit = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Import')

  const content = el('div', { className: 'bd-review-content' }, patternBar, batch, list, pager)
  const form = el('form', { className: 'bd-review-form', noValidate: true },
    el('header', { className: 'bd-review-header' }, el('div', {}, heading, subtitle), closeButton),
    el('div', { className: 'bd-review-body' }, content),
    el('footer', { className: 'bd-review-footer' }, status, message,
      el('div', { className: 'bd-review-actions' }, retry, cancel, submit)))
  const dialog = el('dialog', { className: 'bd-review', 'aria-labelledby': heading.id, 'aria-describedby': subtitle.id }, form)

  const pageCount = () => Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const isEdited = (itemId) => JSON.stringify(toMetadata(drafts.get(itemId))) !== JSON.stringify(toMetadata(originals.get(itemId)))
  const editedIds = () => items.filter((item) => isEdited(item.id)).map((item) => item.id)
  const isReordered = (item) => orders.get(item.id)?.some((orig, pos) => orig !== pos) ?? false
  const current = (token) => token === run && dialog.open && state.user?.id === account

  function begin() {
    controller?.abort()
    controller = new AbortController()
    return { token: ++run, signal: controller.signal }
  }

  function setBusy(value) {
    busy = value
    dialog.setAttribute('aria-busy', String(value))
    content.inert = value
    for (const button of [closeButton, cancel, retry]) button.disabled = value
    syncSubmit()
  }

  function syncSubmit() {
    submit.disabled = busy || stale || !revision || patternSelect.value !== previewPattern
    submit.textContent = items.length ? `Import ${countText(items)}` : 'Import'
  }

  const noun = () => items.some(isGroup) ? 'item' : 'file'

  function syncSummary() {
    const edited = editedIds().length
    const reordered = items.filter(isReordered).length
    const grouped = items.some(isGroup)
    subtitle.textContent = [countText(items) || plural(0, 'file'), edited && `${edited} edited`, reordered && `${reordered} reordered`,
      !grouped && 'Nothing is saved until you import.',
      state.user?.standalone && 'Originals stay in the drop folder.'].filter(Boolean).join(' · ')
    batch.hidden = grouped && items.length === 1
    batchLegend.textContent = `Change selected ${noun()}s`
    list.setAttribute('aria-label', grouped ? 'Items to import' : 'Files to import')
  }

  function syncSelection() {
    const n = selected.size
    selectAll.checked = n > 0 && n === items.length
    selectAll.indeterminate = n > 0 && n < items.length
    selectAllText.textContent = n ? `${n} of ${plural(items.length, noun())} selected` : `Select all ${plural(items.length, noun())}`
    batchApply.disabled = !n || !batchField.value
  }

  function syncBatchField() {
    const field = BY_KEY.get(batchField.value)
    const isList = Boolean(field?.list)
    batchInput.hidden = isList
    batchList.hidden = !isList
    batchLabel.htmlFor = isList ? batchList.id : batchInput.id
    batchInput.disabled = batchList.disabled = !field
    batchInput.inputMode = field?.number ? 'decimal' : 'text'
    batchInput.maxLength = field?.max ?? 524288
    batchHint.textContent = !field ? `Pick one field to set the same value on every selected ${noun()}.`
      : [isList && 'One per line.', !field.required && 'Leave empty to clear.'].filter(Boolean).join(' ')
    syncSelection()
  }

  function renderPage() {
    page = Math.min(page, pageCount() - 1)
    list.replaceChildren(...items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(fileCard))
    pageText.textContent = `Page ${page + 1} of ${pageCount()}`
    previous.disabled = page === 0
    next.disabled = page >= pageCount() - 1
    pager.hidden = pageCount() < 2
    syncSelection()
    syncSummary()
  }

  function summaryText(draft) {
    const authors = draft.authors.join(', ')
    const series = draft.seriesName.trim() && `${draft.seriesName.trim()}${draft.seriesNumber.trim() ? ' #' + draft.seriesNumber.trim() : ''}`
    return [draft.title.trim() || 'No title', authors, series].filter(Boolean).join(' · ')
  }

  function fileCard(item) {
    const base = `${id}-file-${item.id}`
    const draft = drafts.get(item.id)
    const grouped = isGroup(item)
    const name = el('h3', { id: `${base}-name` }, displayName(item))
    const facts = grouped ? el('p', { id: `${base}-facts`, className: 'bd-review-group-facts' }, groupFacts(item)) : ''
    const summary = el('p', { className: 'bd-review-summary' }, summaryText(draft))
    const editedBadge = el('span', { className: 'bd-review-badge is-edited', hidden: !isEdited(item.id) }, 'Edited')
    const check = el('input', {
      type: 'checkbox', hidden: grouped && items.length === 1, checked: selected.has(item.id),
      'aria-labelledby': grouped ? `${name.id} ${facts.id}` : name.id,
    })
    const toggle = el('button', {
      type: 'button', className: 'btn btn-ghost btn-small bd-review-toggle',
      'aria-expanded': String(expanded.has(item.id)), 'aria-controls': `${base}-fields`, 'aria-describedby': name.id,
    }, expanded.has(item.id) ? 'Done' : 'Edit')
    const matched = item.matched === true ? el('span', { className: 'bd-review-badge is-matched' }, 'Matched')
      : item.matched === false ? el('span', { className: 'bd-review-badge is-unmatched' }, 'No match') : ''
    const orderBadge = el('span')
    const syncOrderBadge = () => {
      const pending = item.requiresOrder && !confirmed.has(item.id)
      orderBadge.textContent = !orders.has(item.id) ? '' : item.requiresOrder ? (pending ? 'Confirm order' : 'Order confirmed')
        : isReordered(item) ? 'Reordered' : ''
      orderBadge.className = `bd-review-badge ${pending ? 'is-unmatched' : 'is-edited'}`
      orderBadge.hidden = !orderBadge.textContent
    }
    syncOrderBadge()

    const fields = el('div', {
      id: `${base}-fields`, className: 'bd-review-fields', role: 'group',
      'aria-labelledby': name.id, hidden: !expanded.has(item.id),
    }, ...FIELDS.map((field) => fieldControl(item, field, base, () => {
      summary.textContent = summaryText(draft)
      editedBadge.hidden = !isEdited(item.id)
      syncSummary()
    })), grouped ? el('p', { className: 'bd-review-hint' }, 'Changes apply to the whole audiobook.') : '')

    const card = el('li', { className: 'bd-review-file', 'data-id': String(item.id) },
      el('div', { className: 'bd-review-file-head' },
        check,
        el('div', { className: 'bd-review-file-name' }, name, facts, summary),
        el('div', { className: 'bd-review-file-badges' }, matched, editedBadge, orderBadge),
        toggle),
      grouped ? trackSection(item, base, () => { syncOrderBadge(); syncSummary() }) : '',
      fields)

    check.addEventListener('change', () => {
      if (check.checked) selected.add(item.id)
      else selected.delete(item.id)
      syncSelection()
    })
    toggle.addEventListener('click', () => {
      const open = fields.hidden
      fields.hidden = !open
      toggle.setAttribute('aria-expanded', String(open))
      toggle.textContent = open ? 'Done' : 'Edit'
      if (open) {
        expanded.add(item.id)
        fields.querySelector('input, textarea').focus()
      } else expanded.delete(item.id)
    })
    return card
  }

  function trackParts(track, pos, multiDisc, movedFrom = null) {
    return [
      el('span', { className: 'bd-review-track-pos' }, String(pos + 1)),
      el('span', { className: 'bd-review-track-name' }, track.fileName),
      el('span', { className: 'bd-review-track-tag' }, [multiDisc && `Disc ${track.disc}`, track.track > 0 && `Track ${track.track}`,
        movedFrom !== null && `was ${movedFrom + 1}`].filter(Boolean).join(' · ')),
    ]
  }

  function orderEditor(item, base, multiDisc, refresh) {
    const order = orders.get(item.id)
    const total = order.length
    const name = displayName(item)
    const button = (text) => el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, text)
    const hint = el('p', { id: `${base}-order-hint`, className: 'bd-review-hint' },
      item.requiresOrder ? 'Check the listening order and confirm it below.'
        : 'Tracks will play in the order shown.',
      ' Select a track and use the buttons or Alt+Up and Alt+Down to move it.')
    const rows = el('ol', {
      className: 'bd-review-track-list is-orderable',
      'aria-label': `${plural(total, 'track')} of ${name} in playback order`, 'aria-describedby': hint.id,
    })
    const picked = el('p', { className: 'bd-review-order-pick' })
    const first = button('To first')
    const up = button('Move up')
    const down = button('Move down')
    const last = button('To last')
    const position = el('input', {
      id: `${base}-position`, type: 'text', inputMode: 'numeric', autocomplete: 'off', maxLength: 4,
      placeholder: `1–${total}`, 'aria-describedby': `${base}-position-error`,
    })
    const positionError = el('p', { id: `${base}-position-error`, className: 'bd-review-error' })
    const go = button('Go to')
    const place = button('Move here')
    const reset = button('Reset order')
    const confirm = item.requiresOrder ? el('input', { type: 'checkbox', id: `${base}-confirm`, checked: confirmed.has(item.id) }) : null

    const pickedPos = () => order.indexOf(picks.get(item.id))
    const rowAt = (pos) => rows.children[pos]?.firstElementChild

    function sync() {
      const pos = pickedPos()
      picked.textContent = pos < 0 ? 'No track selected.' : `Selected: ${pos + 1} of ${total} · ${item.tracks[order[pos]].fileName}`
      first.disabled = up.disabled = pos <= 0
      down.disabled = last.disabled = pos < 0 || pos === total - 1
      place.disabled = pos < 0
      reset.disabled = !isReordered(item)
    }

    function draw() {
      const focusable = picks.get(item.id) ?? order[0]
      rows.replaceChildren(...order.map((orig, pos) => el('li', {}, el('button', {
        type: 'button', className: 'bd-review-track-pick', tabIndex: orig === focusable ? 0 : -1,
        'aria-pressed': String(orig === picks.get(item.id)), 'data-pos': String(pos),
      }, ...trackParts(item.tracks[orig], pos, multiDisc, orig === pos ? null : orig)))))
      sync()
    }

    function select(pos) {
      picks.set(item.id, order[pos])
      for (const row of rows.querySelectorAll('.bd-review-track-pick')) {
        const on = Number(row.dataset.pos) === pos
        row.setAttribute('aria-pressed', String(on))
        row.tabIndex = on ? 0 : -1
      }
      sync()
    }

    function reveal(pos, focus) {
      const row = rowAt(pos)
      row.scrollIntoView({ block: 'nearest' })
      if (focus) row.focus()
    }

    function changed(text) {
      const wasConfirmed = confirmed.delete(item.id)
      if (confirm) confirm.checked = false
      confirmReload = false
      status.textContent = text + (wasConfirmed ? ' Confirm the order again before importing.' : '')
      refresh()
    }

    function move(to, focusRow) {
      const from = pickedPos()
      if (from < 0) return
      if (from === to) {
        status.textContent = `Already at position ${to + 1}.`
        return reveal(to, focusRow)
      }
      order.splice(to, 0, order.splice(from, 1)[0])
      draw()
      reveal(to, focusRow)
      changed(`Moved ${item.tracks[order[to]].fileName} to position ${to + 1} of ${total}.`)
    }

    function readPosition() {
      const text = position.value.trim()
      const ok = /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= total
      setError(position, positionError, ok ? '' : `Enter a position from 1 to ${total}.`)
      if (!ok) position.focus()
      return ok ? Number(text) - 1 : null
    }

    function step(control, to) {
      move(to, false)
      if (control.disabled) rowAt(pickedPos()).focus()
    }

    rows.addEventListener('click', (event) => {
      const row = event.target.closest('.bd-review-track-pick')
      if (row) select(Number(row.dataset.pos))
    })
    rows.addEventListener('keydown', (event) => {
      const row = event.target.closest('.bd-review-track-pick')
      const pos = Number(row?.dataset.pos)
      const target = { ArrowUp: pos - 1, ArrowDown: pos + 1, Home: 0, End: total - 1 }[event.key]
      if (!row || target === undefined || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      const to = Math.max(0, Math.min(total - 1, target))
      select(pos)
      if (event.altKey) return move(to, true)
      select(to)
      reveal(to, true)
    })
    first.addEventListener('click', () => step(first, 0))
    up.addEventListener('click', () => step(up, pickedPos() - 1))
    down.addEventListener('click', () => step(down, pickedPos() + 1))
    last.addEventListener('click', () => step(last, total - 1))
    position.addEventListener('input', () => setError(position, positionError, ''))
    position.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      go.click()
    })
    go.addEventListener('click', () => {
      const pos = readPosition()
      if (pos === null) return
      select(pos)
      reveal(pos, true)
    })
    place.addEventListener('click', () => {
      const pos = readPosition()
      if (pos !== null) move(pos, false)
    })
    reset.addEventListener('click', () => {
      order.sort((a, b) => a - b)
      draw()
      const pos = Math.max(0, pickedPos())
      reveal(pos, true)
      changed('Restored the proposed track order.')
    })
    confirm?.addEventListener('change', () => {
      if (confirm.checked) {
        confirmed.add(item.id)
        message.textContent = ''
        status.textContent = 'Playback order confirmed.'
      } else {
        confirmed.delete(item.id)
        status.textContent = 'Confirm the playback order before importing.'
      }
      confirmReload = false
      refresh()
    })

    draw()
    return [
      hint,
      el('div', { className: 'bd-review-order-tools', role: 'group', 'aria-label': `Move the selected track in ${name}` },
        picked,
        el('div', { className: 'bd-review-order-buttons' }, first, up, down, last),
        total > 5 ? el('div', { className: 'bd-review-order-position' },
          el('label', { htmlFor: position.id }, 'Position'), position, go, place) : '',
        positionError),
      rows,
      el('div', { className: 'bd-review-order-footer' }, reset,
        confirm ? el('label', { className: 'bd-review-order-confirm', htmlFor: confirm.id }, confirm,
          `The order of these ${plural(total, 'track')} is correct`) : ''),
    ]
  }

  function trackSection(item, base, refresh) {
    const { tracks } = item
    const multiDisc = new Set(tracks.map((t) => t.disc)).size > 1
    let open = trackLists.has(item.id)
    const toggle = el('button', {
      type: 'button', className: 'btn btn-ghost btn-small bd-review-tracks-toggle',
      'aria-expanded': String(open), 'aria-controls': `${base}-tracks`, 'aria-describedby': `${base}-name`,
    })
    const panel = el('div', { id: `${base}-tracks`, className: 'bd-review-tracks', hidden: !open })
    const label = () => open ? 'Hide tracks' : `Show ${plural(tracks.length, 'track')}`

    function fill() {
      if (orders.has(item.id)) return panel.replaceChildren(...orderEditor(item, base, multiDisc, refresh))
      const order = el('ol', {
        className: 'bd-review-track-list', tabIndex: 0,
        'aria-label': `${plural(tracks.length, 'track')} of ${displayName(item)} in playback order`,
      }, ...tracks.map((t, index) => el('li', {}, ...trackParts(t, index, multiDisc))))
      panel.replaceChildren(
        el('p', { className: 'bd-review-hint' }, 'These tracks stay together in this order and import as one audiobook.'), order)
    }

    toggle.textContent = label()
    if (open) fill()
    toggle.addEventListener('click', () => {
      open = !open
      if (open && !panel.childElementCount) fill()
      panel.hidden = !open
      if (open) trackLists.add(item.id)
      else trackLists.delete(item.id)
      toggle.setAttribute('aria-expanded', String(open))
      toggle.textContent = label()
    })
    return el('div', { className: 'bd-review-group' }, toggle, panel)
  }

  function fieldControl(item, field, base, changed) {
    const draft = drafts.get(item.id)
    const inputId = `${base}-${field.key}`
    const error = el('p', { id: `${inputId}-error`, className: 'bd-review-error' })
    const hint = field.list ? el('p', { id: `${inputId}-hint`, className: 'bd-review-hint' }, 'One per line.') : ''
    const describedBy = [field.list && `${inputId}-hint`, error.id].filter(Boolean).join(' ')
    const input = field.list
      ? el('textarea', { id: inputId, rows: 3, spellcheck: false, value: draft[field.key].join('\n'), 'aria-describedby': describedBy })
      : el('input', {
        id: inputId, type: 'text', autocomplete: 'off', value: draft[field.key], 'aria-describedby': describedBy,
        ...(field.number ? { inputMode: 'decimal' } : { maxLength: field.max }),
        ...(field.required ? { required: true } : {}),
      })
    input.dataset.field = field.key
    input.addEventListener('input', () => {
      draft[field.key] = field.list ? parseList(input.value) : input.value
      setError(input, error, '')
      confirmReload = false
      changed()
    })
    return el('div', { className: `bd-review-field${field.list ? ' is-list' : ''}` },
      el('label', { htmlFor: inputId }, field.label), input, hint, error)
  }

  function setError(input, error, text) {
    error.textContent = text
    if (text) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
  }

  function applyBatch() {
    const field = BY_KEY.get(batchField.value)
    if (!field || !selected.size) return
    const value = field.list ? parseList(batchList.value) : batchInput.value.trim()
    const error = fieldError(field, value)
    if (error) {
      message.textContent = error
      return (field.list ? batchList : batchInput).focus()
    }
    for (const itemId of selected) drafts.get(itemId)[field.key] = field.list ? [...value] : value
    confirmReload = false
    message.textContent = ''
    renderPage()
    status.textContent = `Set ${field.label.toLowerCase()} on ${countText(items.filter((item) => selected.has(item.id)))}. Nothing is saved until you import.`
  }

  function firstInvalid() {
    for (const [index, item] of items.entries()) {
      const draft = drafts.get(item.id)
      const original = originals.get(item.id)
      for (const field of FIELDS) {
        if (JSON.stringify(draft[field.key]) === JSON.stringify(original[field.key])) continue
        const error = fieldError(field, draft[field.key])
        if (error) return { index, item, field, error }
      }
    }
    return null
  }

  function revealError({ index, item, field, error }) {
    page = Math.floor(index / PAGE_SIZE)
    expanded.add(item.id)
    renderPage()
    const input = list.querySelector(`[data-id="${item.id}"] [data-field="${field.key}"]`)
    setError(input, input.parentElement.querySelector('.bd-review-error'), error)
    message.textContent = `Fix ${field.label.toLowerCase()} for ${displayName(item)} before importing.`
    input.focus()
  }

  function revealOrder(index) {
    const item = items[index]
    page = Math.floor(index / PAGE_SIZE)
    trackLists.add(item.id)
    renderPage()
    const box = list.querySelector(`[data-id="${item.id}"] .bd-review-order-confirm input`)
    message.textContent = `Check the track order for ${displayName(item)}, then confirm it before importing.`
    box.scrollIntoView({ block: 'nearest' })
    box.focus()
  }

  async function loadPreview() {
    const { token, signal } = begin()
    const pattern = patternSelect.value
    setBusy(true)
    message.textContent = ''
    retry.hidden = true
    status.textContent = 'Loading preview…'
    try {
      const data = await apiJson('/enve/bookdrop/preview', {
        method: 'POST', ...jsonBody({ ...request, ...(pattern && { pattern }) }), signal,
      })
      if (!current(token)) return
      revision = data.revision
      previewPattern = pattern
      items = data.items
      originals = new Map(items.map((item) => [item.id, toDraft(item.metadata)]))
      drafts = new Map(items.map((item) => [item.id, toDraft(item.metadata)]))
      selected = new Set([...selected].filter((itemId) => originals.has(itemId)))
      expanded = new Set()
      orders = new Map(items.filter((item) => isGroup(item) && item.canReorder === true)
        .map((item) => [item.id, item.tracks.map((_, index) => index)]))
      picks = new Map()
      confirmed = new Set()
      trackLists = new Set(items.filter((item) => orders.has(item.id) && item.requiresOrder).map((item) => item.id))
      page = 0
      stale = false
      confirmReload = false
      status.textContent = items.length ? '' : 'None of the selected files are waiting in BookDrop.'
      renderPage()
      syncBatchField()
      setBusy(false)
      heading.focus()
    } catch (error) {
      if (!current(token)) return
      status.textContent = ''
      message.textContent = previewFailure(error.status)
      stale = [403, 404, 409].includes(error.status)
      retry.hidden = stale || Boolean(revision)
      if (revision) patternSelect.value = previewPattern
      setBusy(false)
    }
  }

  async function importFiles() {
    const invalid = firstInvalid()
    if (invalid) return revealError(invalid)
    const unconfirmed = items.findIndex((item) => orders.has(item.id) && item.requiresOrder && !confirmed.has(item.id))
    if (unconfirmed >= 0) return revealOrder(unconfirmed)
    const edits = editedIds().map((itemId) => ({ id: itemId, metadata: toMetadata(drafts.get(itemId)) }))
    const ordered = items.filter((item) => orders.has(item.id) && (item.requiresOrder || isReordered(item)))
      .map((item) => ({ id: item.id, order: [...orders.get(item.id)] }))
    const { token, signal } = begin()
    setBusy(true)
    message.textContent = ''
    status.textContent = `Importing ${countText(items)}…`
    let result
    try {
      result = await apiJson('/enve/bookdrop/import', {
        method: 'POST',
        ...jsonBody({
          ...request, ...(previewPattern && { pattern: previewPattern }), revision, edits,
          ...(ordered.length && { orders: ordered }),
        }),
        signal,
      })
    } catch (error) {
      if (!current(token)) return
      stale = ![400, 422].includes(error.status)
      status.textContent = ''
      message.textContent = importFailure(error.status, ordered.length > 0)
      setBusy(false)
      const target = stale ? cancel : submit
      target.focus()
      return
    }
    if (!current(token)) return
    const done = onDone
    finish()
    done?.(result)
  }

  function reset() {
    revision = null
    items = []
    originals = new Map()
    drafts = new Map()
    selected = new Set()
    expanded = new Set()
    trackLists = new Set()
    orders = new Map()
    picks = new Map()
    confirmed = new Set()
    page = 0
    stale = false
    confirmReload = false
    previewPattern = ''
    patternSelect.value = ''
    batchField.value = ''
    batchInput.value = batchList.value = ''
    list.replaceChildren()
    status.textContent = message.textContent = subtitle.textContent = ''
    retry.hidden = true
    pager.hidden = batch.hidden = true
    syncBatchField()
    syncSubmit()
  }

  function finish() {
    controller?.abort()
    run++
    setBusy(false)
    if (dialog.open) dialog.close()
    reset()
    request = null
    onDone = null
  }

  function requestClose() {
    if (busy) return
    const refresh = stale && onDone
    finish()
    if (refresh) refresh(null)
  }

  patternSelect.addEventListener('change', () => {
    confirmReload = false
    message.textContent = ''
    syncSubmit()
  })
  reread.addEventListener('click', () => {
    if (busy) return
    const work = [editedIds().length && 'edits', (items.some(isReordered) || confirmed.size) && 'track order'].filter(Boolean)
    if (work.length && !confirmReload) {
      confirmReload = true
      message.textContent = `Rereading names replaces your ${work.join(' and ')} in this review. Press Reread names again to continue.`
      return
    }
    loadPreview()
  })
  selectAll.addEventListener('change', () => {
    selected = selectAll.checked ? new Set(items.map((item) => item.id)) : new Set()
    for (const check of list.querySelectorAll('.bd-review-file-head > input[type="checkbox"]'))
      check.checked = selected.has(Number(check.closest('[data-id]').dataset.id))
    syncSelection()
  })
  batchField.addEventListener('change', syncBatchField)
  batchApply.addEventListener('click', applyBatch)
  for (const input of [batchInput, batchList]) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (input === batchInput || event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        applyBatch()
      }
    })
  }
  previous.addEventListener('click', () => { page--; renderPage(); list.focus() })
  next.addEventListener('click', () => { page++; renderPage(); list.focus() })
  retry.addEventListener('click', loadPreview)
  closeButton.addEventListener('click', requestClose)
  cancel.addEventListener('click', requestClose)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    requestClose()
  })
  dialog.addEventListener('close', () => {
    if (!dialog.open && request) finish()
  })
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'text') event.preventDefault()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (!submit.disabled) importFiles()
  })

  return {
    open(files, done) {
      if (dialog.open) return
      reset()
      request = files
      onDone = done
      account = state.user?.id
      heading.textContent = files.groupId ? 'Review as one audiobook' : 'Review import'
      if (!dialog.isConnected) document.body.append(dialog)
      dialog.showModal()
      loadPreview()
    },
    close: finish,
  }
}
