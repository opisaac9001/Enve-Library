const MAX_BOOKS = 50
const MAX_ITEMS = 80

const FIELDS = [
  { key: 'tags', label: 'Tags', list: true, max: 100, noComma: true },
  { key: 'genres', label: 'Genres', list: true, max: 120 },
  { key: 'authors', label: 'Authors', list: true, max: 120 },
  { key: 'moods', label: 'Moods', list: true, max: 120 },
  { key: 'publisher', label: 'Publisher', max: 240 },
  { key: 'seriesName', label: 'Series', max: 240 },
  { key: 'seriesTotal', label: 'Books in series', range: [1, 1_000_000] },
  { key: 'language', label: 'Language', max: 10 },
  { key: 'contentRating', label: 'Content rating', max: 20 },
  { key: 'ageRating', label: 'Age rating', range: [0, 255] },
  { key: 'publishedDate', label: 'Published date', date: true },
]
const LABELS = Object.fromEntries(FIELDS.map((f) => [f.key, f.label]))

const LIST_ACTIONS = [['', 'Keep as is'], ['add', 'Add'], ['remove', 'Remove'], ['set', 'Replace all with'], ['clear', 'Clear all']]
const SCALAR_ACTIONS = [['', 'Keep as is'], ['set', 'Set to'], ['clear', 'Clear']]

const RESULT = {
  failed: ['Failed', 'The requested values did not match the saved edition. Review it before retrying.'],
  notAttempted: ['Not attempted', 'Processing stopped before this edition could be saved.'],
  partial: ['Partly updated', 'Some fields were not saved. Check this edition.'],
  unverified: ['Unverified', 'The server could not confirm the outcome. Check this edition before retrying.'],
  updated: ['Updated', ''],
  skipped: ['Skipped', 'Values already matched or fields were locked.'],
}
const RESULT_ORDER = Object.keys(RESULT)

const WRITE_BACK = 'Shared metadata changes apply for everyone who can see these editions and, depending on server settings, may also be written into the original book files.'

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
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length)

function loses(before, after) {
  if (isEmpty(before)) return false
  if (Array.isArray(before)) return before.some((x) => !(after ?? []).includes(x))
  return before !== after
}

function validDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const date = new Date(text)
  return !text.startsWith('0000') && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text
}

function describeFailure(status, applying) {
  switch (status) {
    case 400:
    case 422:
      return 'The server rejected these changes. Go back and check the values.'
    case 403:
      return 'You no longer have permission to edit metadata for some of these editions.'
    case 404:
      return 'Some selected editions are no longer available to your account.'
    case 413:
      return `Select ${MAX_BOOKS} editions or fewer.`
    default:
      return applying
        ? 'Could not confirm whether the changes were applied. Review again to see the current values before applying.'
        : 'Could not load the preview. Check your connection and try again.'
  }
}

export function bulkMetadataDialog({ apiJson, jsonBody, state }) {
  const id = `bulk-meta-${++sequence}`
  let books = []
  let onApplied = null
  let account = null
  let body = null
  let preview = null
  let step = 'edit'
  let busy = false
  let staleApply = false
  let run = 0
  let controller = null

  const heading = el('h2', { id: `${id}-title`, tabIndex: -1 }, 'Edit metadata')
  const subtitle = el('p', { id: `${id}-subtitle`, className: 'bulk-meta-subtitle' })
  const close = el('button', { type: 'button', className: 'btn-icon bulk-meta-close', 'aria-label': 'Close' }, '×')

  const fieldRows = new Map()
  const fieldList = el('div', { className: 'bulk-meta-fields' }, ...FIELDS.map(fieldRow))
  const editStep = el('section', { className: 'bulk-meta-step', 'aria-label': 'Choose changes' },
    el('p', { className: 'bulk-meta-note' }, WRITE_BACK),
    el('fieldset', {}, el('legend', {}, 'Fields to change'), fieldList))

  const summaryBody = el('tbody')
  const summary = el('table', { className: 'bulk-meta-summary' },
    el('caption', { className: 'visually-hidden' }, 'Preview by field'),
    el('thead', {}, el('tr', {},
      el('th', { scope: 'col' }, 'Field'),
      el('th', { scope: 'col' }, 'Changes'),
      el('th', { scope: 'col' }, 'Locked'),
      el('th', { scope: 'col' }, 'Same'))),
    summaryBody)
  const filterName = `${id}-filter`
  const filters = el('div', { className: 'bulk-meta-filters', role: 'radiogroup', 'aria-label': 'Show' })
  const bookList = el('ul', { className: 'bulk-meta-books', 'aria-label': 'Before and after by edition' })
  const lossText = el('span')
  const lossCheck = el('input', { type: 'checkbox', id: `${id}-loss` })
  const loss = el('label', { className: 'bulk-meta-loss', htmlFor: lossCheck.id }, lossCheck, lossText)
  const reviewStep = el('section', { className: 'bulk-meta-step', 'aria-label': 'Review changes', hidden: true },
    summary, filters, bookList)

  const reportSummary = el('p', { className: 'bulk-meta-report-summary', role: 'status' })
  const reportList = el('ul', { className: 'bulk-meta-report', 'aria-label': 'Result by edition' })
  const reportStep = el('section', { className: 'bulk-meta-step', 'aria-label': 'Results', hidden: true },
    reportSummary, reportList)

  const message = el('p', { className: 'bulk-meta-message', role: 'alert' })
  const cancel = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Cancel')
  const back = el('button', { type: 'button', className: 'btn btn-ghost', hidden: true }, 'Back to edit')
  const again = el('button', { type: 'button', className: 'btn btn-ghost', hidden: true }, 'Review again')
  const primary = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Review changes')
  const footer = el('footer', { className: 'bulk-meta-footer' },
    loss, message, el('div', { className: 'bulk-meta-actions' }, cancel, back, again, primary))

  const form = el('form', { className: 'bulk-meta-form', noValidate: true },
    el('header', { className: 'bulk-meta-header' }, el('div', {}, heading, subtitle), close),
    el('div', { className: 'bulk-meta-body' }, editStep, reviewStep, reportStep),
    footer)
  const dialog = el('dialog', { className: 'bulk-meta', 'aria-labelledby': heading.id, 'aria-describedby': subtitle.id }, form)

  function fieldRow(field) {
    const actionId = `${id}-${field.key}-action`
    const valueId = `${id}-${field.key}-value`
    const hintId = `${valueId}-hint`
    const errorId = `${valueId}-error`
    const action = el('select', { id: actionId },
      ...(field.list ? LIST_ACTIONS : SCALAR_ACTIONS).map(([value, text]) => el('option', { value }, text)))
    const hint = field.list
      ? `One per line, up to ${MAX_ITEMS}, ${field.max} characters each${field.noComma ? ', no commas' : ''}.`
      : field.range ? `Whole number from ${field.range[0]} to ${field.range[1].toLocaleString()}.` : ''
    const describedBy = hint ? `${hintId} ${errorId}` : errorId
    const input = field.list
      ? el('textarea', { id: valueId, rows: 3, spellcheck: false, 'aria-describedby': describedBy })
      : el('input', {
        id: valueId,
        'aria-describedby': describedBy,
        ...(field.range ? { type: 'number', inputMode: 'numeric', min: field.range[0], max: field.range[1], step: 1 }
          : field.date ? { type: 'date' }
            : { type: 'text', maxLength: field.max, autocomplete: 'off' }),
      })
    const valueLabel = el('label', { className: 'visually-hidden', htmlFor: valueId })
    const error = el('p', { id: errorId, className: 'bulk-meta-error' })
    const valueBox = el('div', { className: 'bulk-meta-value', hidden: true },
      valueLabel, input, hint ? el('p', { id: hintId, className: 'bulk-meta-hint' }, hint) : '', error)
    const row = el('div', { className: 'bulk-meta-field' },
      el('label', { htmlFor: actionId }, field.label), action, valueBox)
    const entry = { action, input, error }

    action.addEventListener('change', () => {
      valueBox.hidden = action.value === '' || action.value === 'clear'
      valueLabel.textContent = `${field.label}: ${action.selectedOptions[0].textContent.toLowerCase()}`
      row.classList.toggle('is-active', action.value !== '')
      row.classList.toggle('is-destructive', action.value === 'clear' || (field.list && action.value === 'set'))
      setError(entry, '')
      message.textContent = ''
    })
    input.addEventListener('input', () => setError(entry, ''))
    fieldRows.set(field.key, entry)
    return row
  }

  function setError({ input, error }, text) {
    error.textContent = text
    if (text) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
  }

  function readField(field, raw) {
    if (/[<>\x00-\x09\x0b-\x1f\x7f]/.test(raw)) return { error: 'Remove angle brackets or control characters.' }
    if (field.list) {
      const seen = new Map()
      for (const name of raw.split('\n').map((s) => s.trim()).filter(Boolean)) {
        if (name.length > field.max) return { error: `“${name.slice(0, 24)}…” is longer than ${field.max} characters.` }
        if (field.noComma && name.includes(',')) return { error: `Put “${name}” on separate lines instead of using commas.` }
        const folded = name.toLowerCase()
        if (seen.has(folded) && seen.get(folded) !== name) return { error: `“${seen.get(folded)}” and “${name}” differ only by case. Keep one.` }
        seen.set(folded, name)
      }
      const value = [...seen.values()]
      if (!value.length) return { error: 'Enter at least one name, one per line.' }
      if (value.length > MAX_ITEMS) return { error: `Use ${MAX_ITEMS} names or fewer.` }
      return { value }
    }
    const text = raw.trim()
    if (!text) return { error: 'Enter a value, or choose Clear.' }
    if (field.range) {
      const n = Number(text)
      const [min, max] = field.range
      if (!Number.isInteger(n) || n < min || n > max) return { error: `Enter a whole number from ${min} to ${max.toLocaleString()}.` }
      return { value: n }
    }
    if (field.date) return validDate(text) ? { value: text } : { error: 'Enter a valid date.' }
    if (text.length > field.max) return { error: `Use ${field.max} characters or fewer.` }
    return { value: text }
  }

  function collect() {
    const changes = {}
    let firstInvalid = null
    for (const field of FIELDS) {
      const entry = fieldRows.get(field.key)
      const { action, input } = entry
      if (!action.value) continue
      if (action.value === 'clear') {
        changes[field.key] = { action: 'clear' }
        continue
      }
      const { value, error } = readField(field, input.validity.badInput ? '\u0000' : input.value)
      setError(entry, error ?? '')
      if (error) firstInvalid ??= input
      else changes[field.key] = { action: action.value, value }
    }
    return { changes, firstInvalid }
  }

  function setBusy(value) {
    busy = value
    dialog.setAttribute('aria-busy', String(value))
    for (const button of [cancel, back, again, primary, close]) button.disabled = value
    fieldList.closest('fieldset').disabled = value
    lossCheck.disabled = value
    if (!value) syncPrimary()
  }

  function syncPrimary() {
    if (step !== 'review') return
    const n = changedBooks().length
    primary.textContent = n ? `Apply to ${plural(n, 'edition')}` : 'Nothing to apply'
    primary.disabled = busy || staleApply || !n || (!loss.hidden && !lossCheck.checked)
  }

  function show(next) {
    step = next
    editStep.hidden = next !== 'edit'
    reviewStep.hidden = next !== 'review'
    reportStep.hidden = next !== 'report'
    back.hidden = next !== 'review'
    cancel.hidden = next === 'report'
    again.hidden = true
    loss.hidden = true
    message.textContent = ''
    heading.textContent = { edit: 'Edit metadata', review: 'Review changes', report: 'Results' }[next]
    primary.disabled = false
    primary.textContent = { edit: 'Review changes', review: 'Apply', report: 'Done' }[next]
    form.querySelector('.bulk-meta-body').scrollTop = 0
  }

  const changedBooks = () => preview?.items.filter((item) => item.fields.some((f) => f.status === 'change')) ?? []

  function begin() {
    controller?.abort()
    controller = new AbortController()
    return { token: ++run, signal: controller.signal }
  }

  const current = (token) => token === run && dialog.open && state.user?.id === account

  async function loadPreview() {
    const { token, signal } = begin()
    setBusy(true)
    message.textContent = ''
    try {
      const data = await apiJson('/books/metadata/bulk/preview', { method: 'POST', ...jsonBody(body), signal })
      if (!current(token)) return
      preview = data
      staleApply = false
      show('review')
      renderReview()
      setBusy(false)
      heading.focus()
    } catch (error) {
      if (!current(token)) return
      setBusy(false)
      message.textContent = describeFailure(error.status, false)
    }
  }

  async function apply() {
    const { token, signal } = begin()
    setBusy(true)
    message.textContent = ''
    let result
    try {
      result = await apiJson('/books/metadata/bulk', { method: 'PUT', ...jsonBody({ ...body, revision: preview.revision }), signal })
    } catch (error) {
      if (!current(token)) return
      staleApply = true
      setBusy(false)
      message.textContent = error.status === 409
        ? 'These editions changed after your review, so nothing was applied. Review again to see the current values.'
        : describeFailure(error.status, true)
      again.hidden = false
      again.focus()
      return
    }
    if (!current(token)) return
    show('report')
    renderReport(result)
    setBusy(false)
    heading.focus()
    onApplied?.(result)
  }

  function renderValue(value) {
    if (isEmpty(value)) return el('em', { className: 'bulk-meta-empty' }, 'empty')
    if (!Array.isArray(value)) return el('span', {}, String(value))
    return el('span', { className: 'bulk-meta-chips' }, ...value.map((v) => el('span', { className: 'bulk-meta-chip' }, String(v))))
  }

  function renderDiff(before, after) {
    if (Array.isArray(before) || Array.isArray(after)) {
      const was = before ?? []
      const now = after ?? []
      const kept = now.filter((v) => was.includes(v))
      const parts = [
        ...was.filter((v) => !now.includes(v)).map((v) => chip('del', v, 'Removed')),
        ...kept.map((v) => el('span', { className: 'bulk-meta-chip' }, String(v))),
        ...now.filter((v) => !was.includes(v)).map((v) => chip('ins', v, 'Added')),
      ]
      return parts.length ? el('span', { className: 'bulk-meta-chips' }, ...parts) : renderValue(null)
    }
    return el('span', { className: 'bulk-meta-scalar' },
      isEmpty(before) ? el('em', { className: 'bulk-meta-empty' }, 'empty') : el('del', {}, el('span', { className: 'visually-hidden' }, 'Was '), String(before)),
      el('span', { className: 'bulk-meta-arrow', 'aria-hidden': 'true' }, '→'),
      isEmpty(after) ? el('em', { className: 'bulk-meta-empty' }, el('span', { className: 'visually-hidden' }, 'Becomes '), 'empty') : el('ins', {}, el('span', { className: 'visually-hidden' }, 'Becomes '), String(after)))
  }

  function chip(tag, value, label) {
    return el(tag, { className: 'bulk-meta-chip' }, el('span', { className: 'visually-hidden' }, `${label}: `), String(value))
  }

  function renderReview() {
    const keys = Object.keys(body.changes)
    const counts = Object.fromEntries(keys.map((k) => [k, { change: 0, locked: 0, unchanged: 0, losing: 0 }]))
    let losingBooks = 0
    for (const item of preview.items) {
      let losing = false
      for (const f of item.fields) {
        counts[f.key][f.status]++
        if (f.status === 'change' && loses(f.before, f.after)) {
          counts[f.key].losing++
          losing = true
        }
      }
      if (losing) losingBooks++
    }

    summaryBody.replaceChildren(...keys.map((k) => {
      const c = counts[k]
      const action = body.changes[k].action
      return el('tr', {},
        el('th', { scope: 'row' }, LABELS[k], el('small', {}, ` · ${action === 'set' && FIELDS.find((f) => f.key === k).list ? 'replace' : action}`)),
        el('td', { className: c.losing ? 'is-losing' : '' }, String(c.change), c.losing ? el('small', {}, ` (${c.losing} with removals)`) : ''),
        el('td', {}, String(c.locked)),
        el('td', {}, String(c.unchanged)))
    }))

    const changed = changedBooks().length
    const locked = preview.items.filter((i) => i.fields.some((f) => f.status === 'locked')).length
    subtitle.textContent = [
      `${plural(changed, 'edition')} will change`,
      locked && `${plural(locked, 'edition')} with locked fields`,
    ].filter(Boolean).join(' · ')

    const initial = changed ? 'change' : 'all'
    const options = [['change', `Changes (${changed})`], ['locked', `Locked (${locked})`], ['all', `All (${preview.items.length})`]]
    filters.replaceChildren(...options.map(([value, text]) => {
      const input = el('input', { type: 'radio', name: filterName, value, checked: value === initial })
      return el('label', { className: 'bulk-meta-filter' }, input, el('span', {}, text))
    }))

    loss.hidden = !losingBooks
    lossCheck.checked = false
    lossText.textContent = `I understand ${plural(losingBooks, 'edition')} will lose existing values (struck through). This cannot be undone from here.`
    renderBooks(initial)
    syncPrimary()
  }

  function renderBooks(filter) {
    const byId = new Map(books.map((b) => [b.id, b]))
    const rows = []
    for (const item of preview.items) {
      const fields = filter === 'all' ? item.fields : item.fields.filter((f) => f.status === filter)
      if (!fields.length) continue
      const card = byId.get(item.id)
      const meta = [card?.libraryName, card?.formats?.map((f) => String(f).toUpperCase()).join(', ')].filter(Boolean).join(' · ')
      rows.push(el('li', { className: 'bulk-meta-book' },
        el('h3', {}, item.title + ' · #' + item.id),
        meta ? el('p', { className: 'bulk-meta-hint' }, meta) : '',
        el('dl', {}, ...fields.flatMap((f) => [
          el('dt', {}, LABELS[f.key], badge(f)),
          el('dd', { className: `is-${f.status}` },
            f.status === 'change' ? renderDiff(f.before, f.after) : renderValue(f.before),
            f.status === 'locked' ? el('small', {}, 'Locked — keeps its current value.') : ''),
        ]))))
    }
    bookList.replaceChildren(...(rows.length ? rows : [el('li', { className: 'bulk-meta-hint' }, 'No editions in this view.')]))
  }

  function badge(f) {
    if (f.status === 'unchanged') return ''
    const [kind, text] = f.status === 'locked' ? ['locked', 'Locked']
      : loses(f.before, f.after) ? ['losing', 'Removes'] : ['change', 'Change']
    return el('span', { className: `bulk-meta-badge is-${kind}` }, text)
  }

  function renderReport(result) {
    const counts = {}
    for (const item of result.items) counts[item.status] = (counts[item.status] ?? 0) + 1
    reportSummary.textContent = RESULT_ORDER.filter((s) => counts[s]).map((s) => `${counts[s]} ${RESULT[s][0].toLowerCase()}`).join(' · ') || 'No editions were processed.'
    subtitle.textContent = counts.failed || counts.notAttempted || counts.partial || counts.unverified
      ? 'Editions needing attention stay selected. Review them before retrying.'
      : `${plural(result.items.length, 'edition')} processed in the catalog. File updates depend on server settings.`
    const sorted = [...result.items].sort((a, b) => RESULT_ORDER.indexOf(a.status) - RESULT_ORDER.indexOf(b.status))
    reportList.replaceChildren(...sorted.map((item) => {
      const [label, detail] = RESULT[item.status] ?? [item.status, '']
      return el('li', { className: `bulk-meta-result is-${item.status}` },
        el('span', { className: 'bulk-meta-badge' }, label),
        el('span', {}, el('strong', {}, item.title + ' · #' + item.id), detail ? el('small', {}, detail) : ''))
    }))
  }

  function reset() {
    for (const { action, input } of fieldRows.values()) {
      action.value = ''
      input.value = ''
      action.dispatchEvent(new Event('change'))
    }
    bookList.replaceChildren()
    reportList.replaceChildren()
    summaryBody.replaceChildren()
    preview = null
    body = null
    staleApply = false
    show('edit')
  }

  function requestClose() {
    if (!busy) dialog.close()
  }

  filters.addEventListener('change', (event) => renderBooks(event.target.value))
  lossCheck.addEventListener('change', syncPrimary)
  close.addEventListener('click', requestClose)
  cancel.addEventListener('click', requestClose)
  back.addEventListener('click', () => {
    preview = null
    show('edit')
    subtitle.textContent = selectionText()
    heading.focus()
  })
  again.addEventListener('click', loadPreview)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    requestClose()
  })
  dialog.addEventListener('close', () => {
    controller?.abort()
    run++
    setBusy(false)
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy) return
    if (step === 'report') return dialog.close()
    if (step === 'review') {
      if (!primary.disabled) apply()
      return
    }
    const { changes, firstInvalid } = collect()
    if (firstInvalid) {
      message.textContent = 'Fix the highlighted fields first.'
      return firstInvalid.focus()
    }
    if (!Object.keys(changes).length) {
      message.textContent = 'Choose at least one field to change.'
      return fieldRows.get(FIELDS[0].key).action.focus()
    }
    body = { bookIds: books.map((b) => b.id), changes }
    loadPreview()
  })

  function selectionText() {
    const libraries = new Set(books.map((b) => b.libraryName).filter(Boolean))
    return `${plural(books.length, 'edition')} selected${libraries.size > 1 ? ` across ${libraries.size} libraries` : ''}`
  }

  return {
    open(selected, applied) {
      if (dialog.open) return
      books = selected.slice()
      onApplied = applied
      account = state.user?.id
      reset()
      subtitle.textContent = selectionText()
      if (!books.length || books.length > MAX_BOOKS) {
        message.textContent = `Select between 1 and ${MAX_BOOKS} editions.`
        primary.disabled = true
      }
      if (!dialog.isConnected) document.body.append(dialog)
      dialog.showModal()
      fieldRows.get(FIELDS[0].key).action.focus()
    },
    close() {
      if (dialog.open) dialog.close()
      books = []
      onApplied = null
      reset()
    },
  }
}
