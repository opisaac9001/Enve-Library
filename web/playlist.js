const REPEAT_LIMIT = 5000

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((child) => child != null))
  return node
}

function button(text, className, props = {}) {
  return el('button', { type: 'button', className: 'btn ' + className, textContent: text, ...props })
}

const titleOf = (item) => item.title || 'Untitled'
const entries = (count) => `${count} ${count === 1 ? 'entry' : 'entries'}`

export function playlistDialog({ apiJson, jsonBody, play }) {
  const heading = el('h2', { id: 'playlist-title', textContent: 'Playlist' })
  const reload = button('Reload', 'btn-ghost btn-small')
  const cancel = button('Cancel', 'btn-ghost btn-small', { hidden: true })
  const closeButton = button('Close', 'btn-ghost btn-small')
  const status = el('p', { className: 'playlist-status', role: 'status' })
  const summary = el('p', { className: 'playlist-summary' })
  const hint = el('p', {
    className: 'playlist-hint', id: 'playlist-hint',
    textContent: 'Play from any entry. Unfinished audiobooks resume. Completed recordings start again. Playback skips entries without audio.',
  })
  const locked = el('p', {
    className: 'playlist-hint', hidden: true,
    textContent: 'Some books in this collection aren’t available to you, so the order can’t be edited.',
  })
  const limit = el('p', {
    className: 'playlist-hint', hidden: true,
    textContent: `Playlists hold up to ${REPEAT_LIMIT} entries. Remove one to repeat another.`,
  })

  const moveLabel = el('span')
  const moveTarget = el('input', { type: 'number', min: '1', step: '1', required: true, inputMode: 'numeric', autocomplete: 'off' })
  const moveSubmit = el('button', { type: 'submit', className: 'btn btn-primary btn-small', textContent: 'Move' })
  const moveCancel = button('Cancel', 'btn-ghost btn-small')
  const moveForm = el('form', { className: 'playlist-move', hidden: true, 'aria-label': 'Move entry' },
    el('label', { className: 'playlist-move-field' }, moveLabel, moveTarget),
    el('div', { className: 'dialog-actions' }, moveSubmit, moveCancel))

  const list = el('ol', { className: 'admin-list playlist-items', 'aria-labelledby': 'playlist-title', 'aria-describedby': 'playlist-hint' })
  const empty = el('p', { className: 'playlist-empty', hidden: true, textContent: 'This collection has no books yet.' })
  const previous = button('Previous', 'btn-ghost btn-small')
  const next = button('Next', 'btn-ghost btn-small')
  const pageLabel = el('span', { 'aria-live': 'polite' })
  const pager = el('nav', { className: 'playlist-pager', 'aria-label': 'Playlist pages', hidden: true }, previous, pageLabel, next)

  const body = el('fieldset', { className: 'playlist-body' }, summary, hint, locked, limit, moveForm, list, empty, pager)
  const dialog = el('dialog', { className: 'admin-dialog playlist', 'aria-labelledby': 'playlist-title' },
    el('div', { className: 'admin-heading' },
      heading,
      el('div', { className: 'playlist-heading-actions' }, reload, cancel, closeButton)),
    status, body)
  document.body.append(dialog)

  let scope
  let request
  let busy = false
  let collectionId
  let data = null
  let moving = null
  let focusAfter = null

  const path = () => `/collections/${encodeURIComponent(collectionId)}/playlist`

  function say(message, tone) {
    status.textContent = message
    status.dataset.tone = tone ?? ''
  }

  function setBusy(on, cancellable = true) {
    busy = on
    body.disabled = on
    reload.disabled = on
    dialog.setAttribute('aria-busy', String(on))
    cancel.hidden = !(on && cancellable)
  }

  function describe(error) {
    if (error.status === 403 || error.status === 404) return 'This playlist is unavailable.'
    if (error.status === 413) return 'Choose a collection with up to 5,000 entries.'
    if (error.status === 400) return 'That change isn’t possible. Reload the playlist and try again.'
    if (error.status) return 'The playlist request failed. Try again.'
    return error.message || 'Something went wrong. Try again.'
  }

  function restoreFocus() {
    const wanted = focusAfter
    focusAfter = null
    if (!wanted) return
    const row = list.querySelector(`li[data-index="${wanted.index}"]`)
    const target = row?.querySelector(`[data-action="${wanted.control}"]:not(:disabled)`)
      ?? row?.querySelector('a') ?? list.querySelector('a') ?? closeButton
    target.focus()
  }

  async function run(action, { pending = 'Working…', cancellable = true, cancelled = 'Cancelled.', focus = null } = {}) {
    if (busy) return
    const session = scope
    const controller = new AbortController()
    const stop = () => controller.abort()
    session.signal.addEventListener('abort', stop, { once: true })
    request = controller
    focusAfter = focus
    setBusy(true, cancellable)
    say(pending)
    try {
      const message = await action(controller.signal, session)
      if (!session.signal.aborted) say(message ?? '')
    } catch (error) {
      if (!session.signal.aborted) say(controller.signal.aborted ? cancelled : describe(error), 'error')
    } finally {
      session.signal.removeEventListener('abort', stop)
      if (!session.signal.aborted) {
        setBusy(false)
        restoreFocus()
      }
    }
  }

  async function load(page, signal) {
    const result = await apiJson(`${path()}?page=${page}`, { signal })
    signal.throwIfAborted()
    show(result)
  }

  async function reloadStale(signal, message) {
    await load(data?.page ?? 0, signal)
    throw new Error(message)
  }

  function show(result) {
    data = result
    hideMove()
    heading.textContent = result.name || 'Playlist'
    summary.textContent = entries(result.total)
    locked.hidden = result.editable
    limit.hidden = !result.editable || result.total < REPEAT_LIMIT
    list.replaceChildren(...result.items.map(row))
    empty.hidden = result.items.length > 0
    const pages = Math.max(1, result.pages)
    pageLabel.textContent = `Page ${result.page + 1} of ${pages}`
    previous.disabled = result.page <= 0
    next.disabled = result.page >= pages - 1
    pager.hidden = pages < 2
  }

  function control(text, name, label, onclick, props = {}, className = 'btn-ghost btn-small') {
    const node = button(text, className, { 'aria-label': label, 'data-action': name, ...props })
    node.onclick = onclick
    return node
  }

  function row(item) {
    const position = item.index + 1
    const title = titleOf(item)
    const label = `${title}, entry ${position}`
    const link = el('a', { href: '#/book/' + encodeURIComponent(item.bookId), textContent: title })
    link.onclick = () => close()
    const meta = el('div', { className: 'playlist-meta' }, link,
      el('small', { textContent: item.audio ? 'Audio' : 'No audio · skipped during playback' }))
    const actions = el('div', { className: 'playlist-actions' })
    if (item.audio) actions.append(control('Play', 'play', `Play from ${label}`, () => start(item), {}, 'btn-primary btn-small'))
    if (data.editable) {
      actions.append(
        control('Up', 'up', `Move ${label} up`, () => edit(item, 'move', item.index - 1, 'up'), { disabled: item.index === 0 }),
        control('Down', 'down', `Move ${label} down`, () => edit(item, 'move', item.index + 1, 'down'), { disabled: item.index >= data.total - 1 }),
        control('Move…', 'move', `Move ${label} to another position`, () => showMove(item), { disabled: data.total < 2 }),
        control('Repeat', 'repeat', `Repeat ${label}`, () => edit(item, 'repeat'), { disabled: data.total >= REPEAT_LIMIT }),
        control('Remove', 'remove', `Remove ${label}`, () => remove(item)))
    }
    return el('li', { 'data-index': String(item.index) },
      el('span', { className: 'playlist-position', textContent: String(position) }), meta, actions)
  }

  function edit(item, action, to, focus) {
    const title = titleOf(item)
    const payload = { revision: data.revision, index: item.index, action }
    if (action === 'move') payload.to = to
    const target = action === 'move' ? to : action === 'repeat' ? item.index + 1 : item.index
    const done = action === 'move' ? `Moved “${title}” to position ${to + 1}.`
      : action === 'repeat' ? `Repeated “${title}” as entry ${item.index + 2}.`
        : `Removed “${title}” from position ${item.index + 1}.`
    run(async (signal) => {
      try {
        const result = await apiJson(path(), { method: 'PUT', signal, ...jsonBody(payload) })
        signal.throwIfAborted()
        show(result)
      } catch (error) {
        if (error.status !== 409) throw error
        await reloadStale(signal, 'This playlist changed since it was loaded. It has been reloaded — review it and try again.')
      }
      focusAfter = { index: Math.max(0, Math.min(target, data.total - 1)), control: focus }
      return done
    }, {
      pending: 'Saving…',
      cancelled: 'Cancelled. The change may already be saved — reload to check.',
      focus: { index: item.index, control: focus },
    })
  }

  function remove(item) {
    const title = titleOf(item)
    const repeated = data.items.some((other) => other !== item && other.bookId === item.bookId)
    if (!repeated && !window.confirm(`Remove “${title}” from position ${item.index + 1}? If this is its only entry, the book is also removed from ${data.name}.`)) return
    edit(item, 'remove', undefined, 'remove')
  }

  function start(item) {
    const revision = data.revision
    run(async (signal, session) => {
      try {
        await play(collectionId, item.index, revision, signal)
      } catch (error) {
        if (session.signal.aborted || error.status !== 409) throw error
        await reloadStale(signal, 'This playlist changed since it was loaded. It has been reloaded — choose where to start again.')
      }
      if (!session.signal.aborted) close()
    }, { pending: 'Starting playback…', cancellable: false, focus: { index: item.index, control: 'play' } })
  }

  function showMove(item) {
    moving = item
    moveLabel.textContent = `Move “${titleOf(item)}” from position ${item.index + 1} to position (1–${data.total})`
    moveTarget.max = String(data.total)
    moveTarget.value = String(item.index + 1)
    moveForm.hidden = false
    moveTarget.focus()
    moveTarget.select()
  }

  function hideMove() {
    moving = null
    moveForm.hidden = true
  }

  function dismissMove() {
    const item = moving
    hideMove()
    focusAfter = item && { index: item.index, control: 'move' }
    restoreFocus()
  }

  moveForm.onsubmit = (event) => {
    event.preventDefault()
    const item = moving
    const to = Number(moveTarget.value) - 1
    if (to === item.index) {
      dismissMove()
      say(`“${titleOf(item)}” is already at position ${to + 1}.`)
      return
    }
    hideMove()
    edit(item, 'move', to, 'move')
  }
  moveCancel.onclick = dismissMove
  moveForm.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    dismissMove()
  })

  function turn(page) {
    run((signal) => load(page, signal), { pending: 'Loading…', focus: { index: -1 } })
  }

  previous.onclick = () => turn(data.page - 1)
  next.onclick = () => turn(data.page + 1)
  reload.onclick = () => run(async (signal) => {
    await load(data?.page ?? 0, signal)
    return 'Playlist reloaded.'
  }, { pending: 'Loading…' })
  cancel.onclick = () => request?.abort()
  closeButton.onclick = () => close()
  dialog.addEventListener('close', () => scope?.abort())

  function open(id) {
    if (dialog.open && id === collectionId) return
    scope?.abort()
    scope = new AbortController()
    collectionId = id
    data = null
    hideMove()
    setBusy(false)
    heading.textContent = 'Playlist'
    summary.textContent = ''
    locked.hidden = true
    limit.hidden = true
    empty.hidden = true
    pager.hidden = true
    list.replaceChildren()
    say('')
    if (!dialog.open) dialog.showModal()
    run((signal) => load(0, signal), { pending: 'Loading…', focus: { index: -1 } })
  }

  function close() {
    scope?.abort()
    if (dialog.open) dialog.close()
  }

  return { open, close }
}
