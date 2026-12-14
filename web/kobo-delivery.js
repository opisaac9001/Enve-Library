const PATH = '/enve/kobo-delivery-settings'
const MODES = [
  { value: 'server', label: 'Follow library setting', hint: 'Uses the conversion choice set for the whole library.' },
  { value: 'epub', label: 'Original EPUB', hint: 'Sends the file unchanged. Exact passage sync needs KEPUB.' },
  {
    value: 'kepub',
    label: 'Convert to KEPUB',
    hint: 'Enables passage matching. Fixed-layout books and failed conversions arrive unchanged.',
  },
]

export function koboDelivery({ $, apiJson, jsonBody, state }) {
  const panel = $('#kobo-delivery')
  panel.innerHTML = `
    <summary>Book format <span id="kobo-delivery-mode"></span></summary>
    <form id="kobo-delivery-form" novalidate>
      <fieldset id="kobo-delivery-modes" disabled>
        <legend class="visually-hidden">Format sent to Kobo</legend>
      </fieldset>
      <fieldset id="kobo-delivery-kepub" hidden disabled>
        <legend class="visually-hidden">KEPUB conversion</legend>
        <label class="kobo-delivery-limit">
          <span>Convert books up to</span>
          <input id="kobo-delivery-limit" type="number" min="1" max="100" step="1" inputmode="numeric" required
            aria-describedby="kobo-delivery-limit-hint" />
          <span aria-hidden="true">MiB</span>
        </label>
        <p id="kobo-delivery-limit-hint" class="kobo-delivery-hint">Larger books arrive unchanged.</p>
        <label class="kobo-delivery-option">
          <input id="kobo-delivery-hyphenate" type="checkbox" aria-describedby="kobo-delivery-hyphenate-hint" />
          <span>Force hyphenation</span>
        </label>
        <p id="kobo-delivery-hyphenate-hint" class="kobo-delivery-hint">Off keeps each book’s own styles.</p>
      </fieldset>
      <p class="kobo-delivery-hint">Applies to every Kobo on this account.</p>
      <p id="kobo-delivery-status" role="status"></p>
      <div class="dialog-actions">
        <button id="kobo-delivery-save" class="btn btn-primary btn-small" type="submit" disabled>Save</button>
      </div>
    </form>`

  const form = $('#kobo-delivery-form', panel)
  const modes = $('#kobo-delivery-modes', panel)
  const kepub = $('#kobo-delivery-kepub', panel)
  const limit = $('#kobo-delivery-limit', panel)
  const hyphenate = $('#kobo-delivery-hyphenate', panel)
  const status = $('#kobo-delivery-status', panel)
  const save = $('#kobo-delivery-save', panel)
  const summaryMode = $('#kobo-delivery-mode', panel)

  for (const mode of MODES) {
    const label = document.createElement('label')
    const input = document.createElement('input')
    const text = document.createElement('span')
    const hint = document.createElement('p')
    label.className = 'kobo-delivery-option'
    input.type = 'radio'
    input.name = 'kobo-delivery-mode'
    input.value = mode.value
    input.setAttribute('aria-describedby', 'kobo-delivery-hint-' + mode.value)
    text.textContent = mode.label
    hint.id = 'kobo-delivery-hint-' + mode.value
    hint.className = 'kobo-delivery-hint'
    hint.textContent = mode.hint
    label.append(input, text)
    modes.append(label, hint)
  }

  let request = 0
  let saved = null
  let abort = null

  const current = (id, user) => id === request && state.user === user && !panel.hidden
  const selectedMode = () => form.elements['kobo-delivery-mode'].value

  function draft() {
    const mode = selectedMode()
    const converting = mode === 'kepub'
    return {
      mode,
      limitMiB: converting ? Number(limit.value) : saved.limitMiB,
      hyphenate: converting ? hyphenate.checked : saved.hyphenate,
    }
  }

  const limitValid = () => selectedMode() !== 'kepub' || limit.checkValidity()

  function changed() {
    const next = draft()
    return Object.keys(next).some((key) => next[key] !== saved[key])
  }

  function setBusy(busy) {
    const ready = !busy && saved !== null
    const converting = ready && selectedMode() === 'kepub'
    modes.disabled = !ready
    kepub.hidden = selectedMode() !== 'kepub'
    kepub.disabled = !converting
    limit.setAttribute('aria-invalid', String(converting && !limit.checkValidity()))
    save.disabled = !ready || !limitValid() || !changed()
  }

  function show(settings) {
    saved = settings
    form.elements['kobo-delivery-mode'].value = settings.mode
    limit.value = settings.limitMiB
    hyphenate.checked = settings.hyphenate
    summaryMode.textContent =
      settings.mode === 'kepub'
        ? `· KEPUB up to ${settings.limitMiB} MiB` + (settings.hyphenate ? ' · Hyphenated' : '')
        : settings.mode === 'epub' ? '· Original EPUB' : '· Library setting'
    setBusy(false)
  }

  function pendingNote() {
    if (!limitValid()) return 'Choose a size from 1 to 100 MiB.'
    if (save.disabled) return ''
    const next = draft()
    const notes = ['Not saved.']
    if (!saved.copies) return notes.join(' ')
    if (next.mode === 'epub' && saved.mode !== 'epub') notes.push('New copies lose exact passage sync.')
    if (next.mode !== saved.mode) notes.push('Check Replaced books after changing formats.')
    notes.push(`Up to ${saved.copies} downloaded ${saved.copies === 1 ? 'copy' : 'copies'} may be offered again at the next sync.`)
    return notes.join(' ')
  }

  function reset() {
    request++
    abort?.abort()
    abort = null
    saved = null
    form.reset()
    summaryMode.textContent = ''
    status.textContent = ''
    setBusy(false)
    panel.open = false
    panel.hidden = true
  }

  async function open() {
    reset()
    const id = request
    const user = state.user
    abort = new AbortController()
    const { signal } = abort
    panel.hidden = false
    status.textContent = 'Loading…'
    try {
      const settings = await apiJson(PATH, { signal })
      if (!current(id, user)) return
      show(settings)
      status.textContent = ''
    } catch {
      if (current(id, user)) status.textContent = 'Could not load book format.'
    }
  }

  form.oninput = () => {
    if (saved === null) return
    setBusy(false)
    status.textContent = pendingNote()
  }

  form.onsubmit = async (event) => {
    event.preventDefault()
    if (save.disabled) return
    const id = request
    const user = state.user
    const { signal } = abort
    const { revision } = saved
    const body = { revision, ...draft() }
    setBusy(true)
    status.textContent = 'Saving…'
    try {
      const settings = await apiJson(PATH, { method: 'PUT', signal, ...jsonBody(body) })
      if (!current(id, user)) return
      show(settings)
      status.textContent = settings.copies ? 'Saved. Sync your Kobo to check for updated copies.' : 'Saved.'
    } catch (error) {
      if (!current(id, user)) return
      try {
        const latest = await apiJson(PATH, { signal })
        if (!current(id, user)) return
        if (error.status === 409 || latest.revision !== revision) {
          show(latest)
          status.textContent = 'Book format changed elsewhere. Review it and save again.'
          return
        }
      } catch {}
      if (current(id, user)) status.textContent = 'Could not save book format.'
    } finally {
      if (current(id, user)) setBusy(false)
    }
  }

  return { open, reset }
}
