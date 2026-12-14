const KINDS = {
  library: {
    base: '/enve/sources/library/live', originKey: 'readingImportOrigin', idPart: 'lib', label: 'Enve Library server',
    scope: (account) => `Use your own source account. Your history, notes and collections go to ${account}. Media stays on the source. Enve sends your password once and discards it.`,
  },
  grimmory: {
    base: '/enve/sources/grimmory/live', originKey: 'grimmoryReadingImportOrigin', idPart: 'grimmory', label: 'Grimmory server',
    scope: (account) => `Use your own Grimmory account with download permission. Review reading status, ratings, finish dates and private shelves for ${account}. Enve sends your password once and discards it.`,
  },
}
const CONNECT_ERRORS = {
  400: 'Enter your username and password for the source server.',
  403: 'The source server did not accept this username and password, or this import is not allowed for your account.',
  404: 'The source server is unavailable for this import.',
  408: 'The source server did not respond in time. Try again.',
  413: 'Your account on the source server has too many libraries to list.',
  429: 'Too many sign-in attempts or another import is running. Wait a moment, then try again.',
  502: 'The source server returned an unexpected response. Try again later.',
  503: 'The source server is unavailable. Try again later.',
  504: 'The source server did not respond in time. Try again.',
}
const PREVIEW_ERRORS = {
  400: 'The source server could not use this request. Sign in again and choose a library.',
  403: 'The source server refused this import. Sign in again.',
  404: 'The source sign-in expired or the library is unavailable. Sign in again.',
  408: 'The source server did not respond in time. Sign in again and try a smaller library.',
  409: 'The source library changed during the preview. Sign in again.',
  410: 'The source sign-in expired. Sign in again.',
  413: 'Your history in this source library is too large to import at once.',
  429: 'Another import is running. Wait for it to finish, then sign in again.',
  502: 'The source server returned an unexpected response. Sign in again later.',
  503: 'The source server is unavailable. Sign in again later.',
  504: 'The source server did not respond in time. Sign in again and try a smaller library.',
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((child) => child != null))
  return node
}

const mapped = (table, error) => error.status ? new Error(table[error.status] ?? 'The source server import failed. Try again.') : error

export function libraryHistorySource({ kind = 'library', prefix, api, jsonBody, state, perform, classes }) {
  const { base: BASE, originKey, idPart, label, scope } = KINDS[kind]
  const origin = () => {
    const value = state.user?.[originKey]
    return typeof value === 'string' && value.trim() ? value.trim() : ''
  }

  function field(control, text) {
    const id = control.id + '-label'
    control.setAttribute('aria-labelledby', id)
    return el('label', { className: classes.field, htmlFor: control.id }, el('span', { id, textContent: text }), control)
  }

  const originText = el('strong')
  const originNote = el('p', { className: classes.hint }, 'Source server · ', originText)
  const scopeNote = el('p', { className: classes.hint, id: `${prefix}-${idPart}-scope` })
  const username = el('input', {
    id: `${prefix}-${idPart}-user`, type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxLength: 256,
  })
  const password = el('input', {
    id: `${prefix}-${idPart}-password`, type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxLength: 2048,
  })
  username.setAttribute('aria-describedby', scopeNote.id)
  password.setAttribute('aria-describedby', scopeNote.id)
  const usernameField = field(username, 'Your username on the source server')
  const passwordField = field(password, 'Your password on the source server')
  const connectButton = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Sign in to source' })
  const credentials = [usernameField, passwordField, el('div', {}, connectButton)]

  const connectedText = el('p', { className: classes.hint })
  const disconnectButton = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Disconnect' })
  const sourceLibrary = el('select', { id: `${prefix}-${idPart}-source-library` })
  const sourceLibraryField = field(sourceLibrary, 'Source library')
  const connected = [connectedText, el('div', {}, disconnectButton), sourceLibraryField]
  const options = new Map()
  if (kind === 'grimmory') {
    for (const [field, suffix, text] of [
      ['includeSessions', 'sessions', 'Reading and listening sessions'],
      ['includeMarks', 'marks', 'Bookmarks, highlights and notes'],
      ['includePositions', 'positions', 'Reading and listening positions'],
    ]) {
      const input = el('input', { type: 'checkbox', id: prefix + '-grimmory-' + suffix })
      options.set(field, input)
      connected.push(el('label', { className: 'catalog-import-option' }, input, text))
    }
    connected.push(el('p', { className: classes.hint },
      'These options check each book and may take several minutes. Enve reads source files to verify locations. Highlights without a usable location keep their text for review.'))
  }

  const group = el('div', { className: classes.group }, originNote, scopeNote, ...credentials, ...connected)
  let session = null
  let epoch = 0

  function disconnect(held, keepalive = false) {
    if (!held || state.user !== held.owner) return
    api(`${BASE}/disconnect`, { method: 'POST', keepalive, ...jsonBody({ connection: held.connection }) }).catch(() => {})
  }

  function render() {
    for (const node of credentials) node.hidden = Boolean(session)
    for (const node of connected) node.hidden = !session
    if (!session) {
      sourceLibrary.replaceChildren()
      connectedText.textContent = ''
      return
    }
    sourceLibrary.replaceChildren(...session.libraries.map(({ id, name }) => new Option(name, String(id))))
    connectedText.textContent = session.libraries.length
      ? `Signed in to the source as ${session.username}. The connection lasts up to 15 minutes.`
      : `Signed in to the source as ${session.username}, but this account has no libraries there.`
  }

  function drop({ clearUser = true } = {}) {
    epoch++
    const held = session
    session = null
    password.value = ''
    for (const input of options.values()) input.checked = false
    if (clearUser) username.value = ''
    render()
    return held
  }

  function release(options) {
    disconnect(drop(options))
  }

  connectButton.onclick = () => perform(async (request) => {
    const user = username.value.trim()
    const secret = password.value
    if (!user || !secret) throw new Error('Enter your username and password for the source server.')
    release({ clearUser: false })
    const ticket = epoch
    const owner = state.user
    const body = jsonBody({ username: user, password: secret })
    let result
    try {
      result = await request(`${BASE}/libraries`, { method: 'POST', ...body })
    } catch (error) {
      throw mapped(CONNECT_ERRORS, error)
    }
    const held = { connection: result.connection, owner, username: result.username || user, libraries: result.libraries ?? [] }
    if (ticket !== epoch || state.user !== owner) {
      disconnect(held)
      throw new Error('The source sign-in was discarded. Sign in again.')
    }
    session = held
    render()
    setTimeout(() => sourceLibrary.focus())
    return held.libraries.length ? 'Choose the source library to preview.' : 'No libraries are available to this source account.'
  })

  username.oninput = () => {
    if (session) release({ clearUser: false })
  }
  password.onkeydown = (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    connectButton.click()
  }
  disconnectButton.onclick = () => {
    release({ clearUser: false })
    username.focus()
  }
  addEventListener('pagehide', () => disconnect(drop(), true))

  return {
    value: kind,
    label,
    fields: [group],
    allowed: () => Boolean(origin()),
    reset() {
      release()
      originText.textContent = origin()
      scopeNote.textContent = scope(state.user?.username || 'your current account')
    },
    check() {
      if (!session) return 'Sign in to the source server first.'
      if (!sourceLibrary.value) return 'Choose a source library.'
      return ''
    },
    async preview(request, destinationId) {
      const libraryId = sourceLibrary.value
      const selected = {}
      for (const [key, input] of options) if (input.checked) selected[key] = true
      const held = drop({ clearUser: false })
      try {
        return await request(BASE, { method: 'POST', ...jsonBody({ connection: held.connection, libraryId, destinationId, ...selected }) })
      } catch (error) {
        disconnect(held)
        throw mapped(PREVIEW_ERRORS, error)
      }
    },
  }
}
