import { describeQuery, editQuery } from './smart-query.js'
import { creditRoles } from './comic-credits.js'

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties)
  node.append(...children)
  return node
}

const formatNames = { EPUB: 'EPUB', AUDIOBOOK: 'Audiobooks', PDF: 'PDF', CBX: 'Comics' }
const creditFilters = Object.fromEntries(Object.entries(creditRoles).map(([key, label]) => [key.slice(0, -1).toLowerCase(), label]))
const fields = {
  ...creditFilters,
  tag: 'Tags', author: 'Authors', series: 'Series', genre: 'Genres', narrator: 'Narrators',
  publisher: 'Publishers', language: 'Languages', mood: 'Moods',
}
const rangeFields = {
  publishedYear: { label: 'Year', low: 1, high: 9999 },
  pageCount: { label: 'Pages', low: 1, high: 2147483647 },
  fileSizeKiB: { label: 'Size (MiB)', scale: 1024, low: 0, high: Number.MAX_SAFE_INTEGER },
  ageRating: { label: 'Age rating', low: 0, high: 255 },
}
const maxExcluded = 10
const fold = value => value.trim().toLowerCase()
const singleLine = value => value.replace(/[\r\n\t]+/g, ' ').trim()

function describeCustomField({ name, value, match }) {
  if (!value) return name + ' has any value'
  return name + (match === 'exact' ? ' is “' : ' contains “') + value + '”'
}

function describeRange(key, { min, max }) {
  const { label, scale = 1 } = rangeFields[key]
  if (min != null) min /= scale
  if (max != null) max /= scale
  if (min == null) return label + ' ≤ ' + max
  if (max == null) return label + ' ≥ ' + min
  return label + ' ' + (min === max ? min : min + '–' + max)
}

function filterName(key, name, group) {
  if (key === 'series' && group) return [name, group.label || 'Original series',
    group.libraryId && 'Library ' + group.libraryId].filter(Boolean).join(' · ')
  return Object.hasOwn(creditFilters, key) ? name + ' (' + creditFilters[key].slice(0, -1).toLowerCase() + ')' : name
}

function describeRules(rules, credit) {
  if (rules.queryDefinition) return describeQuery(rules.queryDefinition)
  return [
    rules.contributor && (credit || 'Contributor'),
    formatNames[rules.format],
    ...Object.entries(rules.facets ?? {}).map(([key, name]) => filterName(key, name, rules.seriesGroup)),
    ...(rules.tags ?? []),
    ...Object.entries(rules.exclude ?? {}).flatMap(([key, names]) => names.map(name => 'not ' + filterName(key, name))),
    ...Object.entries(rules.ranges ?? {}).map(([key, range]) => describeRange(key, range)),
    rules.customField && describeCustomField(rules.customField),
  ].filter(Boolean).join(' · ')
}

export function smartShelves({ apiJson, api, jsonBody, state, loadLibrary, toast, parseHash }) {
  const controls = document.querySelector('#scope-controls')
  const links = document.querySelector('#scope-links')
  const popup = element('details', { className: 'tag-picker' })
  const field = element('select')
  field.setAttribute('aria-label', 'Filter by')
  const credits = element('optgroup', { label: 'Contributor credits' })
  for (const [key, label] of Object.entries(fields)) {
    const group = Object.hasOwn(creditFilters, key) ? credits : field
    group.append(new Option(label, key))
  }
  const order = element('select', { className: 'catalog-order' })
  order.setAttribute('aria-label', 'Sort books')
  for (const [value, label] of Object.entries({
    '': 'Default order', '-addedOn': 'Recently added', title: 'Title A–Z', '-title': 'Title Z–A',
    authorName: 'Author', '-authorName': 'Author Z–A', seriesName: 'Series order', '-seriesName': 'Series Z–A',
    publishedDate: 'Oldest release', '-publishedDate': 'Newest release', '-pageCount': 'Most pages', pageCount: 'Fewest pages',
    addedOn: 'Earliest added', narrator: 'Narrator', '-narrator': 'Narrator Z–A',
    publisher: 'Publisher', '-publisher': 'Publisher Z–A', language: 'Language', '-language': 'Language Z–A',
  })) order.add(new Option(label, value))
  order.onchange = () => {
    state.library.order = order.value
    state.library.page = 0
    loadLibrary()
  }
  const search = element('input', { type: 'search', maxLength: 100, placeholder: 'Search tags' })
  search.setAttribute('aria-label', 'Search tags')
  const results = element('div', { className: 'tag-results' })
  results.setAttribute('aria-live', 'polite')
  const summary = element('summary', { textContent: 'Tags & filters' })

  const modes = element('div', { className: 'filter-modes' })
  modes.setAttribute('role', 'radiogroup')
  modes.setAttribute('aria-label', 'Filter mode')
  const modeLabel = {}
  for (const mode of ['Include', 'Exclude', 'Ranges', 'Custom']) {
    const radio = element('input', { type: 'radio', name: 'filter-mode', checked: mode === 'Include', value: mode })
    modeLabel[mode] = element('span', { textContent: mode })
    modes.append(element('label', {}, radio, modeLabel[mode]))
  }

  const rangeInputs = {}
  const rangeStatus = element('p', { className: 'scope-feedback' })
  rangeStatus.setAttribute('role', 'status')
  const rangeForm = element('form', { className: 'range-form', noValidate: true })
  for (const [key, { label, low, high, scale }] of Object.entries(rangeFields)) {
    const input = bound => {
      const node = element('input', { type: 'text', inputMode: scale ? 'decimal' : 'numeric', autocomplete: 'off', maxLength: scale ? 24 : 16, placeholder: bound })
      node.setAttribute('aria-label', label + ' ' + bound.toLowerCase())
      node.title = scale ? '1 MiB = 1,024 KiB' : 'Whole number, ' + low.toLocaleString() + ' to ' + high.toLocaleString()
      return node
    }
    rangeInputs[key] = { min: input('Min'), max: input('Max') }
    rangeForm.append(element('div', { className: 'range-row' },
      element('span', { textContent: label }), rangeInputs[key].min, rangeInputs[key].max))
  }
  const clearRanges = element('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Clear ranges' })
  rangeForm.append(rangeStatus, element('div', { className: 'range-actions' },
    element('button', { type: 'submit', className: 'btn btn-ghost btn-small', textContent: 'Apply ranges' }), clearRanges))
  const customName = element('input', { type: 'text', maxLength: 64, autocomplete: 'off', spellcheck: false, required: true })
  const customMatch = element('select')
  customMatch.add(new Option('Contains', 'contains'))
  customMatch.add(new Option('Is exactly', 'exact'))
  const customValue = element('input', { type: 'text', maxLength: 500, autocomplete: 'off', spellcheck: false })
  const customStatus = element('p', { className: 'scope-feedback', id: 'custom-field-filter-status' })
  customStatus.setAttribute('role', 'status')
  const clearCustom = element('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Clear field' })
  const customForm = element('form', { className: 'custom-field-filter', noValidate: true },
    element('label', {}, 'Field name', customName),
    element('label', {}, 'Match', customMatch),
    element('label', {}, 'Value', customValue),
    element('p', { className: 'custom-field-filter-hint', textContent: 'Leave the value empty to find editions with any value for this field.' }),
    customStatus,
    element('div', { className: 'range-actions' },
      element('button', { type: 'submit', className: 'btn btn-ghost btn-small', textContent: 'Apply field' }), clearCustom))
  const valuesPanel = element('div', {}, field, search, results)
  rangeForm.hidden = true
  customForm.hidden = true
  modes.onchange = () => {
    clearTimeout(timer)
    const mode = modes.querySelector(':checked').value
    rangeForm.hidden = mode !== 'Ranges'
    customForm.hidden = mode !== 'Custom'
    valuesPanel.hidden = !rangeForm.hidden || !customForm.hidden
    syncRanges()
    syncCustom()
    suggest()
  }
  popup.append(summary, element('div', { className: 'filter-panel' }, modes, valuesPanel, rangeForm, customForm))
  popup.onkeydown = event => {
    if (event.key === 'Escape') {
      popup.open = false
      summary.focus()
    }
  }
  document.addEventListener('pointerdown', event => {
    if (popup.open && !popup.contains(event.target)) popup.open = false
  })
  const selectedTags = element('div', { className: 'selected-tags' })
  const saveShelf = element('button', {
    className: 'btn btn-ghost btn-small',
    textContent: 'Save smart shelf',
  })
  let timer
  let tagRequest = 0
  let drawerRequest = 0
  let activeScope
  let activeDialog
  let editing

  const excludedCount = () => Object.values(state.library.exclude).flat().length
  const isExcluded = (key, name) => (state.library.exclude[key] ?? []).some(value => fold(value) === fold(name))
  const isIncluded = (key, name) =>
    key === 'tag'
      ? state.library.tags.some(tag => fold(tag) === fold(name))
      : state.library.facets[key] != null && fold(state.library.facets[key]) === fold(name)

  function refresh() {
    state.library.page = 0
    loadLibrary()
  }

  function syncRanges() {
    const current = state.library.ranges
    for (const [key, inputs] of Object.entries(rangeInputs))
      for (const bound of ['min', 'max']) {
        const value = current[key]?.[bound]
        inputs[bound].value = value == null ? '' : value / (rangeFields[key].scale ?? 1)
        inputs[bound].removeAttribute('aria-invalid')
      }
    rangeStatus.textContent = ''
    const count = Object.keys(current).length
    modeLabel.Ranges.textContent = 'Ranges' + (count ? ' (' + count + ')' : '')
    clearRanges.disabled = !count
  }

  function syncCustom() {
    const { name = '', value = '', match = 'contains' } = state.library.customField ?? {}
    customName.value = name
    customValue.value = value
    customMatch.value = match
    for (const input of [customName, customValue]) input.removeAttribute('aria-invalid')
    customStatus.textContent = ''
    modeLabel.Custom.textContent = 'Custom' + (state.library.customField ? ' (1)' : '')
    clearCustom.disabled = !state.library.customField
  }

  function setCustomField(next) {
    state.library.customField = next
    syncCustom()
    popup.open = false
    summary.focus()
    refresh()
  }

  function stopEditing() {
    if (!editing) return
    Object.assign(state.library, editing.previous, { page: 0 })
    editing = undefined
    activeScope = undefined
    popup.open = false
    syncRanges()
    syncCustom()
  }

  function startEditing(shelf) {
    const { tags, facets, format, exclude, ranges: previousRanges, customField } = state.library
    const { contributor, seriesGroup } = state.library
    editing = { shelf, previous: { contributor, seriesGroup, tags, facets, format, exclude, ranges: previousRanges, customField } }
    state.library.seriesGroup = shelf.rules.seriesGroup
    state.library.contributor = shelf.rules.contributor
    state.library.tags = [...(shelf.rules.tags ?? [])]
    state.library.facets = { ...shelf.rules.facets }
    state.library.format = shelf.rules.format || ''
    state.library.exclude = shelf.rules.exclude ?? {}
    state.library.ranges = shelf.rules.ranges ?? {}
    state.library.customField = shelf.rules.customField && { ...shelf.rules.customField }
    syncRanges()
    syncCustom()
    refresh()
  }

  function setExcluded(key, name, add) {
    const exclude = { ...state.library.exclude }
    const values = (exclude[key] ?? []).filter(value => fold(value) !== fold(name))
    if (add) values.push(name.trim())
    if (values.length) exclude[key] = values
    else delete exclude[key]
    state.library.exclude = exclude
  }

  function setIncluded(key, name, add) {
    if (key === 'series' && (add || isIncluded(key, name))) state.library.seriesGroup = undefined
    if (key === 'tag') {
      const tags = state.library.tags.filter(tag => fold(tag) !== fold(name))
      state.library.tags = add ? [...tags, name] : tags
    } else if (add) state.library.facets = { ...state.library.facets, [key]: name }
    else if (isIncluded(key, name)) {
      const { [key]: _, ...facets } = state.library.facets
      state.library.facets = facets
    }
  }

  function changeFilter(key, name, { exclude = false, remove = false } = {}) {
    const [target, other] = exclude ? [setExcluded, setIncluded] : [setIncluded, setExcluded]
    target(key, name, !remove)
    if (!remove) other(key, name, false)
    refresh()
  }

  function clearFilters() {
    state.library.seriesGroup = undefined
    state.library.contributor = undefined
    state.library.tags = []
    state.library.format = ''
    state.library.facets = {}
    state.library.exclude = {}
    state.library.ranges = {}
    state.library.customField = undefined
    syncRanges()
    syncCustom()
    refresh()
  }

  function currentRules() {
    const { tags, format, facets, customField } = state.library
    const exclude = state.library.exclude
    const range = state.library.ranges
    return {
      ...(state.library.seriesGroup && { seriesGroup: state.library.seriesGroup }),
      ...(state.library.contributor && { contributor: state.library.contributor }),
      ...(tags.length && { tags: [...tags] }),
      ...(format && { format }),
      ...(Object.keys(facets).length && { facets: { ...facets } }),
      ...(Object.keys(exclude).length && { exclude }),
      ...(Object.keys(range).length && { ranges: range }),
      ...(customField && { customField: { ...customField } }),
    }
  }

  async function suggest(page = 0) {
    const request = ++tagRequest
    const user = state.user
    const { folder, scope, collection, format, query, tags, facets } = state.library
    if (!user || (scope && !editing) || !popup.open || valuesPanel.hidden) return
    const key = field.value
    const label = fields[key].toLowerCase()
    const exclude = modes.querySelector('[value="Exclude"]').checked
    const params = new URLSearchParams({ search: search.value.trim(), page })
    const group = state.library.seriesGroup
    if (group && key !== 'series') {
      params.set('seriesLabel', group.label)
      if (group.libraryId) params.set('seriesLibrary', group.libraryId)
    }
    const person = state.library.contributor
    if (person) {
      params.set('contributor', person.id)
      if (person.role) params.set('creditRole', person.role)
      if (person.libraryId) params.set('creditLibrary', person.libraryId)
    }
    if (folder) params.set('library', folder)
    if (collection) params.set('collection', collection)
    if (format) params.set('format', format)
    if (query) params.set('q', query)
    for (const name of tags) params.append('tags', name)
    for (const [name, value] of Object.entries(facets)) if (name !== key) params.set(name, value)
    for (const [name, values] of Object.entries(state.library.exclude))
      for (const value of values) params.append('exclude.' + name, value)
    for (const [name, range] of Object.entries(state.library.ranges))
      for (const [bound, value] of Object.entries(range)) params.set(bound + '.' + name, value)
    try {
      const data = await apiJson('/books/facets/' + key + '?' + params)
      if (request !== tagRequest || user !== state.user || !popup.open) return
      const full = exclude ? excludedCount() >= maxExcluded : key === 'tag' && tags.length >= 10
      const options = data.items.map(({ name, bookCount }) => {
        const chosen = exclude ? isExcluded(key, name) : isIncluded(key, name)
        const choice = element(
          'button',
          { type: 'button', className: 'tag-choice', disabled: chosen || full },
          element('span', { textContent: name }),
          element('span', { textContent: String(bookCount) }),
        )
        if (exclude) choice.setAttribute('aria-label', 'Exclude ' + name + ', ' + bookCount + ' books')
        choice.onclick = () => {
          if (request !== tagRequest || user !== state.user) return
          if (key !== 'tag' && !exclude) popup.open = false
          changeFilter(key, name, { exclude })
          if (popup.open) search.focus()
          else summary.focus()
        }
        return choice
      })
      if (full) options.unshift(element('p', { textContent: exclude ? 'Up to 10 exclusions.' : 'Up to 10 tags.' }))
      if (!data.items.length) options.push(element('p', { textContent: 'No matching ' + label + '.' }))
      if (page > 0)
        options.push(element('button', { type: 'button', textContent: 'Previous ' + label, onclick: () => suggest(page - 1) }))
      if (data.hasMore)
        options.push(element('button', { type: 'button', textContent: 'More ' + label, onclick: () => suggest(page + 1) }))
      results.replaceChildren(...options)
      results.scrollTop = 0
    } catch {
      if (request === tagRequest && user === state.user) results.textContent = 'Could not load ' + label + '.'
    }
  }

  function rangeError(input, message) {
    input.setAttribute('aria-invalid', 'true')
    rangeStatus.textContent = message
    input.focus()
  }

  rangeForm.onsubmit = event => {
    event.preventDefault()
    for (const inputs of Object.values(rangeInputs))
      for (const input of Object.values(inputs)) input.removeAttribute('aria-invalid')
    const next = {}
    for (const [key, { label, low, high, scale }] of Object.entries(rangeFields)) {
      const range = {}
      for (const bound of ['min', 'max']) {
        const raw = rangeInputs[key][bound].value.trim()
        if (!raw) continue
        let value
        if (scale) {
          const size = Number(raw) * scale
          value = bound === 'min' ? Math.ceil(size) : Math.floor(size)
          if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw) || !Number.isSafeInteger(value))
            return rangeError(rangeInputs[key][bound], 'Enter a size in MiB, such as 2.5.')
        } else {
          value = Number(raw)
          if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value < low || value > high)
            return rangeError(rangeInputs[key][bound], label + ' needs a whole number from ' + low.toLocaleString() + ' to ' + high.toLocaleString() + '.')
        }
        range[bound] = value
      }
      if (range.min > range.max) return rangeError(rangeInputs[key].min, scale ? 'Choose a range that includes at least one whole KiB.' : label + ' minimum is above its maximum.')
      if (Object.keys(range).length) next[key] = range
    }
    state.library.ranges = next
    popup.open = false
    summary.focus()
    syncRanges()
    refresh()
  }
  clearRanges.onclick = () => {
    state.library.ranges = {}
    syncRanges()
    popup.open = false
    summary.focus()
    refresh()
  }

  customForm.oninput = () => {
    for (const input of [customName, customValue]) input.removeAttribute('aria-invalid')
    customStatus.textContent = ''
  }
  customForm.onsubmit = event => {
    event.preventDefault()
    for (const input of [customName, customValue]) input.removeAttribute('aria-invalid')
    const name = singleLine(customName.value)
    const value = singleLine(customValue.value)
    const match = customMatch.value
    const invalid = (input, message) => {
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-describedby', customStatus.id)
      customStatus.textContent = message
      input.focus()
    }
    if (!name) return invalid(customName, 'Enter a field name.')
    if (!value && match === 'exact') return invalid(customValue, 'Enter a value to match exactly, or choose Contains to match any value.')
    setCustomField({ name, value, match })
  }
  clearCustom.onclick = () => setCustomField(undefined)

  field.onchange = () => {
    clearTimeout(timer)
    search.value = ''
    search.placeholder = 'Search ' + fields[field.value].toLowerCase()
    search.setAttribute('aria-label', search.placeholder)
    results.replaceChildren()
    suggest()
    search.focus()
  }
  search.oninput = () => {
    clearTimeout(timer)
    tagRequest++
    timer = setTimeout(suggest, 200)
  }
  summary.onclick = () => {
    if (popup.open) return
    syncRanges()
    syncCustom()
  }
  popup.ontoggle = () => {
    if (!popup.open) return
    if (!popup.contains(document.activeElement) || document.activeElement === summary) {
      if (!rangeForm.hidden) rangeInputs.publishedYear.min.focus()
      else if (!customForm.hidden) customName.focus()
      else search.focus()
    }
    suggest()
  }

  function closeDialog() {
    activeDialog?.close()
    activeDialog = null
  }

  function saveContributor(contributor, name, scope) {
    edit(null, false, { rules: { contributor }, name: name.slice(0, 100), credit: name + ' · ' + scope })
  }

  function saveSeries(name, rules) {
    edit(null, false, { name: name.slice(0, 100), rules })
  }

  function edit(shelf, updateRules = false, preset) {
    if (activeDialog?.open) return
    const user = state.user
    const rules = preset?.rules ?? (shelf && !updateRules ? shelf.rules : currentRules())
    const name = element('input', { type: 'text', maxLength: 100, value: preset?.name ?? shelf?.name ?? '', required: true })
    const heading = element('h2', { textContent: updateRules ? 'Update smart shelf' : shelf ? 'Rename smart shelf' : 'Save smart shelf' })
    const status = element('p', { className: 'scope-feedback' })
    status.setAttribute('role', 'status')
    const cancel = element('button', {
      type: 'button',
      className: 'btn btn-ghost',
      textContent: 'Cancel',
      onclick: closeDialog,
    })
    const submit = element('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Save' })
    const summary = describeRules(rules, preset?.credit ?? shelf?.credit)
    const form = element(
      'form',
      {},
      heading,
      element('p', { textContent: summary }),
      ...(updateRules ? [element('p', { textContent: 'Devices syncing this shelf will receive the new selection at their next sync.' })] : []),
      element('label', {}, 'Shelf name', name),
      status,
      cancel,
      submit,
    )
    form.onsubmit = async (event) => {
      event.preventDefault()
      submit.disabled = true
      try {
        const result = await apiJson('/smart-scopes' + (shelf ? '/' + shelf.id : ''), {
          method: shelf ? 'PATCH' : 'POST',
          ...jsonBody({ name: name.value, revision: shelf?.revision, rules: !shelf || updateRules ? rules : undefined }),
        })
        if (user !== state.user) return
        closeDialog()
        if (shelf) {
          stopEditing()
          activeScope = undefined
          loadLibrary()
        } else location.hash = '#/scope/' + result.id
      } catch {
        status.textContent = 'Could not save the shelf. Reopen it and try again.'
      } finally {
        submit.disabled = false
      }
    }
    const dialog = element('dialog', { className: 'scope-dialog' }, form)
    activeDialog = dialog
    dialog.onclose = () => {
      if (activeDialog === dialog) activeDialog = null
      dialog.remove()
    }
    document.body.append(dialog)
    dialog.showModal()
    name.focus()
  }

  saveShelf.onclick = () => edit(editing?.shelf, !!editing)
  const cancelEdit = element('button', {
    className: 'btn btn-ghost btn-small',
    textContent: 'Cancel edit',
    onclick: () => {
      stopEditing()
      loadLibrary()
    },
  })

  function advanced(shelf) {
    const user = state.user
    activeDialog = editQuery(shelf, { apiJson, jsonBody, toast, onSaved(result) {
      if (state.user !== user) return
      activeScope = undefined
      if (parseHash().scope === String(result.id)) loadLibrary()
      else location.hash = '#/scope/' + result.id
    } })
  }

  async function showScope(id) {
    const user = state.user
    const isCurrent = () => user === state.user && parseHash().scope === id
    try {
      const shelf = await apiJson('/smart-scopes/' + id)
      if (!isCurrent()) return
      const person = shelf.rules.contributor
      if (person) {
        const { id, ...filters } = person
        try {
          const data = await apiJson('/enve/contributors/' + id + '?' + new URLSearchParams({ ...filters, size: 1 }))
          shelf.credit = [data.name, data.label, person.role && data.roles[person.role],
            person.libraryId && data.items[0]?.libraryName].filter(Boolean).join(' · ')
        } catch {
          shelf.credit = 'Contributor unavailable'
        }
        if (!isCurrent()) return
      }
      const summary = describeRules(shelf.rules, shelf.credit)
      controls.replaceChildren(
        element('span', { className: 'scope-rule-summary', textContent: summary }),
        order,
        element('button', {
          className: 'btn btn-ghost btn-small',
          textContent: 'Edit filters',
          onclick: () => shelf.rules.queryDefinition ? advanced(shelf) : startEditing(shelf),
        }),
        element('button', {
          className: 'btn btn-ghost btn-small',
          textContent: 'Rename shelf',
          onclick: () => edit(shelf),
        }),
        element('button', {
          className: 'btn btn-ghost btn-small',
          textContent: 'Delete shelf',
          onclick: async () => {
            if (!confirm('Delete “' + shelf.name + '”? Its books will stay in your library.')) return
            try {
              const response = await api('/smart-scopes/' + id, { method: 'DELETE' })
              if (!response.ok) throw new Error('Delete failed')
              if (isCurrent()) location.hash = '#/library'
            } catch {
              if (isCurrent()) toast('Could not delete the shelf.')
            }
          },
        }),
      )
    } catch {
      if (isCurrent()) controls.textContent = 'Smart shelf unavailable.'
    }
  }

  function chip(text, title, onclick, className = '') {
    const remove = element('button', {
      type: 'button',
      className: 'btn btn-ghost btn-small ' + className,
      textContent: text + ' ×',
      title,
      onclick,
    })
    remove.setAttribute('aria-label', 'Remove ' + text)
    return remove
  }

  function render() {
    if (state.user?.standalone && !credits.parentNode) field.append(credits)
    else if (!state.user?.standalone) credits.remove()
    const { scope, tags, format, folder, collection, facets } = state.library
    order.value = state.library.order || ''
    if (scope && !editing) {
      popup.open = false
      if (activeScope !== scope) {
        activeScope = scope
        controls.replaceChildren()
        showScope(scope)
      }
      return
    }
    activeScope = undefined
    if (!controls.contains(popup)) controls.replaceChildren(popup, order, selectedTags, saveShelf, cancelEdit)
    cancelEdit.hidden = !editing
    saveShelf.textContent = editing ? 'Update shelf' : 'Save smart shelf'
    if (!rangeForm.contains(document.activeElement)) syncRanges()
    if (!customForm.contains(document.activeElement)) syncCustom()
    const chips = [
      ...(state.library.contributor ? [chip(editing.shelf.credit, 'Contributor', () => {
        state.library.contributor = undefined
        refresh()
      })] : []),
      ...Object.entries(facets).map(([key, name]) => chip(filterName(key, name, state.library.seriesGroup), fields[key], () => changeFilter(key, name, { remove: true }))),
      ...tags.map(name => chip(name, fields.tag, () => changeFilter('tag', name, { remove: true }))),
      ...Object.entries(state.library.exclude).flatMap(([key, values]) =>
        values.map(name =>
          chip('Not ' + filterName(key, name), 'Excluded from ' + fields[key].toLowerCase(),
            () => changeFilter(key, name, { exclude: true, remove: true }), 'chip-excluded'),
        ),
      ),
      ...Object.entries(state.library.ranges).map(([key, range]) =>
        chip(describeRange(key, range), 'Number range', () => {
          const { [key]: _, ...rest } = state.library.ranges
          state.library.ranges = rest
          refresh()
        }),
      ),
      ...(state.library.customField
        ? [chip(describeCustomField(state.library.customField), 'Custom field', () => {
          state.library.customField = undefined
          syncCustom()
          refresh()
        })]
        : []),
    ]
    if (chips.length > 1 || (format && chips.length))
      chips.push(element('button', { type: 'button', className: 'btn btn-ghost btn-small chip-clear', textContent: 'Clear filters', onclick: clearFilters }))
    const focus = [...selectedTags.children].indexOf(document.activeElement)
    selectedTags.replaceChildren(...chips)
    if (focus >= 0) (chips[focus] ?? chips.at(-1) ?? summary).focus()
    saveShelf.hidden = !!(folder || collection) || (!chips.length && !format)
    suggest()
    return editing?.shelf
  }

  async function renderDrawer() {
    const user = state.user
    const request = ++drawerRequest
    links.replaceChildren()
    try {
      const shelves = await apiJson('/smart-scopes')
      if (request !== drawerRequest || user !== state.user || (!shelves.length && !user.standalone)) return
      links.append(element('h3', { textContent: 'Smart shelves' }))
      if (user.standalone) links.append(element('button', {
        className: 'btn btn-ghost btn-small', textContent: 'New smart shelf',
        onclick: () => {
          document.querySelector('#drawer').close()
          advanced({ rules: { queryDefinition: { groups: [{ match: 'all', rules: [{ field: 'title', op: 'contains', value: '' }] }] } } })
        },
      }))
      for (const shelf of shelves)
        links.append(
          element('a', {
            href: '#/scope/' + shelf.id,
            textContent: shelf.name,
            onclick: () => document.querySelector('#drawer').close(),
          }),
        )
    } catch {
      if (request === drawerRequest && user === state.user)
        links.textContent = 'Smart shelves could not be loaded.'
    }
  }

  function reset() {
    stopEditing()
    clearTimeout(timer)
    tagRequest++
    drawerRequest++
    activeScope = undefined
    popup.open = false
    modes.querySelector('[value="Include"]').checked = true
    rangeForm.hidden = true
    customForm.hidden = true
    valuesPanel.hidden = false
    search.value = ''
    field.value = 'tag'
    search.placeholder = 'Search tags'
    search.setAttribute('aria-label', search.placeholder)
    results.replaceChildren()
    controls.replaceChildren()
    links.replaceChildren()
    closeDialog()
  }

  return { render, renderDrawer, reset, stopEditing, saveContributor, saveSeries }
}
