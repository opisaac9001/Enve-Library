const defaultFormats = ['EPUB', 'PDF', 'CBX', 'FB2', 'MOBI', 'AZW3']

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function size(kib) {
  if (!Number.isFinite(kib)) return 'size unknown'
  if (kib === 0) return 'under 1 KiB'
  return kib < 1024 ? Math.ceil(kib) + ' KiB' : (kib / 1024).toFixed(1) + ' MiB'
}

function describe(input, id) {
  const existing = input.getAttribute('aria-describedby')
  input.setAttribute('aria-describedby', existing ? existing + ' ' + id : id)
}

export function bookDeliveryDialog({ $, api, jsonBody }) {
  const dialog = $('#delivery')
  const menu = $('#delivery-open')
  const bookButton = $('#delivery-book')
  const status = $('#delivery-status')
  const send = $('#delivery-send')
  const recipientForm = $('#delivery-recipient-form')
  const providerForm = $('#delivery-provider-form')
  const recipientRecord = $('#delivery-recipient-record')
  const providerRecord = $('#delivery-provider-record')
  const file = $('#delivery-file')
  const settings = $('#delivery-settings')
  const sender = $('#delivery-sender')
  const receiver = $('#delivery-receiver')
  const secret = $('#delivery-provider-secret')
  const sendButton = send.querySelector('button[type="submit"]')
  const saveProvider = providerForm.querySelector('button[type="submit"]')
  const base = '/enve/delivery'
  const providerFields = Object.fromEntries(Object.entries({
    name: 'name', host: 'host', port: 'port', fromAddress: 'address', username: 'user', auth: 'auth', startTls: 'tls', shared: 'shared',
  }).map(([key, field]) => [key, $('#delivery-provider-' + field)]))

  const summary = el('p', { id: 'delivery-summary' })
  const limits = el('p', { className: 'admin-sources-hint' })
  const consent = el('input', { type: 'checkbox', id: 'delivery-consent', required: true })
  const consentText = el('span')
  sendButton.before(summary, limits, el('label', { className: 'admin-sources-check' }, consent, consentText))
  describe(consent, summary.id)

  const hint = (id, input) => {
    const node = el('p', { id, className: 'admin-sources-hint' })
    const anchor = input.closest('label') ?? input
    anchor.after(node)
    describe(input, id)
    return node
  }
  const secretHint = hint('delivery-provider-secret-hint', secret)
  const tlsHint = hint('delivery-provider-tls-hint', providerFields.startTls)
  describe(providerFields.auth, tlsHint.id)

  const removeProvider = el('button', { type: 'button', className: 'btn btn-ghost admin-source-danger', textContent: 'Delete provider', hidden: true })
  const confirmText = el('p', { id: 'delivery-provider-confirm-text' })
  const keepProvider = el('button', { type: 'button', className: 'btn btn-ghost', textContent: 'Keep provider' })
  const confirmRemove = el('button', { type: 'button', className: 'btn admin-source-danger', textContent: 'Delete' })
  const confirmBox = el('div', { id: 'delivery-provider-confirm', className: 'admin-source-confirm', hidden: true },
    confirmText, el('div', { className: 'dialog-actions' }, keepProvider, confirmRemove))
  confirmBox.setAttribute('role', 'group')
  confirmBox.setAttribute('aria-labelledby', confirmText.id)
  removeProvider.setAttribute('aria-controls', confirmBox.id)
  removeProvider.setAttribute('aria-expanded', 'false')
  saveProvider.after(removeProvider, confirmBox)

  status.tabIndex = -1

  let current
  let book
  let directory
  let loaded
  let sending
  let notice
  let epoch = 0
  let busy = false

  const standalone = () => directory?.standalone === true
  const address = (recipient) => `${recipient.name} <${recipient.email}>`

  function editions(target, formats = defaultFormats) {
    return target?.files.filter((item) => !item.folder && formats.includes(item.kind)) ?? []
  }

  async function read(response) {
    if (response.status === 204) return
    const result = await response.json().catch(() => ({}))
    if (response.ok) return result
    const fallback = response.status === 403 ? 'This account does not have permission for book delivery.' : 'Could not update book delivery.'
    throw new Error(result.message || fallback)
  }

  async function call(path = '', method = 'GET', body) {
    return read(await api(base + path, { method, signal: current.signal, ...(body && jsonBody(body)) }))
  }

  function choose(select, rows, empty, preferred) {
    select.replaceChildren(new Option(empty, ''),
      ...rows.map(({ id, name, disabled }) => Object.assign(new Option(name, id), { disabled: !!disabled })))
    select.value = rows.some(({ id, disabled }) => !disabled && String(id) === String(preferred)) ? preferred : ''
  }

  function selection() {
    return {
      item: editions(book).find(({ id }) => String(id) === file.value),
      provider: directory?.providers.find(({ id }) => String(id) === sender.value),
      recipient: directory?.recipients.find(({ id }) => String(id) === receiver.value),
    }
  }

  function renderSummary() {
    const { item, provider, recipient } = selection()
    if (!directory) return summary.replaceChildren()
    if (!item || !provider || !recipient) {
      consentText.textContent = 'I checked the recipient'
      summary.replaceChildren(!directory.providers.length
        ? 'No mail provider is available. ' + (directory.canManageProviders ? 'Add one under Mail providers.' : 'Ask an administrator to share one.')
        : !directory.recipients.length ? 'Save a recipient below before sending.' : 'Choose a file, mail provider and recipient to review the email.')
      return
    }
    consentText.textContent = `Send this file to ${recipient.email}`
    summary.replaceChildren('Email ', el('strong', { textContent: item.filename }), ` (${item.format.toUpperCase()}, ${size(item.sizeKiB)}) to ${recipient.name} at `,
      el('strong', { textContent: recipient.email }), ` through ${provider.name}.`)
  }

  function updateSend() {
    const ready = file.value && sender.value && receiver.value
    consent.disabled = busy || !!sending || !ready
    sendButton.disabled = consent.disabled || !consent.checked
    recipientForm.querySelector('button[type="submit"]').disabled = busy || !directory
    saveProvider.disabled = removeProvider.disabled = confirmRemove.disabled = busy || !directory
    renderSummary()
  }

  function say(text, scroll) {
    status.textContent = text
    if (scroll) status.scrollIntoView({ block: 'nearest' })
  }

  function fail(error) {
    say(error.message, true)
    status.focus({ preventScroll: true })
  }

  function showRecipient() {
    const recipient = directory.recipients.find(({ id }) => String(id) === recipientRecord.value)
    $('#delivery-recipient-name').value = recipient?.name ?? ''
    $('#delivery-recipient-address').value = recipient?.email ?? ''
    $('#delivery-recipient-default').checked = !!recipient?.isDefault
    $('#delivery-recipient-remove').hidden = !recipient || recipient.isDefault
  }

  function closeConfirm(focus) {
    confirmBox.hidden = true
    removeProvider.setAttribute('aria-expanded', 'false')
    if (focus) removeProvider.focus()
  }

  function syncProvider() {
    const { port, startTls: tls, auth, username, host } = providerFields
    const implicit = port.valueAsNumber === 465
    if (implicit) tls.checked = false
    else if (tls.disabled) tls.checked = true
    tls.disabled = implicit
    const security = implicit ? 'tls' : tls.checked ? 'starttls' : 'none'
    tlsHint.textContent = {
      tls: 'Port 465 uses TLS from the start, so STARTTLS stays off.',
      starttls: 'The connection switches to TLS before signing in. Usually port 587.',
      none: standalone() ? 'Unencrypted. Sign-in needs port 465 or STARTTLS.' : 'Unencrypted. The password and book travel as plain text.',
    }[security]
    auth.setCustomValidity(standalone() && auth.checked && security === 'none' ? 'Use port 465 or turn on STARTTLS before authenticating.' : '')
    username.required = auth.checked
    secret.disabled = !auth.checked
    if (!auth.checked) secret.value = ''
    const changed = loaded && (loaded.host !== host.value.trim().toLowerCase() || loaded.port !== port.valueAsNumber
      || loaded.username !== username.value.trim() || loaded.security !== security)
    secret.required = auth.checked && (!loaded?.auth || (standalone() && !!changed))
    secretHint.textContent = !auth.checked
      ? (loaded?.auth && standalone() ? 'Saving turns off sign-in and deletes the stored password.' : 'Turn on Authenticate to SMTP to enter a password.')
      : !loaded?.auth ? 'Enter the password. Enve won’t display it again.'
        : secret.required ? 'Connection details changed. Enter the password again.'
          : 'A password is saved. Leave blank to keep it, or enter a new one to replace it.'
  }

  function showProvider() {
    const provider = directory.providers.find(({ id }) => String(id) === providerRecord.value)
    loaded = provider
    closeConfirm()
    for (const [key, input] of Object.entries(providerFields)) {
      if (key === 'startTls') input.checked = !provider || provider.security === 'starttls'
      else if (input.type === 'checkbox') input.checked = !!provider?.[key]
      else input.value = provider?.[key] ?? (key === 'port' ? '587' : '')
    }
    providerFields.startTls.disabled = false
    secret.value = ''
    removeProvider.hidden = !provider || !standalone()
    syncProvider()
  }

  async function refresh(selected = {}) {
    const request = current
    const data = await call()
    if (request.signal.aborted) return
    if (!directory) settings.open = !book || !data.recipients.length || !data.providers.length
    directory = data
    const available = editions(book, data.limits.formats).map(({ id, filename, format, sizeKiB }) => {
      const large = sizeKiB > data.limits.maxAttachmentKb
      return { id, name: `${filename} · ${format.toUpperCase()} · ${size(sizeKiB)}${large ? ' · too large to email' : ''}`, disabled: large }
    })
    const people = data.recipients.map(({ id, name, email }) => ({ id, name: `${name} — ${email}` }))
    choose(file, available, 'Choose a file', file.value || available.find((row) => !row.disabled)?.id)
    choose(sender, data.providers, 'Choose a provider', selected.providerId || sender.value || data.providers.find((p) => p.isDefault)?.id)
    choose(receiver, people, 'Choose a recipient', selected.recipientId || receiver.value || data.recipients.find((p) => p.isDefault)?.id)
    choose(recipientRecord, people, 'Add recipient', selected.recipientId || recipientRecord.value)
    choose(providerRecord, data.providers.filter((p) => p.owned), 'Add provider', selected.providerId || providerRecord.value)
    $('#delivery-provider-section').hidden = !data.canManageProviders
    sendButton.textContent = standalone() ? 'Send email' : 'Queue email'
    limits.textContent = `Files up to ${data.limits.maxAttachmentKb / 1024} MiB, ${data.limits.perHour} emails per hour. `
      + 'Some e-reader addresses only accept mail from approved senders.'
    consent.checked = false
    showProvider()
    showRecipient()
    updateSend()
  }

  async function open(target) {
    current?.abort()
    current = new AbortController()
    const request = current
    book = target
    directory = loaded = undefined
    busy = false
    for (const form of [send, recipientForm, providerForm]) form.reset()
    for (const select of [file, sender, receiver, recipientRecord, providerRecord]) select.replaceChildren()
    settings.open = !book
    $('#delivery-send-section').hidden = !book
    $('#delivery-provider-section').hidden = true
    removeProvider.hidden = true
    closeConfirm()
    dialog.scrollTop = 0
    status.textContent = sending?.text ?? 'Loading delivery settings…'
    updateSend()
    $('#drawer').close()
    dialog.showModal()
    try {
      await refresh()
      if (request.signal.aborted) return
      status.textContent = notice ?? sending?.text ?? ''
      notice = undefined
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message
    }
  }

  async function run(operation, done, pending) {
    if (busy || !directory) return
    const request = current
    busy = true
    updateSend()
    status.textContent = pending
    try {
      const result = await operation()
      if (!request.signal.aborted) await done(result)
    } catch (error) {
      if (!request.signal.aborted) fail(error)
    } finally {
      if (request === current) {
        busy = false
        updateSend()
      }
    }
  }

  function finish(job, text, failed) {
    if (sending === job) sending = undefined
    if (job.epoch !== epoch) return
    if (!dialog.open) {
      notice = text
      return
    }
    if (failed) fail(new Error(text))
    else say(text, true)
    updateSend()
  }

  dialog.addEventListener('close', () => {
    if (dialog.open) return
    current?.abort()
    directory = book = loaded = undefined
    secret.value = ''
  })
  menu.onclick = () => open()
  recipientRecord.onchange = showRecipient
  providerRecord.onchange = showProvider
  send.addEventListener('change', (event) => {
    if (event.target !== consent) consent.checked = false
    updateSend()
  })
  providerForm.addEventListener('input', syncProvider)

  send.onsubmit = (event) => {
    event.preventDefault()
    const { item, provider, recipient } = selection()
    if (busy || sending || !directory || !item || !provider || !recipient || !consent.checked) return
    const body = { bookId: book.id, bookFileId: item.id, providerId: provider.id, recipientId: recipient.id }
    if (standalone()) {
      body.providerRevision = provider.revision
      body.recipientEmail = recipient.email
      body.fileVersion = item.version
    }
    const job = sending = { text: `Sending ${item.filename} to ${address(recipient)}…`, epoch }
    consent.checked = false
    say(job.text)
    updateSend()
    api(base + '/send', { method: 'POST', ...jsonBody(body) })
      .then(read)
      .then((result) => finish(job, result.status === 'accepted'
        ? `The mail server accepted ${item.filename} for ${address(recipient)}. It may take a few minutes to arrive.`
        : `${item.filename} is queued for ${address(recipient)}.`),
      (error) => finish(job, error.name === 'TypeError'
        ? 'The connection dropped while sending. Check the inbox before trying again.' : error.message, true))
  }
  recipientForm.onsubmit = (event) => {
    event.preventDefault()
    const id = recipientRecord.value
    const body = { name: $('#delivery-recipient-name').value, email: $('#delivery-recipient-address').value,
      isDefault: $('#delivery-recipient-default').checked }
    run(() => call('/recipients' + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', body), async (recipient) => {
      await refresh({ recipientId: recipient.id })
      if (dialog.open) say('Recipient saved.', true)
    }, 'Saving recipient…')
  }
  $('#delivery-recipient-remove').onclick = () => {
    const recipient = directory?.recipients.find(({ id }) => String(id) === recipientRecord.value)
    if (!recipient || !window.confirm(`Remove ${address(recipient)} from saved recipients?`)) return
    run(() => call('/recipients/' + recipient.id, 'DELETE'), async () => {
      await refresh()
      if (dialog.open) say('Recipient removed.', true)
    }, 'Removing recipient…')
  }
  providerForm.onsubmit = (event) => {
    event.preventDefault()
    const id = providerRecord.value
    const body = Object.fromEntries(Object.entries(providerFields).map(([key, input]) => [
      key, input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value,
    ]))
    if (secret.value) body.password = secret.value
    secret.value = ''
    run(() => call('/providers' + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', body), async (provider) => {
      await refresh({ providerId: provider.id })
      if (dialog.open) say('Mail provider saved.', true)
    }, 'Saving mail provider…')
  }
  removeProvider.onclick = () => {
    if (!loaded) return
    confirmText.textContent = `Delete ${loaded.name}? Its stored password is erased`
      + (loaded.shared ? ' and accounts it is shared with can no longer send through it.' : '.')
    confirmBox.hidden = false
    removeProvider.setAttribute('aria-expanded', 'true')
    keepProvider.focus()
  }
  keepProvider.onclick = () => closeConfirm(true)
  confirmBox.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    closeConfirm(true)
  })
  confirmRemove.onclick = () => {
    const { id, name } = loaded
    run(() => call('/providers/' + id, 'DELETE'), async () => {
      providerRecord.value = ''
      await refresh()
      if (!dialog.open) return
      say(`${name} deleted.`, true)
      providerRecord.focus()
    }, 'Deleting mail provider…')
  }

  return {
    setPermission(permitted) { menu.hidden = !permitted },
    showBook(target, permitted) {
      bookButton.hidden = !permitted || !editions(target).length
      bookButton.onclick = () => open(target)
    },
    close() {
      epoch++
      notice = sending = undefined
      current?.abort()
      directory = book = loaded = undefined
      for (const form of [send, recipientForm, providerForm]) form.reset()
      for (const select of [file, sender, receiver, recipientRecord, providerRecord]) select.replaceChildren()
      status.textContent = consentText.textContent = confirmText.textContent = summary.textContent = ''
      dialog.close()
    },
  }
}
