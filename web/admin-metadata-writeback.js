const groups = {
  saveToOriginalFile: { epub: 'EPUB', pdf: 'PDF', cbx: 'Comics', audiobook: 'Audiobooks' },
  sidecar: { enabled: 'Enable sidecars', writeOnUpdate: 'Write on edits', writeOnScan: 'Write on scans', includeCoverFile: 'Include separate cover images' },
}
const nativeGroups = {
  sidecar: {
    enabled: 'Save sidecar files',
    writeOnUpdate: 'Write after metadata or cover edits',
    writeOnScan: 'Write after uploads and folder scans',
    includeCoverFile: 'Include a JPEG cover',
  },
}
const nativeIntro = 'Enve saves catalog details as JSON in data/sidecars/<book ID>/. Your original books and audio stay unchanged.'
const pollDelay = 2000

export function adminMetadataWriteback({ $, call }) {
  const form = $('#admin-metadata-writeback')
  const intro = $('#admin-writeback-intro')
  const original = $('#admin-writeback-original')
  const status = $('#admin-writeback-status')
  const containers = { saveToOriginalFile: $('#admin-writeback-formats'), sidecar: $('#admin-writeback-sidecars') }
  const button = form.querySelector('button[type="submit"]')
  const runPanel = $('#admin-writeback-run')
  const summary = $('#admin-writeback-summary')
  const progress = $('#admin-writeback-progress')
  const writeAll = $('#admin-writeback-all')
  const retry = $('#admin-writeback-retry')
  const hint = $('#admin-writeback-hint')
  const issues = $('#admin-writeback-issues')
  const path = '/enve/admin/metadata/writeback'
  const integrationIntro = intro.textContent
  let current, saved, report, timer
  let busy = false
  let generation = 0

  function mode(native) {
    original.hidden = native
    intro.textContent = native ? nativeIntro : integrationIntro
  }

  function render() {
    const native = Boolean(saved.standalone)
    mode(native)
    runPanel.hidden = !native
    containers.saveToOriginalFile.replaceChildren()
    for (const [group, names] of Object.entries(native ? nativeGroups : groups)) {
      containers[group].replaceChildren(...Object.entries(names).map(([key, title]) => {
        const label = document.createElement('label')
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.name = key
        input.checked = saved.settings[group][key]
        label.append(input, ' ' + title)
        return label
      }))
    }
  }

  function renderReport() {
    const { pending, written, failed, lastWrittenAt } = report
    const parts = [`${written} saved`, `${failed} failed ${failed === 1 ? 'write' : 'writes'}`]
    if (pending) parts.unshift(`${pending} pending`)
    if (lastWrittenAt) parts.push('last ' + new Date(lastWrittenAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }))
    summary.textContent = parts.join(' · ')
    progress.hidden = !pending
    issues.hidden = !report.issues.length
    issues.replaceChildren(...report.issues.map(({ bookId, title, reason }) => {
      const item = document.createElement('li')
      const name = document.createElement('span')
      const why = document.createElement('small')
      name.textContent = title || 'Book ' + bookId
      why.textContent = reason
      item.append(name, why)
      return item
    }))
  }

  function changes() {
    const data = {}
    for (const [group, container] of Object.entries(containers)) {
      const changed = [...container.querySelectorAll('input')].filter(({ name, checked }) => checked !== saved.settings[group][name])
      if (changed.length) data[group] = Object.fromEntries(changed.map(({ name, checked }) => [name, checked]))
    }
    return Object.keys(data).length ? data : undefined
  }

  function sync() {
    button.disabled = busy || !saved
    for (const input of form.querySelectorAll('input')) input.disabled = busy
    if (!saved?.standalone) return
    const reason = report.pending ? ''
      : changes() ? 'Save your changes before writing sidecars.'
      : !saved.settings.sidecar.enabled ? 'Turn on sidecar files and save to write them.' : ''
    writeAll.disabled = busy || Boolean(report.pending) || Boolean(reason)
    retry.disabled = writeAll.disabled || !report.failed
    hint.textContent = reason
  }

  function apply(data, replace) {
    const wasPending = report?.pending
    if (replace || !saved || (data.revision !== saved.revision && !changes())) {
      saved = data
      render()
    }
    report = data.status
    if (saved.standalone) {
      renderReport()
      if (!replace && wasPending && !report.pending) {
        status.textContent = report.failed ? 'Some sidecars need attention. Check the list above.' : 'Sidecars written.'
      }
    }
    sync()
    schedule()
  }

  function schedule(delay = pollDelay) {
    clearTimeout(timer)
    if (busy || !saved?.standalone || !report.pending) return
    const signal = current
    timer = setTimeout(() => poll(signal), delay)
  }

  async function poll(signal) {
    if (signal.aborted || busy) return
    const request = ++generation
    try {
      const data = await call(path)
      if (signal.aborted || request !== generation) return
      apply(data)
    } catch (error) {
      if (signal.aborted || request !== generation) return
      status.textContent = error.message
      schedule(pollDelay * 5)
    }
  }

  async function mutate(method, url, body, pendingText, doneText) {
    const signal = current
    busy = true
    generation++
    clearTimeout(timer)
    sync()
    status.textContent = pendingText
    try {
      const data = await call(url, method, body)
      if (signal.aborted) return
      apply(data, true)
      status.textContent = doneText(data)
    } catch (error) {
      if (signal.aborted) return
      status.textContent = error.message
      if (error.status === 409 && saved.standalone) {
        const data = await call(path).catch(() => undefined)
        if (signal.aborted || !data) return
        const changed = data.revision !== saved.revision
        apply(data, changed)
        if (changed) status.textContent = 'Settings changed elsewhere and were reloaded. Review them and try again.'
      }
    } finally {
      if (!signal.aborted) {
        busy = false
        sync()
        schedule()
      }
    }
  }

  async function show(signal, standalone) {
    clearTimeout(timer)
    current = signal
    saved = report = undefined
    busy = false
    form.hidden = false
    runPanel.hidden = true
    mode(Boolean(standalone))
    status.textContent = 'Loading writeback settings…'
    sync()
    const request = ++generation
    try {
      const data = await call(path)
      if (signal.aborted || request !== generation) return
      apply(data, true)
      status.textContent = ''
    } catch (error) {
      if (!signal.aborted && request === generation) status.textContent = error.message
    }
  }

  function run(failedOnly) {
    if (busy || !saved?.standalone || report.pending || changes() || !saved.settings.sidecar.enabled) return
    mutate('POST', path + '/run', failedOnly ? { revision: saved.revision, failedOnly: true } : { revision: saved.revision },
      failedOnly ? 'Retrying failed sidecars…' : 'Writing all sidecars…',
      ({ status: { pending } }) => pending ? 'Writing sidecars…' : 'Sidecars written.')
  }

  form.onchange = sync
  writeAll.onclick = () => run(false)
  retry.onclick = () => run(true)
  form.onsubmit = (event) => {
    event.preventDefault()
    if (busy || !saved) return
    const data = changes()
    if (!data) {
      status.textContent = 'No writeback settings changed.'
      return
    }
    mutate('PATCH', path, { revision: saved.revision, ...data }, 'Saving writeback settings…', () => 'Writeback settings saved.')
  }

  return { show, clear() {
    clearTimeout(timer)
    generation++
    busy = false
    saved = report = undefined
    form.hidden = true
    status.textContent = summary.textContent = hint.textContent = ''
    issues.replaceChildren()
    for (const container of Object.values(containers)) container.replaceChildren()
  } }
}
