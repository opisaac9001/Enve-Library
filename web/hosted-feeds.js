const BASE = '/enve/admin/hosted-feeds'
const MIN_DAYS = 1
const MAX_DAYS = 30
const DEFAULT_DAYS = 7
const MAX_TITLE = 200
const DAY = 86400000

const KINDS = { book: 'Book', collection: 'Collection', series: 'Series', podcast: 'Podcast' }

const ACCESS = 'Anyone who has this link can subscribe in a podcast or RSS app and download what it shares, without signing in, until it expires or is revoked. Share it only with people you trust.'
const ONCE = 'This link is shown only once. Copy it now. If you lose it, rotate the feed to get a new link.'

const VIEWS = {
  create: { heading: 'Share as RSS feed', primary: 'Create link', busy: 'Creating…', secondary: 'Cancel' },
  list: { heading: 'Hosted RSS feeds', secondary: 'Close' },
  renew: { heading: 'Renew feed', primary: 'Renew', busy: 'Renewing…', secondary: 'Back' },
  rotate: { heading: 'Rotate feed link', primary: 'Rotate link', busy: 'Rotating…', secondary: 'Back' },
  secret: { heading: 'Feed link', primary: 'Done' },
}

let sequence = 0

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children)
  return node
}

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function failure(status, action) {
  switch (status) {
    case 403:
      return 'Password not accepted, or you no longer have permission. Enter your library password and try again.'
    case 400:
      return 'The server rejected these values. Check the title and lifespan.'
    case 409:
      return 'The feed changed or the server reached its feed limit. Open Hosted RSS feeds to check.'
    case 422:
      return 'Choose a source with playable audio, up to 30 books and 300 tracks. Podcasts share saved episodes.'
    case 404:
      return action === 'create' ? 'This item is no longer available to share.' : 'This feed no longer exists.'
    case 429:
      return 'Too many attempts. Wait a moment and try again.'
    default:
      return action === 'load'
        ? 'Could not load feeds. Check your connection and try again.'
        : action === 'create' ? 'The server did not confirm creation. Check Hosted RSS feeds before trying again.'
          : 'The server did not confirm the change. Check your connection and try again.'
  }
}

function setError(input, error, text) {
  error.textContent = text
  if (text) input.setAttribute('aria-invalid', 'true')
  else input.removeAttribute('aria-invalid')
}

export function hostedFeeds({ api, apiJson, jsonBody, toast, state }) {
  const id = `hosted-feeds-${++sequence}`
  let ui = null
  let view = null
  let account = null
  let source = null
  let items = []
  let target = null
  let confirming = null
  let returnTo = null
  let busy = false
  let run = 0
  let controller = null

  function credentials(prefix) {
    const daysId = `${id}-${prefix}-days`
    const passwordId = `${id}-${prefix}-password`
    const days = el('input', {
      id: daysId, type: 'number', inputMode: 'numeric', min: MIN_DAYS, max: MAX_DAYS, step: 1,
      'aria-describedby': `${daysId}-hint ${daysId}-error`,
    })
    const daysHint = el('p', { id: `${daysId}-hint`, className: 'hosted-feeds-hint' })
    const daysError = el('p', { id: `${daysId}-error`, className: 'hosted-feeds-error' })
    const password = el('input', {
      id: passwordId, type: 'password', autocomplete: 'current-password', spellcheck: false,
      'aria-describedby': `${passwordId}-hint ${passwordId}-error`,
    })
    const passwordError = el('p', { id: `${passwordId}-error`, className: 'hosted-feeds-error' })

    const syncHint = () => {
      const n = Number(days.value)
      daysHint.textContent = Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS
        ? `${MIN_DAYS}–${MAX_DAYS} days. Expires around ${day.format(Date.now() + n * DAY)}.`
        : `${MIN_DAYS}–${MAX_DAYS} days.`
    }
    days.addEventListener('input', () => {
      setError(days, daysError, '')
      syncHint()
    })
    password.addEventListener('input', () => setError(password, passwordError, ''))

    return {
      password,
      node: el('div', { className: 'hosted-feeds-fields' },
        el('div', { className: 'hosted-feeds-field' },
          el('label', { htmlFor: daysId }, 'Lifespan in days'), days, daysHint, daysError),
        el('div', { className: 'hosted-feeds-field' },
          el('label', { htmlFor: passwordId }, 'Library password'), password,
          el('p', { id: `${passwordId}-hint`, className: 'hosted-feeds-hint' }, 'Confirms it is you. Cleared after each attempt.'),
          passwordError)),
      read() {
        const n = days.validity.badInput ? NaN : Number(days.value.trim())
        const daysOk = days.value.trim() !== '' && Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS
        setError(days, daysError, daysOk ? '' : `Enter a whole number from ${MIN_DAYS} to ${MAX_DAYS}.`)
        setError(password, passwordError, password.value ? '' : 'Enter your library password.')
        return { lifetimeDays: n, password: password.value, invalid: !daysOk ? days : !password.value ? password : null }
      },
      reset() {
        days.value = String(DEFAULT_DAYS)
        password.value = ''
        setError(days, daysError, '')
        setError(password, passwordError, '')
        syncHint()
      },
    }
  }

  function build() {
    const heading = el('h2', { id: `${id}-title`, tabIndex: -1 })
    const subtitle = el('p', { id: `${id}-subtitle`, className: 'hosted-feeds-subtitle' })
    const closeButton = el('button', { type: 'button', className: 'btn-icon hosted-feeds-close', 'aria-label': 'Close' }, '×')

    const titleId = `${id}-feed-title`
    const titleInput = el('input', {
      id: titleId, type: 'text', maxLength: MAX_TITLE, autocomplete: 'off', 'aria-describedby': `${titleId}-error`,
    })
    const titleError = el('p', { id: `${titleId}-error`, className: 'hosted-feeds-error' })
    const sourceKind = el('span', { className: 'hosted-feeds-kind' })
    const sourceTitle = el('strong')
    const sourcePolicy = el('p', { className: 'hosted-feeds-note', hidden: true })
    const createFields = credentials('create')
    const createView = el('section', { className: 'hosted-feeds-step', 'aria-label': 'New feed' },
      el('p', { className: 'hosted-feeds-source' }, el('span', { className: 'hosted-feeds-label' }, 'Sharing'), sourceTitle, sourceKind),
      el('div', { className: 'hosted-feeds-field' }, el('label', { htmlFor: titleId }, 'Feed title'), titleInput, titleError),
      createFields.node,
      sourcePolicy,
      el('p', { className: 'hosted-feeds-note' }, ACCESS))
    titleInput.addEventListener('input', () => setError(titleInput, titleError, ''))

    const listStatus = el('p', { className: 'hosted-feeds-status', role: 'status' })
    const list = el('ul', { className: 'hosted-feeds-list', 'aria-labelledby': heading.id })
    const retry = el('button', { type: 'button', className: 'btn btn-ghost btn-small', hidden: true }, 'Try again')
    const listView = el('section', { className: 'hosted-feeds-step', 'aria-label': 'Feeds' }, listStatus, retry, list)

    const manageTitle = el('strong')
    const manageMeta = el('span', { className: 'hosted-feeds-hint' })
    const manageExplain = el('p', { className: 'hosted-feeds-note' })
    const manageFields = credentials('manage')
    const manageView = el('section', { className: 'hosted-feeds-step', 'aria-label': 'Change feed' },
      el('p', { className: 'hosted-feeds-source' }, manageTitle, manageMeta),
      manageExplain, manageFields.node)

    const urlId = `${id}-url`
    const url = el('input', { id: urlId, type: 'text', readOnly: true, spellcheck: false, autocomplete: 'off', className: 'hosted-feeds-url' })
    const copy = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Copy')
    const copyStatus = el('p', { className: 'hosted-feeds-hint', role: 'status' })
    const secretExpires = el('p', { className: 'hosted-feeds-hint' })
    const secretView = el('section', { className: 'hosted-feeds-step', 'aria-label': 'Feed link' },
      el('p', { className: 'hosted-feeds-note is-warning' }, ONCE),
      el('div', { className: 'hosted-feeds-field' },
        el('label', { htmlFor: urlId }, 'Feed link'),
        el('div', { className: 'hosted-feeds-copy' }, url, copy),
        copyStatus),
      secretExpires,
      el('p', { className: 'hosted-feeds-note' }, ACCESS))
    url.addEventListener('focus', () => url.select())

    const message = el('p', { className: 'hosted-feeds-message', role: 'alert' })
    const secondary = el('button', { type: 'button', className: 'btn btn-ghost' })
    const primary = el('button', { type: 'submit', className: 'btn btn-primary' })
    const form = el('form', { className: 'hosted-feeds-form', noValidate: true },
      el('header', { className: 'hosted-feeds-header' }, el('div', {}, heading, subtitle), closeButton),
      el('div', { className: 'hosted-feeds-body' }, createView, listView, manageView, secretView),
      el('footer', { className: 'hosted-feeds-footer' }, message, el('div', { className: 'hosted-feeds-actions' }, secondary, primary)))
    const dialog = el('dialog', { className: 'hosted-feeds', 'aria-labelledby': heading.id, 'aria-describedby': subtitle.id }, form)

    ui = {
      dialog, form, heading, subtitle, closeButton, message, primary, secondary,
      titleInput, titleError, sourceKind, sourceTitle, sourcePolicy, createFields,
      createView, listView, listStatus, list, retry,
      manageView, manageTitle, manageMeta, manageExplain, manageFields,
      secretView, url, copy, copyStatus, secretExpires,
    }

    closeButton.addEventListener('click', requestClose)
    secondary.addEventListener('click', () => {
      if (busy) return
      if (view === 'renew' || view === 'rotate') showList()
      else requestClose()
    })
    retry.addEventListener('click', loadList)
    copy.addEventListener('click', copyLink)
    list.addEventListener('click', onListClick)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      if (busy) return
      if (view === 'create') submitCreate()
      else if (view === 'renew' || view === 'rotate') submitManage(view === 'rotate')
      else if (view === 'secret') finishSecret()
    })
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault()
      requestClose()
    })
    dialog.addEventListener('close', () => {
      controller?.abort()
      run++
      setBusy(false)
      wipe()
      items = []
      target = null
      confirming = null
      source = null
      account = null
      ui.list.replaceChildren()
    })
    document.body.append(dialog)
  }

  function wipe() {
    ui.createFields.password.value = ''
    ui.manageFields.password.value = ''
    ui.url.value = ''
    ui.copyStatus.textContent = ''
  }

  function begin() {
    controller?.abort()
    controller = new AbortController()
    return { token: ++run, signal: controller.signal }
  }

  const current = (token) => token === run && ui.dialog.open && state.user === account

  function setBusy(value) {
    busy = value
    ui.dialog.setAttribute('aria-busy', String(value))
    for (const control of ui.form.elements) control.disabled = value
    const config = VIEWS[view]
    if (config?.primary) ui.primary.textContent = value ? config.busy ?? config.primary : config.primary
  }

  function show(next) {
    view = next
    const config = VIEWS[next]
    ui.createView.hidden = next !== 'create'
    ui.listView.hidden = next !== 'list'
    ui.manageView.hidden = next !== 'renew' && next !== 'rotate'
    ui.secretView.hidden = next !== 'secret'
    if (next !== 'secret') {
      ui.url.value = ''
      ui.copyStatus.textContent = ''
    }
    ui.heading.textContent = config.heading
    ui.primary.hidden = !config.primary
    ui.primary.textContent = config.primary ?? ''
    ui.secondary.hidden = !config.secondary
    ui.secondary.textContent = config.secondary ?? ''
    ui.message.textContent = ''
    ui.form.querySelector('.hosted-feeds-body').scrollTop = 0
  }

  function close() {
    if (!ui?.dialog.open) return
    wipe()
    ui.dialog.close()
  }

  function requestClose() {
    if (!busy) close()
  }

  function showList() {
    target = null
    confirming = null
    returnTo = null
    ui.manageFields.password.value = ''
    show('list')
    renderList()
    ui.heading.focus()
  }

  async function loadList() {
    const { token, signal } = begin()
    items = []
    confirming = null
    renderList('loading')
    try {
      const data = await apiJson(BASE, { signal })
      if (!current(token)) return
      items = data.items
      renderList()
    } catch (error) {
      if (!current(token)) return
      renderList(error.status === 403 ? 'forbidden' : 'failed')
    }
  }

  function renderList(status) {
    ui.retry.hidden = status !== 'failed'
    if (status) {
      ui.subtitle.textContent = ''
      ui.list.replaceChildren()
      ui.listStatus.textContent = status === 'loading' ? 'Loading feeds…'
        : status === 'forbidden' ? 'Only library admins can manage hosted feeds.'
          : failure(undefined, 'load')
      return
    }
    const now = Date.now()
    const live = items.filter((item) => item.expires > now).length
    ui.subtitle.textContent = items.length
      ? `${items.length} ${items.length === 1 ? 'feed' : 'feeds'}${live < items.length ? ` · ${items.length - live} expired` : ''}`
      : ''
    ui.listStatus.textContent = items.length
      ? ''
      : 'No hosted feeds. Share a book, series, collection or podcast from its page to create one.'
    ui.list.replaceChildren(...items.map((item, index) => row(item, `${id}-item-${index}`, now)))
  }

  function action(item, name, label, describedBy, className = 'btn btn-ghost btn-small') {
    return el('button', {
      type: 'button', className, 'data-action': name, 'data-feed': String(item.id), 'aria-describedby': describedBy,
    }, label)
  }

  function row(item, rowId, now) {
    const expired = item.expires <= now
    const text = el('div', { className: 'hosted-feeds-item-text' },
      el('h3', { id: rowId }, item.title),
      el('p', {}, `${KINDS[item.kind] ?? item.kind} · ${item.sourceTitle}`),
      el('p', { className: expired ? 'hosted-feeds-expired' : '' }, `${expired ? 'Expired' : 'Expires'} ${when.format(item.expires)}`),
      item.paused && !expired ? el('p', { className: 'hosted-feeds-expired' }, 'Authorization ended. Renew the feed to restore access.') : '',
      item.isOwner ? '' : el('p', { className: 'hosted-feeds-hint' }, 'Only its creator can renew or rotate this feed.'))
    if (confirming === item.id) {
      const promptId = `${rowId}-confirm`
      return el('li', { className: 'hosted-feeds-item is-confirming' }, text,
        el('div', { className: 'hosted-feeds-confirm', role: 'group', 'aria-labelledby': promptId },
          el('p', { id: promptId }, 'Revoke this feed? Its link stops working immediately for everyone.'),
          el('div', { className: 'hosted-feeds-item-actions' },
            action(item, 'keep', 'Keep feed', rowId),
            action(item, 'confirm-revoke', 'Revoke', rowId, 'btn btn-small hosted-feeds-danger'))))
    }
    return el('li', { className: `hosted-feeds-item${expired ? ' is-expired' : ''}` }, text,
      el('div', { className: 'hosted-feeds-item-actions' },
        item.isOwner ? action(item, 'renew', 'Renew', rowId) : '',
        item.isOwner ? action(item, 'rotate', 'Rotate link', rowId) : '',
        action(item, 'revoke', 'Revoke', rowId, 'btn btn-small hosted-feeds-revoke')))
  }

  function focusAction(item, name) {
    for (const button of ui.list.querySelectorAll(`[data-action="${name}"]`)) {
      if (button.dataset.feed === String(item.id)) return button.focus()
    }
    ui.heading.focus()
  }

  function onListClick(event) {
    const button = event.target.closest('button[data-action]')
    if (!button || busy) return
    const item = items.find((x) => String(x.id) === button.dataset.feed)
    if (!item) return
    ui.message.textContent = ''
    switch (button.dataset.action) {
      case 'renew':
      case 'rotate':
        return openManage(item, button.dataset.action)
      case 'revoke':
        confirming = item.id
        renderList()
        return focusAction(item, 'keep')
      case 'keep':
        confirming = null
        renderList()
        return focusAction(item, 'revoke')
      case 'confirm-revoke':
        return revoke(item)
    }
  }

  function openManage(item, mode) {
    target = item
    show(mode)
    ui.subtitle.textContent = ''
    ui.manageTitle.textContent = item.title
    ui.manageMeta.textContent = `${KINDS[item.kind] ?? item.kind} · ${item.sourceTitle} · ${item.expires <= Date.now() ? 'expired' : 'expires'} ${when.format(item.expires)}`
    ui.manageExplain.classList.toggle('is-warning', mode === 'rotate')
    ui.manageExplain.textContent = mode === 'rotate'
      ? 'Creates a new link and stops the current one immediately. Anyone using the old link will need the new one, which is shown only once.'
      : 'Keeps the current link working. The new lifespan counts from now.'
    ui.manageFields.reset()
    ui.manageFields.node.querySelector('input').focus()
  }

  async function revoke(item) {
    const { token, signal } = begin()
    setBusy(true)
    let status
    try {
      const res = await api(`${BASE}/${encodeURIComponent(item.id)}`, { method: 'DELETE', signal })
      status = res.status
      if (!res.ok) res.body?.cancel().catch(() => {})
    } catch (error) {
      if (!current(token)) return
      setBusy(false)
      renderList()
      ui.message.textContent = failure(error.status, 'revoke')
      return focusAction(item, 'confirm-revoke')
    }
    if (!current(token)) return
    setBusy(false)
    if (status < 300 || status === 404) {
      items = items.filter((x) => x.id !== item.id)
      confirming = null
      renderList()
      ui.heading.focus()
      toast(`Revoked “${item.title}”`)
      return
    }
    renderList()
    ui.message.textContent = failure(status, 'revoke')
    focusAction(item, 'confirm-revoke')
  }

  async function submitCreate() {
    const title = ui.titleInput.value.trim()
    setError(ui.titleInput, ui.titleError, title ? '' : 'Enter a title for the feed.')
    const { lifetimeDays, password, invalid } = ui.createFields.read()
    const first = title ? invalid : ui.titleInput
    if (first) {
      ui.message.textContent = 'Fix the highlighted fields first.'
      return first.focus()
    }
    const body = source.kind === 'series'
      ? { kind: 'series', series: source.series, seriesLabel: source.seriesLabel, libraryId: source.libraryId }
      : { kind: source.kind, sourceId: source.id }
    Object.assign(body, { title, lifetimeDays, password })
    ui.createFields.password.value = ''

    const { token, signal } = begin()
    setBusy(true)
    ui.message.textContent = ''
    try {
      const data = await apiJson(BASE, { method: 'POST', ...jsonBody(body), signal })
      if (!current(token)) return
      setBusy(false)
      showSecret(data, null)
    } catch (error) {
      if (!current(token)) return
      setBusy(false)
      ui.message.textContent = failure(error.status, 'create')
      if (error.status === 403) ui.createFields.password.focus()
    }
  }

  async function submitManage(rotate) {
    const { lifetimeDays, password, invalid } = ui.manageFields.read()
    if (invalid) {
      ui.message.textContent = 'Fix the highlighted fields first.'
      return invalid.focus()
    }
    ui.manageFields.password.value = ''
    const item = target
    const { token, signal } = begin()
    setBusy(true)
    ui.message.textContent = ''
    try {
      const data = await apiJson(`${BASE}/${encodeURIComponent(item.id)}`, {
        method: 'PATCH', ...jsonBody({ password, lifetimeDays, rotate }), signal,
      })
      if (!current(token)) return
      const { url, ...updated } = data
      items = items.map((x) => (x.id === item.id ? updated : x))
      setBusy(false)
      if (rotate) return showSecret(data, 'list')
      showList()
      toast(`Renewed until ${when.format(updated.expires)}`)
    } catch (error) {
      if (!current(token)) return
      setBusy(false)
      if (error.status === 404) {
        items = items.filter((x) => x.id !== item.id)
        showList()
        ui.message.textContent = failure(404, 'manage')
        return
      }
      ui.message.textContent = failure(error.status, 'manage')
      if (error.status === 403) ui.manageFields.password.focus()
    }
  }

  function showSecret(data, back) {
    returnTo = back
    show('secret')
    ui.subtitle.textContent = data.title
    ui.url.value = data.url
    ui.secretExpires.textContent = `Expires ${when.format(data.expires)}.`
    ui.heading.focus()
  }

  function finishSecret() {
    if (returnTo === 'list') showList()
    else close()
  }

  async function copyLink() {
    const link = ui.url.value
    let copied = false
    try {
      await navigator.clipboard.writeText(link)
      copied = true
    } catch {
      if (!ui.dialog.open || view !== 'secret' || ui.url.value !== link) return
      ui.url.focus()
      ui.url.select()
      try {
        copied = document.execCommand('copy')
      } catch {}
    }
    if (view !== 'secret' || ui.url.value !== link) return
    ui.copyStatus.textContent = copied ? 'Copied to clipboard.' : 'Could not copy. The link is selected; copy it manually.'
  }

  return {
    open(from) {
      if (ui?.dialog.open) return
      if (!ui) build()
      account = state.user
      source = from ?? null
      items = []
      target = null
      confirming = null
      returnTo = null
      if (source) {
        show('create')
        ui.subtitle.textContent = ''
        ui.sourceTitle.textContent = source.title
        ui.sourceKind.textContent = KINDS[source.kind] ?? source.kind
        const group = ['collection', 'series'].includes(source.kind)
        ui.sourcePolicy.hidden = !group && source.kind !== 'podcast'
        ui.sourcePolicy.textContent = group
          ? 'New audiobooks in this group appear automatically. Keep the group within 30 books and 300 tracks to keep the feed available.'
          : 'Listeners can play episodes while those copies are saved on the server.'
        ui.titleInput.value = source.title
        setError(ui.titleInput, ui.titleError, '')
        ui.createFields.reset()
        ui.dialog.showModal()
        ui.titleInput.focus()
      } else {
        show('list')
        ui.dialog.showModal()
        ui.heading.focus()
        loadList()
      }
    },
    close,
  }
}
