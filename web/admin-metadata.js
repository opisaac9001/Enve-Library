import { adminMetadataJobs, fieldName, providerFit, providerLabels } from './admin-metadata-jobs.js'
import { adminMetadataSchedule } from './admin-metadata-schedule.js'
import { adminMetadataWriteback } from './admin-metadata-writeback.js'

const settingLabels = { domain: 'Store region', language: 'Language code', country: 'Country code', preferRomaji: 'Prefer romaji' }
const coverModes = { off: 'Leave covers unchanged', missing: 'Add covers to books without one', replace: 'Add or replace covers' }
const audibleRegions = { com: 'United States', 'co.uk': 'United Kingdom', de: 'Germany', fr: 'France', it: 'Italy', es: 'Spain',
  ca: 'Canada', 'com.au': 'Australia', 'co.jp': 'Japan', in: 'India' }

export function adminMetadata({ $, call, status }) {
  const base = '/enve/admin/metadata'
  const providerForm = $('#admin-metadata-provider-form')
  const orderForm = $('#admin-metadata-order-form')
  const provider = $('#admin-metadata-provider')
  const enabled = $('#admin-metadata-enabled')
  const options = $('#admin-metadata-settings')
  const secret = $('#admin-metadata-secret')
  const forget = $('#admin-metadata-remove-secret')
  const field = $('#admin-metadata-field')
  const order = $('#admin-metadata-order')
  const library = $('#admin-metadata-library')
  const libraryOptions = $('#admin-metadata-library-options')
  const inherit = $('#admin-metadata-inherit')
  const scopeNotice = $('#admin-metadata-inheritance')
  const replaceMode = $('#admin-metadata-replace')
  const fieldEnabled = $('#admin-metadata-field-enabled')
  const refreshCovers = $('#admin-metadata-covers')
  const mergeCategories = $('#admin-metadata-merge')
  const reviewBeforeApply = $('#admin-metadata-review')
  const replaceLabels = Object.fromEntries([...replaceMode.options].map(({ value, text }) => [value, text]))
  const disclosure = document.createElement('p')
  disclosure.textContent = 'Lookups share titles, authors, ISBNs or edition IDs with enabled providers. Field priorities control which providers each library uses.'
  providerForm.querySelector('h3').after(disclosure)
  const fit = document.createElement('p')
  fit.id = 'admin-metadata-provider-fit'
  provider.after(fit)
  provider.setAttribute('aria-describedby', fit.id)
  const setup = document.createElement('p')
  setup.id = 'admin-metadata-provider-setup'
  enabled.closest('label').after(setup)
  const autoMatch = document.createElement('input')
  autoMatch.type = 'checkbox'
  const autoMatchLabel = document.createElement('label')
  autoMatchLabel.append(autoMatch, ' Match newly scanned or uploaded books')
  const includeRatings = document.createElement('input')
  includeRatings.type = 'checkbox'
  const ratingsLabel = document.createElement('label')
  ratingsLabel.append(includeRatings, ' Include public ratings from matched providers during refreshes')
  const coverSearch = document.createElement('input')
  coverSearch.type = 'checkbox'
  const coverSearchLabel = document.createElement('label')
  coverSearchLabel.append(coverSearch, ' Let editors search for covers when Open Library is enabled')
  const chapterSearch = document.createElement('input')
  chapterSearch.type = 'checkbox'
  const chapterSearchLabel = document.createElement('label')
  chapterSearchLabel.append(chapterSearch, ' Let editors look up chapters on Audnexus using an audiobook ASIN and region')
  reviewBeforeApply.closest('label').before(autoMatchLabel, ratingsLabel, coverSearchLabel, chapterSearchLabel)
  const reviewHint = document.createElement('p')
  reviewHint.id = 'admin-metadata-review-hint'
  const coverPolicy = document.createElement('fieldset')
  coverPolicy.id = 'admin-metadata-cover-policy'
  const coverLegend = document.createElement('legend')
  coverLegend.textContent = 'Covers'
  const coverModeRow = document.createElement('div')
  coverModeRow.className = 'admin-grid'
  const coverModeLabel = document.createElement('label')
  coverModeLabel.htmlFor = 'admin-metadata-cover-mode'
  coverModeLabel.textContent = 'Cover refresh'
  const coverMode = document.createElement('select')
  coverMode.id = 'admin-metadata-cover-mode'
  coverMode.append(...Object.entries(coverModes).map(([value, text]) => new Option(text, value)))
  coverModeRow.append(coverModeLabel, coverMode)
  const coverHint = document.createElement('p')
  coverHint.id = 'admin-metadata-cover-hint'
  coverMode.setAttribute('aria-describedby', coverHint.id)
  const coverSources = document.createElement('fieldset')
  coverSources.id = 'admin-metadata-cover-sources'
  const coverSourcesLegend = document.createElement('legend')
  coverSourcesLegend.textContent = 'Cover sources, in priority order'
  const coverList = document.createElement('ol')
  coverSources.append(coverSourcesLegend, coverList)
  coverPolicy.append(coverLegend, coverModeRow, coverHint, coverSources)
  libraryOptions.append(reviewHint, coverPolicy)
  let state
  let libraryState
  let signal
  let saving = false
  let scopeRequest = 0
  let scope = ''
  let displayedField
  let draftOrder = {}
  let draftEnabled = {}
  const jobs = adminMetadataJobs({ $, call, policy: () => libraryState, unsaved: dirty })
  const schedule = adminMetadataSchedule({ $, call, unsaved: dirty, openJob: jobs.openJob, reloadPolicy: () => reload(signal) })
  const writeback = adminMetadataWriteback({ $, call })

  function providerName(id, priority) {
    const row = state.providers.find((item) => item.id === id)
    const notes = [
      priority && state.standalone && providerFit[id]?.tag,
      row?.configured === false ? 'not configured' : row && !row.enabled && 'off',
    ].filter(Boolean)
    return (row?.label ?? providerLabels[id] ?? id) + (notes.length ? ` (${notes.join(', ')})` : '')
  }

  function setupText(row) {
    if (row.configured === undefined) return ''
    if (row.id !== 'GoogleBooks') return row.configured ? 'Configured on the server.' : 'Not configured on the server.'
    if (row.configured) return 'Configured. Enve reads the API key from the server key file.'
    return 'Set ENVE_GOOGLE_BOOKS_KEY_FILE to the path of your API key file and restart Enve.' +
      (row.enabled ? ' It is saved as enabled but can’t be used until the key file is available. Turn it off and save to remove it from use.' : '')
  }

  function renderProviders() {
    const chosen = provider.value
    provider.replaceChildren(...state.choices.providers.map((id) => new Option(providerName(id), id)))
    if (state.choices.providers.includes(chosen)) provider.value = chosen
    disclosure.hidden = !state.standalone
    showProvider()
  }

  function showProvider() {
    const row = state.providers.find(({ id }) => id === provider.value)
    enabled.checked = row.enabled
    enabled.disabled = Boolean(row.plugin) || (row.configured === false && !row.enabled)
    fit.textContent = state.standalone ? providerFit[row.id]?.summary ?? '' : ''
    fit.hidden = !fit.textContent
    setup.textContent = setupText(row)
    setup.hidden = !setup.textContent
    if (setup.hidden) enabled.removeAttribute('aria-describedby')
    else enabled.setAttribute('aria-describedby', setup.id)
    options.replaceChildren()
    if (row.plugin) {
      const note = document.createElement('p')
      note.textContent = 'This plugin is turned on or off in Plugins. Its priority is set under Provider order.'
      options.append(note)
    }
    for (const [key, kind] of Object.entries(state.choices.settings[row.id] ?? {})) {
      const label = document.createElement('label')
      const input = document.createElement(Array.isArray(kind) ? 'select' : 'input')
      input.name = key
      input.setAttribute('aria-label', settingLabels[key])
      const regions = state.standalone && row.id === 'Audible' && key === 'domain'
      if (Array.isArray(kind)) input.append(...kind.map((value) =>
        new Option(regions ? `${audibleRegions[value] ?? value} · audible.${value}` : value, value)))
      else if (kind === 'boolean') input.type = 'checkbox'
      else {
        input.type = 'text'
        input.maxLength = 2
      }
      if (kind === 'boolean') input.checked = row.settings[key]
      else input.value = row.settings[key] ?? ''
      label.append(settingLabels[key], input)
      options.append(label)
      if (regions) {
        const hint = document.createElement('p')
        hint.id = 'admin-metadata-region-hint'
        hint.textContent = 'Choose the store where you bought your audiobooks. ASINs can vary by region.'
        input.setAttribute('aria-describedby', hint.id)
        options.append(hint)
      }
    }
    $('#admin-metadata-auth').hidden = !row.credential
    $('#admin-metadata-auth-state').textContent = row.credential?.hasCredential
      ? 'Credential stored' : row.credential?.required ? 'A credential is required for this provider' : 'No credential stored'
    secret.value = ''
    secret.disabled = false
    forget.checked = false
    forget.disabled = !row.credential?.hasCredential
    renderBusy()
  }

  function savedOrder() {
    return scope ? libraryState?.settings : state
  }

  function showOrder() {
    order.replaceChildren()
    displayedField = field.value
    const current = draftOrder[displayedField] ?? savedOrder()?.fieldOrder[displayedField] ?? []
    for (let index = 0; index < state.choices.maxPerField; index++) {
      const label = document.createElement('label')
      const select = document.createElement('select')
      select.setAttribute('aria-label', 'Priority ' + (index + 1))
      select.append(new Option('No provider', ''), ...state.choices.providers.map((id) => {
        const option = new Option(providerName(id, true), id)
        option.disabled = id !== current[index] && state.providers.find((row) => row.id === id)?.configured === false
        return option
      }))
      select.value = current[index] ?? ''
      label.append('Priority ' + (index + 1), select)
      order.append(label)
    }
    fieldEnabled.checked = draftEnabled[displayedField] ?? libraryState?.settings.enabledFields[displayedField] ?? true
  }

  function readField() {
    const source = savedOrder()
    if (!source || !displayedField) return
    const selected = [...order.querySelectorAll('select')].map((select) => select.value).filter(Boolean)
    const saved = source.fieldOrder[displayedField] ?? []
    if (saved.length === selected.length && saved.every((id, index) => id === selected[index])) delete draftOrder[displayedField]
    else draftOrder[displayedField] = selected
    if (libraryState) {
      if (fieldEnabled.checked === libraryState.settings.enabledFields[displayedField]) delete draftEnabled[displayedField]
      else draftEnabled[displayedField] = fieldEnabled.checked
    }
  }

  function dirty() {
    if (!state) return false
    readField()
    if (Object.keys(draftOrder).length || Object.keys(draftEnabled).length) return true
    const saved = libraryState?.settings
    return Boolean(saved) && (replaceMode.value !== saved.replaceMode || mergeCategories.checked !== saved.mergeCategories ||
      reviewBeforeApply.checked !== saved.reviewBeforeApply ||
      (libraryState.standalone
        ? includeRatings.checked !== Boolean(saved.includeRatings) || autoMatch.checked !== saved.autoMatch || coverSearch.checked !== saved.allowCoverSearch ||
          chapterSearch.checked !== Boolean(saved.allowChapterSearch) || coversChanged()
        : refreshCovers.checked !== saved.refreshCovers))
  }

  function coverSelection() {
    return [...coverList.querySelectorAll('input:checked')].map(({ value }) => value)
  }

  function coversChanged() {
    const { settings, choices } = libraryState
    const saved = settings.coverOrder.filter((id) => choices.coverProviders.includes(id))
    const selected = coverSelection()
    return coverMode.value !== settings.coverMode || selected.length !== saved.length || selected.some((id, index) => id !== saved[index])
  }

  function showCovers() {
    const { settings, choices, providers } = libraryState
    const available = choices.coverProviders
    const ids = [...settings.coverOrder.filter((id) => available.includes(id)), ...available.filter((id) => !settings.coverOrder.includes(id))]
    coverMode.value = settings.coverMode
    coverMode.disabled = !available.length && settings.coverMode === 'off'
    for (const option of coverMode.options) option.disabled = !available.length && option.value !== 'off'
    coverList.replaceChildren(...ids.map((id) => {
      const row = document.createElement('li')
      row.dataset.id = id
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.value = id
      input.checked = settings.coverOrder.includes(id)
      const text = document.createElement('span')
      const name = document.createElement('strong')
      name.textContent = providers.find((item) => item.id === id)?.label ?? providerLabels[id] ?? id
      text.append(name, document.createElement('small'))
      label.append(input, text)
      const moves = [['up', '↑', -1], ['down', '↓', 1]].map(([direction, glyph, step]) => {
        const move = document.createElement('button')
        move.type = 'button'
        move.className = 'btn btn-ghost'
        move.textContent = glyph
        move.setAttribute('aria-label', `Move ${name.textContent} ${direction}`)
        move.onclick = () => {
          if (step < 0) row.previousElementSibling.before(row)
          else row.nextElementSibling.after(row)
          showCoverPolicy()
          const focus = move.disabled ? moves.find((other) => other !== move) : move
          focus.focus()
        }
        return move
      })
      row.append(label, ...moves)
      return row
    }))
    showCoverPolicy()
  }

  function showCoverPolicy() {
    const available = coverList.childElementCount > 0
    coverSources.hidden = !available || coverMode.value === 'off'
    coverHint.textContent = !available ? 'Cover refresh is paused. It needs FFmpeg on the server.'
      : coverMode.value === 'off' ? 'Library refreshes keep every current cover.'
        : [coverMode.value === 'missing' ? 'Only books without a cover get new artwork.'
          : 'New artwork can replace embedded and folder covers. Replacing a custom cover always waits for review.',
        reviewBeforeApply.checked ? 'Every new cover waits for review.' : 'Scheduled batches always wait for review.',
        'Locked covers are skipped.'].join(' ')
    const rows = [...coverList.children]
    for (const [index, row] of rows.entries()) {
      const provider = libraryState.providers.find((item) => item.id === row.dataset.id)
      const blocked = provider.configured === false ? 'not configured on the server'
        : !provider.active ? 'off in Providers'
          : provider.id === 'OpenLibrary' && !coverSearch.checked && 'turn on cover search for editors'
      row.classList.toggle('is-skipped', Boolean(blocked))
      row.querySelector('small').textContent = [blocked ? 'Skipped · ' + blocked : 'Ready', providerFit[provider.id]?.tag].filter(Boolean).join(' · ')
      const [up, down] = row.querySelectorAll('button')
      up.disabled = index === 0
      down.disabled = index === rows.length - 1
    }
  }

  function showReviewHint() {
    reviewHint.textContent = reviewBeforeApply.checked
      ? 'Every match waits in refresh jobs until you apply it.'
      : 'Confident matches are applied automatically. Uncertain matches still wait for review.'
  }

  function showLibrary() {
    schedule.show(libraryState)
    draftOrder = {}
    draftEnabled = {}
    orderForm.querySelector('button[type="submit"]').textContent = libraryState ? 'Save library settings' : 'Save priority'
    libraryOptions.hidden = !libraryState
    scopeNotice.hidden = !libraryState
    inherit.hidden = !libraryState || libraryState.inherited
    if (libraryState) {
      const native = Boolean(libraryState.standalone)
      const modes = state.choices.replaceModes ?? Object.keys(replaceLabels)
      replaceMode.replaceChildren(...modes.map((mode) => new Option(replaceLabels[mode] ?? mode, mode)))
      scopeNotice.textContent = libraryState.inherited ? 'Using the server defaults.' : 'This library has its own refresh settings.'
      replaceMode.value = libraryState.settings.replaceMode
      refreshCovers.checked = Boolean(libraryState.settings.refreshCovers)
      refreshCovers.closest('label').hidden = native
      autoMatch.checked = Boolean(libraryState.settings.autoMatch)
      coverSearch.checked = Boolean(libraryState.settings.allowCoverSearch)
      chapterSearch.checked = Boolean(libraryState.settings.allowChapterSearch)
      includeRatings.checked = Boolean(libraryState.settings.includeRatings)
      ratingsLabel.hidden = chapterSearchLabel.hidden = coverSearchLabel.hidden = autoMatchLabel.hidden = reviewHint.hidden = coverPolicy.hidden = !native
      mergeCategories.checked = libraryState.settings.mergeCategories
      reviewBeforeApply.checked = libraryState.settings.reviewBeforeApply
      for (const input of [autoMatch, reviewBeforeApply]) {
        if (native) input.setAttribute('aria-describedby', reviewHint.id)
        else input.removeAttribute('aria-describedby')
      }
      showReviewHint()
      if (native) showCovers()
      else coverList.replaceChildren()
    }
    showOrder()
  }

  function renderBusy() {
    const row = state?.providers.find(({ id }) => id === provider.value)
    orderForm.querySelector('button[type="submit"]').disabled = saving || (!!scope && !libraryState)
    providerForm.querySelector('button[type="submit"]').disabled = saving || Boolean(row?.plugin) ||
      (row?.configured === false && (!row.enabled || enabled.checked))
    inherit.disabled = library.disabled = saving
    jobs.setStartAvailable(!saving && Boolean(libraryState))
  }

  async function changeScope() {
    const request = ++scopeRequest
    const current = signal
    scope = library.value
    libraryState = undefined
    showLibrary()
    renderBusy()
    status.textContent = ''
    if (!scope) return
    status.textContent = 'Loading library metadata settings…'
    try {
      const result = await call(base + '/libraries/' + encodeURIComponent(scope))
      if (request !== scopeRequest || current.aborted) return
      libraryState = result
      showLibrary()
      status.textContent = ''
    } catch (error) {
      if (request === scopeRequest && !current.aborted) status.textContent = error.message
    } finally {
      if (request === scopeRequest && !current.aborted) renderBusy()
    }
  }

  async function reload(current) {
    const request = ++scopeRequest
    const [settings, policy] = await Promise.all([call(base), scope && call(base + '/libraries/' + encodeURIComponent(scope))])
    if (request !== scopeRequest || current.aborted) return
    state = settings
    libraryState = policy || undefined
    renderProviders()
    showLibrary()
  }

  async function show(current, book, job) {
    signal = current
    scope = ''
    providerForm.hidden = orderForm.hidden = true
    status.textContent = 'Loading metadata settings…'
    try {
      const [settings, libraries] = await Promise.all([call(base), call('/libraries')])
      if (current.aborted) return
      state = settings
      libraryState = undefined
      library.replaceChildren(new Option('Server defaults', ''), ...libraries.map(({ id, name }) => new Option(name, id)))
      field.replaceChildren(...settings.choices.fields.map((name) => new Option(fieldName(name), name)))
      renderProviders()
      showLibrary()
      renderBusy()
      providerForm.hidden = orderForm.hidden = false
      status.textContent = ''
      jobs.show(current, libraries, book, settings.standalone, job)
      writeback.show(current, settings.standalone)
      if (book && libraries.some(({ id }) => id === book.libraryId)) {
        library.value = String(book.libraryId)
        await changeScope()
        if (!current.aborted && libraryState) $('#admin-metadata-start').scrollIntoView({ block: 'center' })
      }
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    }
  }

  async function save(path, method, data, refresh) {
    if (saving || (schedule.dirty() && !window.confirm('Discard your unsaved schedule changes?'))) return
    saving = true
    const current = signal
    renderBusy()
    status.textContent = 'Saving…'
    try {
      const updated = await call(base + path, method, data)
      if (current.aborted) return
      await refresh(updated)
      status.textContent = 'Metadata settings saved.'
    } catch (error) {
      if (current.aborted) return
      status.textContent = error.message
      if (error.status === 409) await reload(current).then(() => {
        if (!current.aborted) status.textContent = 'These settings changed elsewhere and were reloaded. Review them and save again.'
      }, () => {})
    } finally {
      saving = false
      if (!current.aborted) renderBusy()
    }
  }

  provider.onchange = showProvider
  enabled.onchange = renderBusy
  field.onchange = () => { readField(); showOrder() }
  reviewBeforeApply.onchange = () => { showReviewHint(); showCoverPolicy() }
  coverMode.onchange = coverSearch.onchange = showCoverPolicy
  library.onchange = () => {
    if ((dirty() || schedule.dirty()) && !window.confirm('Discard unsaved metadata or schedule changes?')) {
      library.value = scope
      return
    }
    jobs.clearBook()
    changeScope()
  }
  forget.onchange = () => {
    secret.disabled = forget.checked
    if (forget.checked) secret.value = ''
  }
  providerForm.onsubmit = (event) => {
    event.preventDefault()
    if (state.standalone && scope && dirty()) {
      status.textContent = 'Save your library settings before changing providers.'
      return
    }
    const values = Object.fromEntries([...options.querySelectorAll('input, select')].map((input) => [
      input.name, input.type === 'checkbox' ? input.checked : input.value,
    ]))
    const credential = forget.checked ? null : secret.value.trim() || undefined
    secret.value = ''
    save('/providers', 'PATCH', { revision: state.revision, id: provider.value, enabled: enabled.checked, ...values, credential }, (updated) => {
      if (updated.standalone && scope) return reload(signal)
      readField()
      state = updated
      renderProviders()
      showOrder()
    })
  }
  orderForm.onsubmit = (event) => {
    event.preventDefault()
    readField()
    if (scope && libraryState) {
      const native = Boolean(libraryState.standalone)
      const covers = native && coversChanged()
      if (covers && coverMode.value !== 'off' && !coverSelection().length) {
        status.textContent = 'Choose at least one cover source or leave covers unchanged.'
        coverList.querySelector('input').focus()
        return
      }
      save('/libraries/' + encodeURIComponent(scope), 'PATCH', {
        revision: libraryState.revision, ...(Object.keys(draftOrder).length && { fieldOrder: draftOrder }),
        ...(Object.keys(draftEnabled).length && { enabledFields: draftEnabled }), replaceMode: replaceMode.value,
        mergeCategories: mergeCategories.checked, reviewBeforeApply: reviewBeforeApply.checked,
        ...(native ? { includeRatings: includeRatings.checked, autoMatch: autoMatch.checked, allowCoverSearch: coverSearch.checked, allowChapterSearch: chapterSearch.checked } : { refreshCovers: refreshCovers.checked }),
        ...(covers && { coverMode: coverMode.value, coverOrder: coverList.childElementCount ? coverSelection() : libraryState.settings.coverOrder }),
      }, (updated) => { libraryState = updated; showLibrary() })
    } else if (!scope && Object.keys(draftOrder).length) {
      save('/order', 'PATCH', { revision: state.revision, fields: draftOrder }, (updated) => {
        state = updated
        draftOrder = {}
        renderProviders()
        showOrder()
      })
    }
  }
  inherit.onclick = () => {
    if (!libraryState) return
    save('/libraries/' + encodeURIComponent(scope) + '/reset', 'POST', { revision: libraryState.revision }, (updated) => {
      libraryState = updated
      showLibrary()
    })
  }
  return { show, clear() { scopeRequest++; scope = ''; secret.value = ''; state = libraryState = undefined; jobs.clear(); schedule.clear(); writeback.clear() } }
}
