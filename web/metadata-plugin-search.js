const fields = {
  title: 'Title', subtitle: 'Subtitle', authors: 'Authors', description: 'Description',
  publisher: 'Publisher', seriesName: 'Series', seriesNumber: 'Volume number', seriesTotal: 'Books in series', tags: 'Tags', categories: 'Genres',
}

export function metadataPluginSearch({ $, apiJson, jsonBody }) {
  const dialog = $('#metadata-plugin-dialog')
  const open = $('#metadata-plugin-open')
  const form = $('#metadata-plugin-search')
  const plugin = $('#metadata-plugin-provider')
  const query = $('#metadata-plugin-query')
  const status = $('#metadata-plugin-status')
  const results = $('#metadata-plugin-results')
  const choices = $('#metadata-plugin-fields')
  const values = $('#metadata-plugin-values')
  let editor
  let request
  let candidate
  let selection = 0

  async function configure(book, fill) {
    const current = { book, fill }
    editor = current
    open.hidden = true
    try {
      const available = await apiJson('/enve/plugins')
      if (editor !== current || !$('#metadata-editor').open) return
      current.plugins = available
      open.hidden = !available.length
    } catch {}
  }

  open.onclick = () => {
    if (!editor?.plugins?.length) return
    request?.abort()
    request = new AbortController()
    plugin.replaceChildren(...editor.plugins.map(({ name, key }) => new Option(name, key)))
    query.value = editor.book.title
    results.replaceChildren()
    choices.hidden = true
    status.textContent = ''
    dialog.showModal()
    query.focus()
  }

  function showCandidate(record) {
    candidate = record
    values.replaceChildren()
    $('#metadata-plugin-result-title').textContent = record.title
    for (const [key, label] of Object.entries(fields)) {
      const raw = record[key]
      const value = Array.isArray(raw) ? raw.join(', ') : raw
      if (!value && value !== 0) continue
      const row = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.value = key
      input.checked = true
      const detail = document.createElement('span')
      detail.textContent = label + ' · ' + value
      row.append(input, detail)
      values.append(row)
    }
    choices.hidden = !values.childElementCount
  }

  async function pick(record) {
    const version = ++selection
    const current = request
    const provider = editor.plugins.find(({ key }) => key === plugin.value)
    if (!provider?.capabilities?.includes('book')) return showCandidate(record)
    status.textContent = 'Loading record…'
    try {
      const detail = await apiJson(`/books/${editor.book.id}/metadata/plugins/lookup`, {
        method: 'POST', signal: current.signal, ...jsonBody({ key: provider.key, id: record.id }),
      })
      if (request !== current || current.signal.aborted || version !== selection) return
      showCandidate(detail.book)
      status.textContent = ''
    } catch {
      if (request !== current || current.signal.aborted || version !== selection) return
      showCandidate(record)
      status.textContent = 'Showing the search result. The full record could not be loaded.'
    }
  }

  function searchRow(record) {
    const row = document.createElement('li')
    const select = document.createElement('button')
    select.type = 'button'
    select.className = 'btn btn-ghost'
    select.textContent = record.title
    select.onclick = () => pick(record)
    const author = document.createElement('small')
    author.textContent = (record.authors ?? []).join(', ')
    row.append(select, author)
    return row
  }

  form.onsubmit = async (event) => {
    event.preventDefault()
    const button = form.querySelector('button[type="submit"]')
    if (button.disabled) return
    const current = request
    selection++
    results.replaceChildren()
    choices.hidden = true
    status.textContent = 'Searching…'
    button.disabled = true
    plugin.disabled = true
    try {
      const result = await apiJson(`/books/${editor.book.id}/metadata/plugins/search`, {
        method: 'POST', signal: current.signal, ...jsonBody({ key: plugin.value, query: query.value }),
      })
      if (request !== current || current.signal.aborted) return
      results.replaceChildren(...result.matches.map(searchRow))
      status.textContent = result.matches.length ? 'Choose a result to review its fields.' : 'No matching records.'
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error.message
    } finally {
      button.disabled = plugin.disabled = false
    }
  }
  plugin.onchange = () => {
    request?.abort()
    request = new AbortController()
    results.replaceChildren()
    choices.hidden = true
    status.textContent = ''
  }
  choices.onsubmit = (event) => {
    event.preventDefault()
    const selected = [...values.querySelectorAll('input:checked')].map((input) => input.value)
    editor.fill(Object.fromEntries(selected.map((key) => [key === 'categories' ? 'genres' : key, candidate[key]])))
    dialog.close()
  }
  dialog.addEventListener('close', () => { if (!dialog.open) request?.abort() })
  return { configure, close() { editor = undefined; dialog.close() } }
}
