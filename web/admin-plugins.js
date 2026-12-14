export function adminPlugins({ $, call, status }) {
  const base = '/enve/admin/plugins'
  const list = $('#admin-plugin-list')
  const listView = $('#admin-plugin-list-view')
  const form = $('#admin-plugin-form')
  const address = $('#admin-plugin-address')
  const token = $('#admin-plugin-token')
  const clearToken = $('#admin-plugin-clear')
  const enabled = $('#admin-plugin-enabled')
  const allowRequests = $('#admin-plugin-allow-requests')
  const requireApproval = $('#admin-plugin-require-approval')
  const test = $('#admin-plugin-check')
  const remove = $('#admin-plugin-remove')
  let selected
  let scope
  let saving = false

  function edit(plugin) {
    selected = plugin
    listView.hidden = true
    form.hidden = false
    form.reset()
    address.value = plugin?.baseUrl ?? ''
    enabled.checked = plugin?.enabled ?? true
    allowRequests.checked = plugin?.allowRequests ?? false
    allowRequests.parentElement.hidden = !plugin?.capabilities.includes('request')
    requireApproval.checked = plugin?.requireApproval ?? false
    requireApproval.parentElement.hidden = !allowRequests.checked
    token.placeholder = plugin?.hasAuthorization ? 'Authorization stored' : ''
    $('#admin-plugin-heading').textContent = plugin?.name ?? 'Add plugin'
    $('#admin-plugin-clear-label').hidden = !plugin?.hasAuthorization
    test.hidden = remove.hidden = !plugin
    status.textContent = ''
    address.focus()
  }

  async function show(current, message = '') {
    scope = current
    selected = undefined
    token.value = ''
    form.hidden = true
    listView.hidden = false
    list.replaceChildren()
    status.textContent = 'Loading plugins…'
    try {
      const result = await call(base)
      if (current.aborted) return
      for (const plugin of result.plugins) {
        const row = document.createElement('li')
        const open = document.createElement('button')
        open.type = 'button'
        open.className = 'btn btn-ghost'
        open.textContent = plugin.name
        open.onclick = () => edit(plugin)
        const detail = document.createElement('small')
        detail.textContent = [plugin.version, plugin.enabled ? 'Enabled' : 'Disabled',
          plugin.allowRequests ? 'Book requests allowed' : ''].filter(Boolean).join(' · ')
        row.append(open, detail)
        list.append(row)
      }
      status.textContent = message || (list.children.length ? '' : result.allowedOrigins.length
        ? 'Add a provider service for metadata lookup or book requests.' : 'Set ENVE_PLUGIN_ORIGINS to allow a provider service.')
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    }
  }

  async function change(operation, done) {
    if (saving) return
    saving = true
    const current = scope
    for (const input of form.elements) input.disabled = true
    status.textContent = 'Contacting Enve Library…'
    try {
      const result = await operation()
      if (!current.aborted) await done(result)
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    } finally {
      saving = false
      for (const input of form.elements) input.disabled = false
      token.disabled = clearToken.checked
    }
  }

  $('#admin-plugin-add').onclick = () => edit()
  $('#admin-plugin-back').onclick = () => show(scope)
  clearToken.onchange = () => {
    token.disabled = clearToken.checked
    if (token.disabled) token.value = ''
  }
  allowRequests.onchange = () => { requireApproval.parentElement.hidden = !allowRequests.checked }
  form.onsubmit = (event) => {
    event.preventDefault()
    const data = { baseUrl: address.value, enabled: enabled.checked }
    if (selected?.capabilities.includes('request') && selected.baseUrl === address.value) {
      data.allowRequests = allowRequests.checked
      data.requireApproval = requireApproval.checked
    }
    if (clearToken.checked) data.authorization = null
    else if (token.value.trim()) data.authorization = token.value.trim()
    token.value = ''
    const key = selected?.key
    if (selected?.revision) data.revision = selected.revision
    change(() => call(key ? base + '/' + encodeURIComponent(key) : base, key ? 'PATCH' : 'POST', data), (saved) => {
      edit(saved)
      status.textContent = 'Plugin saved.'
    })
  }
  test.onclick = () => {
    change(() => call(base + '/' + encodeURIComponent(selected.key) + '/test', 'POST', {}), (result) => {
      edit(result.plugin)
      status.textContent = result.ok ? 'Plugin responded.' : result.error
    })
  }
  remove.onclick = () => {
    if (!selected || !window.confirm('Remove ' + selected.name + '?')) return
    change(() => call(base + '/' + encodeURIComponent(selected.key), 'DELETE'), () => show(scope, 'Plugin removed.'))
  }
  return { show, clear() { token.value = ''; selected = undefined } }
}
