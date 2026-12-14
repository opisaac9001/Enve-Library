export function journalEditor({ apiJson, api, jsonBody }) {
  const $ = (name) => document.getElementById('journal-' + name)
  const dialog = $('editor')
  const form = $('edit-form')
  const items = $('items')
  let context
  let generation = 0
  let imports
  const importFile = $('import-file')
  const importTitle = $('import-title')
  const importPanel = $('import-panel')
  const importCheck = $('import-check')
  const importApply = $('import-apply')
  const importNext = $('import-next')
  const summary = $('import-summary')

  function status(message = '') {
    $('error').textContent = message
    $('error').hidden = !message
  }

  function reset(active) {
    active.editing = null
    active.newId = crypto.randomUUID()
    form.reset()
    $('cancel-edit').hidden = true
  }

  function button(label, callback) {
    const control = document.createElement('button')
    control.className = 'btn btn-ghost btn-small'
    control.type = 'button'
    control.textContent = label
    control.onclick = callback
    return control
  }

  async function refresh(append = false) {
    const active = context
    const request = ++generation
    if (!append) items.replaceChildren()
    $('more').hidden = true
    try {
      const query = new URLSearchParams({ page: active.page, pageSize: 20 })
      if (active.trash) query.set('status', 'trashed')
      const result = await apiJson(active.path + '?' + query)
      if (context !== active || generation !== request || !dialog.open) return
      for (const entry of result.items) {
        const row = document.createElement('article')
        const note = document.createElement('p')
        note.textContent = entry.body
        note.className = 'journal-note'
        if (entry.quote) {
          const quote = document.createElement('blockquote')
          quote.textContent = entry.quote
          row.append(quote)
        }
        row.append(note)
        const actions = document.createElement('div')
        actions.className = 'dialog-actions'
        if (active.trash) actions.append(button('Restore', () => change(entry, 'restore')))
        else {
          actions.append(button('Edit', () => {
            active.editing = entry
            $('entry').value = entry.body
            $('quote').value = entry.quote ?? ''
            $('cancel-edit').hidden = false
            $('entry').focus()
          }), button('Move to trash', () => change(entry, 'trash')))
        }
        row.append(actions)
        items.append(row)
      }
      if (result.total === 0) {
        const empty = document.createElement('p')
        empty.textContent = active.trash ? 'Trash is empty.' : 'No entries for this book.'
        items.append(empty)
      }
      $('more').hidden = active.page * 20 >= result.total
    } catch {
      if (context === active && generation === request && dialog.open) status('Could not load the journal.')
    }
  }

  async function change(entry, action) {
    const active = context
    const path = active.path + '/' + encodeURIComponent(entry.clientId)
    try {
      const response = action === 'restore'
        ? await api(path + '/restore', { method: 'POST', ...jsonBody({}) })
        : await api(path, { method: 'DELETE' })
      if (!response.ok) throw new Error()
      if (context !== active || !dialog.open) return
      if (active.editing?.clientId === entry.clientId) reset(active)
      active.page = 1
      status()
      await refresh()
    } catch {
      if (context === active && dialog.open) status('Could not change this entry.')
    }
  }

  form.onsubmit = async (event) => {
    event.preventDefault()
    const active = context
    const submit = form.querySelector('button[type="submit"]')
    if (!active || submit.disabled) return
    const entry = active.editing
    const body = { body: $('entry').value, quote: $('quote').value.trim() || null }
    if (entry) body.revision = entry.revision
    else body.clientId = active.newId
    submit.disabled = true
    status()
    try {
      const endpoint = active.path + (entry ? '/' + encodeURIComponent(entry.clientId) : '')
      const response = await api(endpoint, { method: entry ? 'PATCH' : 'POST', ...jsonBody(body) })
      if (context !== active || !dialog.open) return
      if (response.status === 409) return status('This entry changed. Copy your draft and reopen the entry.')
      if (!response.ok) throw new Error()
      reset(active)
      active.page = 1
      await refresh()
    } catch {
      if (context === active && dialog.open) status('Could not save this entry.')
    } finally {
      submit.disabled = false
    }
  }
  $('cancel-edit').onclick = () => reset(context)
  $('close').onclick = () => dialog.close()
  $('trash').onclick = () => {
    context.trash = !context.trash
    context.page = 1
    form.hidden = context.trash
    importPanel.hidden = true
    $('trash').textContent = context.trash ? 'Show entries' : 'Show trash'
    $('trash').setAttribute('aria-pressed', String(context.trash))
    status()
    refresh()
  }
  $('more').onclick = () => {
    context.page++
    refresh(true)
  }
  $('import').onclick = () => {
    importPanel.hidden = !importPanel.hidden
    form.hidden = !importPanel.hidden || context.trash
    if (!importPanel.hidden) importFile.focus()
  }
  importFile.onchange = async () => {
    const active = context
    const file = importFile.files?.[0]
    imports = null
    showImportBatch()
    if (!file) return
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error()
      const input = await file.text()
      if (context !== active) return
      imports = file.name.toLowerCase().endsWith('.json')
        ? clubJournal(input)
        : markdownJournal(input, active.title)
      importTitle.replaceChildren(...Object.keys(imports.groups).map((title) => new Option(title, title)))
      const matching = Object.keys(imports.groups).find((title) => title.toLowerCase() === active.title.toLowerCase())
      if (matching) importTitle.value = matching
      importTitle.disabled = importTitle.options.length < 2
      imports.offset = 0
      showImportBatch()
    } catch {
      summary.textContent = 'Could not read this file. Choose a Book Club JSON or Markdown export up to 8 MB.'
    }
  }
  importTitle.onchange = () => {
    if (!imports) return
    imports.offset = 0
    showImportBatch()
  }
  importNext.onclick = () => {
    imports.offset += 10
    showImportBatch()
  }

  function showImportBatch() {
    const list = $('import-entries')
    list.replaceChildren()
    summary.textContent = ''
    importApply.disabled = true
    importCheck.disabled = true
    importNext.hidden = true
    if (!imports) {
      importTitle.replaceChildren()
      importTitle.disabled = true
      return
    }
    const entries = imports.groups[importTitle.value]
    if (!entries?.length) {
      summary.textContent = 'No usable entries in this export.'
      return
    }
    const subset = entries.slice(imports.offset, imports.offset + 10)
    imports.preview = null
    subset.forEach((entry) => {
      const row = document.createElement('li')
      const label = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = true
      box.onchange = () => {
        imports.preview = null
        importApply.disabled = true
        importCheck.disabled = !list.querySelector(':checked')
      }
      label.append(box, ' ' + entry.body.slice(0, 150))
      row.append(label)
      list.append(row)
    })
    importCheck.disabled = !subset.length
    importNext.hidden = imports.offset + subset.length >= entries.length
    summary.textContent = `Entries ${imports.offset + 1}–${imports.offset + subset.length} of ${entries.length} for “${importTitle.value}”.`
  }

  async function runImport(apply) {
    const active = context
    const current = imports
    const title = importTitle.value
    const checked = [...$('import-entries').querySelectorAll('input')]
    const entries = current.groups[title].slice(current.offset, current.offset + 10).filter((_, i) => checked[i]?.checked)
    if (!entries.length) return
    const controls = [importFile, importTitle, importCheck, importApply, importNext, ...checked]
    const original = controls.map((control) => control.disabled)
    controls.forEach((control) => { control.disabled = true })
    let result
    try {
      const account = await apiJson('/auth/me')
      if (active !== context || current !== imports || !dialog.open) return
      result = await apiJson(active.path + '/import', {
        method: 'POST',
        ...jsonBody({ accountId: account.id, source: current.source, title, entries, apply }),
      })
      if (active !== context || current !== imports || !dialog.open) return
      const { counts } = result
      summary.textContent = `${counts.new} ${apply ? 'imported' : 'new'}, ${counts.saved} already saved, ${counts.trashed} in trash, ${counts['different-book']} filed under another book.`
      current.preview = !apply && counts.new > 0
      if (apply) {
        active.page = 1
        await refresh()
      }
    } catch {
      if (active === context && current === imports && dialog.open)
        summary.textContent = 'Could not check these entries. Review the file and try again.'
    } finally {
      controls.forEach((control, index) => { control.disabled = original[index] })
      importApply.disabled = !current.preview
    }
  }
  importCheck.onclick = () => runImport(false)
  importApply.onclick = () => runImport(true)
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      context = null
      items.replaceChildren()
      form.reset()
      importFile.value = ''
      imports = null
    }
  })

  return (id, title) => {
    context = { path: '/books/' + id + '/journal', title, page: 1, trash: false }
    imports = null
    importPanel.hidden = true
    showImportBatch()
    reset(context)
    form.hidden = false
    $('trash').textContent = 'Show trash'
    $('trash').setAttribute('aria-pressed', 'false')
    $('book').textContent = title
    status()
    dialog.showModal()
    refresh()
  }
}

function addImport(groups, title, entry) {
  if (!entry.body || entry.body.length > 16000 || (entry.quote?.length ?? 0) > 4000) return
  const group = groups[title.slice(0, 300)] ??= []
  group.push(entry)
}

function clubJournal(input) {
  const file = JSON.parse(input)
  if (file.format !== 'enve-book-club-journal' || file.version !== 1 ||
      !Array.isArray(file.entries) || file.entries.length > 20000) throw new Error()
  const groups = Object.create(null)
  for (const value of file.entries) {
    if (typeof value?.id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.id)) continue
    const note = typeof value.body === 'string' ? value.body.trim() : ''
    const quote = typeof value.quote === 'string' ? value.quote.trim() : ''
    const title = value.book?.title || value.read?.title || value.title || 'Untitled'
    if (typeof title !== 'string') continue
    addImport(groups, title, {
      sourceId: value.id, body: note || quote, quote: quote || null,
      chapterTitle: typeof value.quoteLocation === 'string' ? value.quoteLocation.slice(0, 500) : null,
      entryDate: typeof value.entryDate === 'string' ? value.entryDate : undefined,
    })
  }
  return { source: 'club', groups }
}

function markdownJournal(input, fallback) {
  const groups = Object.create(null)
  const duplicates = new Map()
  let title = fallback, chapter = null
  let quote = [], body = [], count = 0
  function add() {
    const note = body.join('\n').trim()
    const passage = quote.join('\n').trim() || null
    body = []
    quote = []
    if (!note && !passage) return
    if (++count > 20000) throw new Error()
    const value = note || passage
    const key = JSON.stringify([title, value, passage, chapter].map((item) => item?.replace(/\s+/g, ' ')))
    const occurrence = (duplicates.get(key) ?? 0) + 1
    duplicates.set(key, occurrence)
    addImport(groups, title, { body: value, quote: passage, chapterTitle: chapter, occurrence })
  }
  for (const line of input.replaceAll('\r\n', '\n').split('\n')) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      add()
      if (heading[1].length <= 2) {
        title = heading[2].trim() || fallback
        chapter = null
      } else chapter = heading[2].trim().slice(0, 500) || null
    } else if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) add()
    else if (line.startsWith('>')) quote.push(line.slice(1).trimStart())
    else body.push(line)
  }
  add()
  return { source: 'markdown', groups }
}
