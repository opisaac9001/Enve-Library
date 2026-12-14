const BASE = '/enve/api-keys'
const DAY = 86_400_000
const UNAVAILABLE = 'API keys are unavailable right now. Try again in a moment.'
const CHANGED = 'That key changed somewhere else. The list is up to date now.'

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const button = (textContent, kind, onclick) =>
  el('button', { type: onclick ? 'button' : 'submit', className: 'btn ' + kind, textContent, onclick })
const hint = (textContent, id) => el('p', { className: 'ak-hint', textContent, ...(id && { id }) })
const access = (download) => download
  ? 'Catalog, covers, original files, comic pages, PDFs and audio tracks'
  : 'Catalog, search, covers and audiobook manifests. No downloads'
const facts = (rows) => el('dl', { className: 'ak-facts' }, ...rows.flatMap(([term, value, mono]) =>
  [el('dt', { textContent: term }), el('dd', { textContent: value, translate: false, className: mono ? 'ak-mono' : '' })]))
const keyFacts = (key) => facts([
  ['Library', key.libraryName],
  ['Access', access(key.download)],
  ['Expires', date.format(key.expires)],
  ['Last used', key.lastUsed == null ? 'Never' : stamp.format(key.lastUsed)],
  ['Created', date.format(key.created)],
])
const expiryField = (input) => [el('label', { htmlFor: 'ak-days', textContent: 'Expires after (days, 1–365)' }), input]
const daysInput = () =>
  el('input', { type: 'number', id: 'ak-days', min: 1, max: 365, step: 1, value: 30, required: true, inputMode: 'numeric' })

export function apiKeys({ $, api, jsonBody }) {
  const dialog = $('#api-keys-dialog')
  const endpoint = new URL('api/v1', document.baseURI).href
  dialog.innerHTML = `<div class="ak-head"><h2 tabindex="-1">API keys</h2>
    <form method="dialog"><button class="btn btn-ghost">Close</button></form></div>
    <p class="ak-error" role="alert"></p><p class="ak-status" role="status"></p><fieldset class="ak-body"></fieldset>`
  const [heading, error, status, body] = ['h2', '.ak-error', '.ak-status', '.ak-body'].map((s) => $(s, dialog))
  let controller
  let data = null
  let busy = false

  const setBusy = (value) => {
    busy = value
    body.disabled = value
    dialog.setAttribute('aria-busy', value)
  }

  const focus = () => (body.querySelector('#ak-password') ?? heading).focus()
  const keyPath = (key) => '/' + encodeURIComponent(key.id)
  const replace = (id, next) => {
    data.items = data.items.map((item) => (item.id === id ? next : item))
  }

  function wipe() {
    for (const field of body.querySelectorAll('input, textarea')) field.value = ''
  }

  function render(title, ...nodes) {
    wipe()
    heading.textContent = title
    error.textContent = status.textContent = ''
    body.replaceChildren(...nodes)
  }

  async function run(path, options, done, pending) {
    if (busy) return
    const { signal } = controller
    const mutation = Boolean(options.method)
    if (mutation) {
      error.textContent = ''
      status.textContent = pending
    }
    setBusy(true)
    try {
      const response = await api(BASE + path, { ...options, signal })
      const result = response.status === 204 ? null : await response.json().catch(() => null)
      if (signal.aborted) return
      setBusy(false)
      if (!response.ok) return fail(response.status, result?.message, mutation)
      status.textContent = ''
      done(result)
    } catch {
      if (signal.aborted) return
      setBusy(false)
      fail(0, null, mutation)
    }
  }

  function fail(code, message, mutation) {
    if (mutation && (code === 404 || code === 409)) return load(message || CHANGED)
    error.textContent = (code && code < 500 && message) || UNAVAILABLE
    status.textContent = ''
    if (!mutation) body.replaceChildren(button('Try again', 'btn-ghost', () => load()))
    focus()
  }

  function load(note = '') {
    render('API keys')
    status.textContent = 'Loading…'
    run('', {}, (result) => {
      data = result
      showList()
      error.textContent = note
    })
  }

  function action(key, act, text, onclick, kind = 'btn-ghost') {
    const node = button(text, kind + ' btn-small', onclick)
    node.id = `ak-${act}-${key.id}`
    node.setAttribute('aria-label', `${text} ${key.label}`)
    return node
  }

  function row(key) {
    const expired = key.expires <= Date.now()
    const standing = expired ? 'Expired' : key.paused ? 'Paused' : 'Active'
    return el('li', { className: 'ak-key' },
      el('div', { className: 'ak-key-head' },
        el('h3', { textContent: key.label, translate: false }),
        el('span', { className: 'ak-badge ak-' + standing.toLowerCase(), textContent: standing })),
      keyFacts(key),
      el('div', { className: 'dialog-actions' },
        expired ? '' : action(key, 'pause', key.paused ? 'Resume' : 'Pause', () => togglePause(key)),
        expired ? '' : action(key, 'rotate', 'Rotate', () => showRotate(key)),
        action(key, 'revoke', 'Revoke', () => showRevoke(key), 'ak-danger')))
  }

  function showList(focusId) {
    const { libraries, items, maxKeys } = data
    const full = items.filter(key => key.expires > Date.now()).length >= maxKeys
    const create = button('New key', 'btn-primary btn-small', showCreate)
    create.id = 'ak-new'
    create.disabled = full || !libraries.length
    render('API keys',
      hint('A key lets another app read one library for you. Its secret is shown once, when you create or rotate it.'),
      facts([['Server address', endpoint, true], ['Header', 'Authorization: Bearer <key>', true]]),
      el('div', { className: 'ak-toolbar' },
        el('p', { className: 'ak-count', textContent: `${items.length} of ${maxKeys} keys` }), create),
      full ? hint('You’ve reached the key limit. Revoke a key you no longer use to add another.')
        : libraries.length ? '' : hint('You don’t have access to any libraries, so there’s nothing a key could read.'),
      items.length ? el('ul', { className: 'ak-list' }, ...items.map(row)) : hint('No API keys yet.'))
    const target = focusId && body.querySelector('#' + CSS.escape(focusId))
    if (target && !target.disabled) target.focus()
    else heading.focus()
  }

  function secureForm(fields, submitText, kind, back, submit) {
    const password = el('input', { type: 'password', id: 'ak-password', autocomplete: 'current-password', required: true })
    const form = el('form', { className: 'ak-form' }, ...fields,
      el('label', { htmlFor: 'ak-password', textContent: 'Current Enve password' }), password,
      el('div', { className: 'dialog-actions' }, button('Cancel', 'btn-ghost', () => showList(back)), button(submitText, kind)))
    form.onsubmit = (event) => {
      event.preventDefault()
      if (busy) return
      const value = password.value
      password.value = ''
      submit(value)
    }
    return form
  }

  function showCreate() {
    const { libraries, canDownload } = data
    const label = el('input', {
      type: 'text', id: 'ak-label', maxLength: 80, required: true, pattern: '.*\\S.*',
      title: 'Enter a name for this key', autocomplete: 'off', spellcheck: false,
    })
    label.setAttribute('aria-describedby', 'ak-label-hint')
    const library = el('select', { id: 'ak-library', required: true },
      el('option', { value: '', textContent: 'Choose a library' }),
      ...libraries.map(({ id, name }) => el('option', { value: id, textContent: name })))
    const download = canDownload ? el('input', { type: 'checkbox', id: 'ak-download' }) : null
    download?.setAttribute('aria-describedby', 'ak-download-hint')
    const days = daysInput()
    const summary = el('div')
    const update = () => summary.replaceChildren(facts([
      ['Library', library.value ? library.selectedOptions[0].textContent : 'Not chosen yet'],
      ['Access', access(Boolean(download?.checked))],
      ['Expires', days.validity.valid ? date.format(Date.now() + days.valueAsNumber * DAY) : 'Choose 1 to 365 days'],
    ]))

    const form = secureForm([
      el('label', { htmlFor: 'ak-label', textContent: 'Name' }), label,
      hint('Use the app’s name so you can recognize the key later.', 'ak-label-hint'),
      el('label', { htmlFor: 'ak-library', textContent: 'Library' }), library,
      download
        ? el('label', { className: 'ak-check', htmlFor: 'ak-download' }, download, 'Allow downloads')
        : '',
      hint(download
        ? 'Includes original files, comic pages, PDF documents and audio streaming.'
        : 'Your account allows catalog browsing only.', 'ak-download-hint'),
      ...expiryField(days),
      el('section', { className: 'ak-summary' }, el('h3', { textContent: 'This key will allow' }), summary),
    ], 'Create key', 'btn-primary', 'ak-new', (password) => run('', {
      method: 'POST',
      ...jsonBody({
        label: label.value.trim(),
        libraryId: Number(library.value),
        download: Boolean(download?.checked),
        days: days.valueAsNumber,
        password,
      }),
    }, ({ key, token }) => {
      data.items.unshift(key)
      showSecret(key, token, 'Copy your new key', 'ak-new')
    }, 'Creating key…'))
    form.addEventListener('input', update)
    update()
    render('New API key', form)
    label.focus()
  }

  function showRotate(key) {
    const days = daysInput()
    render(`Rotate ${key.label}`,
      el('p', { textContent: 'Rotating creates a new secret and stops the current one right away. Update every app that uses it. The library, downloads and paused setting stay the same.' }),
      keyFacts(key),
      secureForm(expiryField(days), 'Rotate key', 'ak-danger', `ak-rotate-${key.id}`, (password) => run(keyPath(key) + '/rotate', {
        method: 'POST',
        ...jsonBody({ revision: key.revision, password, days: days.valueAsNumber }),
      }, (result) => {
        replace(key.id, result.key)
        showSecret(result.key, result.token, 'Copy the replacement key', `ak-rotate-${result.key.id}`)
      }, 'Rotating key…')))
    focus()
  }

  function showRevoke(key) {
    const cancel = button('Cancel', 'btn-ghost', () => showList(`ak-revoke-${key.id}`))
    render(`Revoke ${key.label}?`,
      el('p', { textContent: 'Apps using this key lose access immediately. This can’t be undone.' }),
      keyFacts(key),
      el('div', { className: 'dialog-actions' }, cancel,
        button('Revoke key', 'ak-danger', () => run(keyPath(key), { method: 'DELETE' }, () => {
          data.items = data.items.filter((item) => item.id !== key.id)
          showList('ak-new')
          status.textContent = `${key.label} revoked.`
        }, 'Revoking…'))))
    cancel.focus()
  }

  function togglePause(key) {
    run(keyPath(key), {
      method: 'PATCH',
      ...jsonBody({ paused: !key.paused, revision: key.revision }),
    }, (next) => {
      replace(key.id, next)
      showList(`ak-pause-${next.id}`)
      status.textContent = next.paused
        ? `${next.label} paused. Apps can’t use it until you resume it.`
        : `${next.label} resumed.`
    }, key.paused ? 'Resuming…' : 'Pausing…')
  }

  function showSecret(key, token, title, back) {
    const field = el('textarea', {
      id: 'ak-token', className: 'ak-token', readOnly: true, rows: 3, value: token,
      spellcheck: false, autocomplete: 'off', translate: false,
    })
    field.setAttribute('aria-describedby', 'ak-token-warning')
    field.onfocus = () => field.select()
    render(title,
      el('p', {
        className: 'ak-warning', id: 'ak-token-warning',
        textContent: `This is the only time the key is shown. Store it in your app or password manager now. Anyone with it can access the catalog for ${key.libraryName}.`,
      }),
      el('label', { htmlFor: 'ak-token', textContent: 'API key' }), field,
      el('div', { className: 'dialog-actions' }, button('Copy key', 'btn-primary', () => copy(field))),
      facts([
        ['Server address', endpoint, true],
        ['Header', 'Authorization: Bearer <key>', true],
        ['Library', key.libraryName],
        ['Access', access(key.download)],
        ['Expires', date.format(key.expires)],
        ...(key.paused ? [['Status', 'Paused. Resume it before the app can connect.']] : []),
      ]),
      el('div', { className: 'dialog-actions' }, button('Done, I’ve stored it', 'btn-ghost', () => {
        field.value = ''
        showList(back)
        status.textContent = `The key for ${key.label} is hidden and can’t be shown again.`
      })))
    heading.focus()
  }

  async function copy(field) {
    const value = field.value
    const current = () => field.isConnected && field.value === value
    let copied = false
    try {
      await navigator.clipboard.writeText(value)
      copied = true
    } catch {
      if (!current()) return
      field.focus()
      field.select()
      try {
        copied = document.execCommand('copy')
      } catch {}
    }
    if (!current()) return
    status.textContent = copied
      ? 'Copied. Paste it into your app, then choose Done.'
      : 'Could not copy. Select the key and copy it manually.'
  }

  function reset() {
    controller?.abort()
    data = null
    setBusy(false)
    wipe()
    heading.textContent = 'API keys'
    error.textContent = status.textContent = ''
    body.replaceChildren()
  }

  function clear() {
    reset()
    dialog.close()
  }

  dialog.addEventListener('close', () => {
    if (!dialog.open) reset()
  })

  return {
    open() {
      reset()
      controller = new AbortController()
      if (!dialog.open) dialog.showModal()
      load()
    },
    clear,
  }
}
