import { acquisitionRequests } from './acquisition.js'

export function bookRequestDialog({ $, api, jsonBody }) {
  const dialog = $('#book-requests')
  const open = $('#book-requests-open')
  const form = $('#book-requests-form')
  const provider = $('#book-requests-provider')
  const query = $('#book-requests-query')
  const results = $('#book-requests-results')
  const history = $('#book-requests-history')
  const quota = $('#book-requests-quota')
  const status = $('#book-requests-status')
  const base = '/enve/requests'
  let scope
  let busy = false

  const acquisition = acquisitionRequests({ $, call, close: () => dialog.close() })

  async function call(path, data, current) {
    const response = await api(path, {
      method: data ? 'POST' : 'GET', signal: current.signal, ...(data && jsonBody(data)),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.message || 'The provider request failed.')
    return result
  }

  async function load(current) {
    const result = await call(base, undefined, current)
    if (current.signal.aborted) return
    const previous = provider.value
    provider.replaceChildren(...result.providers.map(({ key, name }) => new Option(name, key)))
    if (result.providers.some(({ key }) => key === previous)) provider.value = previous
    form.hidden = !result.providers.length
    const showPlugins = result.providers.length || result.requests.length || $('#acquisition').hidden
    $('#book-request-plugin-search').hidden = $('#book-request-plugin-history').hidden = !showPlugins
    quota.textContent = `${result.quota.remaining} of ${result.quota.limit} requests available in the current 24-hour window.`
    history.replaceChildren(...result.requests.map((request) => {
      const row = document.createElement('li')
      const title = document.createElement('strong')
      title.textContent = request.title
      const detail = document.createElement('small')
      detail.textContent = [request.provider.name, request.message, request.reference].filter(Boolean).join(' · ')
      row.append(title, detail)
      return row
    }))
    if (!history.children.length) {
      const row = document.createElement('li')
      row.textContent = 'No book requests yet.'
      history.append(row)
    }
    if (!result.providers.length) status.textContent = 'No providers accept book requests.'
  }

  async function run(action) {
    if (busy) return
    const current = scope
    busy = true
    status.textContent = ''
    for (const field of form.elements) field.disabled = true
    try {
      await action(current)
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error.message
    } finally {
      if (!current.signal.aborted) {
        busy = false
        for (const field of form.elements) field.disabled = false
      }
    }
  }

  open.onclick = () => show()
  function show(suggestion = '', kind = '') {
    if (open.hidden) return
    $('#drawer').close()
    scope?.abort()
    scope = new AbortController()
    busy = false
    form.hidden = true
    form.reset()
    query.value = suggestion.slice(0, query.maxLength)
    results.replaceChildren()
    history.replaceChildren()
    quota.textContent = ''
    dialog.showModal()
    run(async (current) => {
      await acquisition.show(current, suggestion, kind).catch(() => {})
      if (!current.signal.aborted) await load(current)
    })
  }
  provider.onchange = () => { results.replaceChildren(); status.textContent = '' }
  form.onsubmit = (event) => {
    event.preventDefault()
    const q = query.value.trim()
    if (!q) return
    const key = encodeURIComponent(provider.value)
    results.replaceChildren()
    run(async (current) => {
      const result = await call(base + '/' + key + '/search', { query: q }, current)
      if (current.signal.aborted) return
      if (!result.matches.length) status.textContent = 'No matches found.'
      for (const match of result.matches) {
        const row = document.createElement('li')
        const metadata = document.createElement('div')
        const title = document.createElement('strong')
        const detail = document.createElement('small')
        title.textContent = match.title
        detail.textContent = [...(match.authors ?? []), match.isbn13 ?? match.isbn10].filter(Boolean).join(' · ')
        metadata.append(title, detail)
        const request = document.createElement('button')
        request.type = 'button'
        request.className = 'btn btn-primary'
        request.textContent = 'Request book'
        request.setAttribute('aria-label', 'Request ' + match.title)
        request.onclick = () => {
          if (busy || !window.confirm(`Send a request for ${match.title} to ${result.provider.name}?`)) return
          run(async (current) => {
            const outcome = await call(base + '/' + key + '/submit', { id: match.id }, current)
            if (current.signal.aborted) return
            request.disabled = true
            status.textContent = outcome.request.message + '.'
            await load(current)
          })
        }
        row.append(metadata, request)
        results.append(row)
      }
    })
  }
  dialog.addEventListener('close', () => { if (!dialog.open) scope?.abort() })
  return {
    show,
    close() { scope?.abort(); dialog.close() },
    setPermission(permitted) { open.hidden = !permitted },
  }
}
