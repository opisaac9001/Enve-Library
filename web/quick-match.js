import { eligibleSources, providerFit } from './admin-metadata-jobs.js'

export function quickMatchDialog({ $, apiJson, jsonBody, openJob }) {
  const dialog = $('#quick-match')
  const form = dialog.querySelector('form')
  const provider = $('#quick-provider')
  const details = $('#quick-details')
  const cover = $('#quick-cover')
  const start = form.querySelector('[type=submit]')
  const cancel = form.querySelector('button[type=button]')
  const status = $('#quick-status')
  const policy = $('#quick-policy')
  const base = '/enve/admin/metadata'
  let controller, selection, settings

  function close() {
    controller?.abort()
    selection = settings = controller = undefined
    dialog.close()
  }

  cancel.onclick = close
  dialog.oncancel = event => {
    event.preventDefault()
    if (!cancel.disabled) close()
  }

  function configure() {
    const allowsCover = settings.coverMode !== 'off' && settings.coverOrder.includes(provider.value)
    const allowsDetails = Object.entries(settings.fieldOrder).some(([field, order]) =>
      settings.enabledFields[field] && order.includes(provider.value))
    details.disabled = !allowsDetails || settings.replaceMode === 'REPLACE_MISSING'
    cover.disabled = !allowsCover || settings.coverMode !== 'replace'
    if (cover.disabled) cover.checked = false
    if (details.disabled) details.checked = false
    policy.textContent = [
      !allowsDetails ? 'This source only supplies covers.' : details.disabled ? 'Only missing details can be filled.' : '',
      !allowsCover ? 'Cover lookup is off for this source.' : cover.disabled ? 'Only missing covers can be filled.' : '',
      'Locked fields stay unchanged.',
      settings.reviewBeforeApply ? 'Review changes before saving.' : 'Confident matches apply automatically. Uncertain matches wait for review.',
    ].filter(Boolean).join(' ')
  }
  provider.onchange = configure

  async function open(books) {
    close()
    controller = new AbortController()
    const { signal } = controller
    const { libraryId, libraryName } = books[0]
    const kinds = new Set(books.map(book => book.files[0]?.kind))
    provider.replaceChildren()
    form.reset()
    provider.disabled = start.disabled = details.disabled = cover.disabled = true
    cancel.disabled = false
    policy.textContent = ''
    $('#quick-summary').textContent = books.length + (books.length === 1 ? ' book' : ' books') + ' · ' + libraryName
    status.textContent = 'Checking available sources…'
    dialog.showModal()
    if (books.some(book => book.libraryId !== libraryId) ||
        [...kinds].some(kind => !['EPUB', 'PDF', 'AUDIOBOOK'].includes(kind))) {
      status.textContent = 'Select EPUBs, PDFs or audiobooks from one library.'
      return
    }
    try {
      const saved = await apiJson(base + '/libraries/' + libraryId, { signal })
      if (signal.aborted) return
      const providers = eligibleSources(saved, false).filter(({ id }) =>
        !providerFit[id]?.kinds || [...kinds].every(kind => providerFit[id].kinds.includes(kind)))
      if (!providers.length) {
        status.textContent = 'No batch provider supports this selection. Check library metadata settings or select a single format.'
        return
      }
      selection = { libraryId, bookIds: books.map(book => book.id), revision: saved.revision }
      settings = saved.settings
      provider.replaceChildren(...providers.map(({ id, label }) => new Option(label, id)))
      const preferred = kinds.has('AUDIOBOOK') ? 'Audible' : 'GoogleBooks'
      if (providers.some(row => row.id === preferred)) provider.value = preferred
      provider.disabled = start.disabled = false
      status.textContent = 'The selected provider receives titles, authors or edition IDs. Changes are shared with all readers.'
      configure()
      provider.focus()
    } catch {
      if (!signal.aborted) status.textContent = 'Could not load library settings. Close and try again.'
    }
  }

  form.onsubmit = async event => {
    event.preventDefault()
    if (!selection || start.disabled) return
    const { signal } = controller
    start.disabled = cancel.disabled = provider.disabled = details.disabled = cover.disabled = true
    status.textContent = 'Queuing books…'
    const body = { ...selection, provider: provider.value, overrideDetails: details.checked, overrideCover: cover.checked }
    try {
      const job = await apiJson(base + '/jobs', { method: 'POST', signal, ...jsonBody(body) })
      if (signal.aborted) return
      close()
      openJob(job)
    } catch (error) {
      if (signal.aborted) return
      cancel.disabled = false
      status.textContent = error.status === 409
        ? 'Settings changed or a refresh is running. Check metadata jobs before trying again.'
        : 'Could not confirm the job. Check metadata jobs before retrying.'
    }
  }

  return { open, close }
}
