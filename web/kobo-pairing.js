export function koboPairing({ $, apiJson, jsonBody, refresh }) {
  const setup = $('#kobo-setup')
  const line = $('#kobo-endpoint')
  const copy = $('#kobo-copy')
  const reveal = $('#kobo-reveal')
  const status = $('#kobo-copy-status')
  let endpoint = ''
  let device = null

  function toggle(visible) {
    reveal.setAttribute('aria-expanded', String(visible))
    reveal.textContent = visible ? 'Hide line' : 'Show line'
    line.hidden = !visible
    line.value = visible ? endpoint : ''
    if (visible) line.select()
  }

  function clear(id = device) {
    if (id !== device) return
    device = null
    endpoint = status.textContent = ''
    setup.hidden = true
    toggle(false)
  }

  function show(key) {
    clear()
    device = key.id
    endpoint = 'api_endpoint=' + new URL('/api/kobo/' + key.password, location.origin).href
    setup.hidden = false
    setup.scrollIntoView({ block: 'nearest' })
    copy.focus({ preventScroll: true })
  }

  reveal.onclick = () => toggle(line.hidden)
  copy.onclick = async () => {
    if (!endpoint) return
    const current = device
    try {
      await navigator.clipboard.writeText(endpoint)
      if (device === current) status.textContent = 'Copied. Keep the line private.'
    } catch {
      if (device !== current) return
      toggle(true)
      status.textContent = 'Copy the selected line manually.'
    }
  }

  function renewal(key, row, current) {
    const fragment = $('#kobo-renewal').content.cloneNode(true)
    const button = fragment.querySelector('button')
    const form = fragment.querySelector('form')
    const password = form.querySelector('input')
    const message = form.querySelector('[role=status]')
    const submit = form.querySelector('[type=submit]')
    const cancel = form.querySelector('[type=reset]')
    button.setAttribute('aria-label', 'Renew ' + key.label)
    form.querySelector('strong').textContent = 'Renew ' + key.label
    button.onclick = () => {
      form.hidden = false
      row.hidden = true
      password.focus()
    }
    form.onreset = () => {
      message.textContent = ''
      form.hidden = true
      row.hidden = false
      button.focus()
    }
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled || !current()) return
      const data = jsonBody({ created: key.created, expires: key.expires, password: password.value })
      password.value = ''
      cancel.disabled = submit.disabled = true
      message.textContent = 'Renewing…'
      try {
        const result = await apiJson('/enve/kobo-keys/' + key.id + '/renew', { method: 'POST', ...data })
        if (!current()) return
        const notice = $('#opds-status')
        notice.textContent = key.label + ' renewed until ' + new Date(result.expires).toLocaleDateString() +
          '. The sync address stays the same.'
        notice.scrollIntoView({ block: 'nearest' })
        if (await refresh() === false && form.isConnected) {
          cancel.disabled = false
          message.textContent = 'Renewed. Reopen to refresh.'
        }
      } catch (error) {
        if (!current()) return
        cancel.disabled = submit.disabled = false
        message.textContent = [404, 409].includes(error.status)
          ? 'This reader changed or expired. Refresh the list.'
          : 'Could not renew. Check your password and Kobo access.'
        if (!form.hidden) password.focus()
      }
    }
    return { button, form }
  }

  $('#kobo-local').hidden = !/^(localhost|127\..*|0\.0\.0\.0|\[::1?\])$/i.test(location.hostname)
  return { clear, show, renewal }
}
