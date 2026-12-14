const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

const PROTOCOLS = { kobo: 'Kobo', koreader: 'KOReader' }
const METHODS = { binary: 'Binary link', filename: 'Filename link' }

const STATES = {
  synced: ['done', 'Received', () => 'This reader confirmed it has the highlight.'],
  offered: ['wait', 'Awaiting confirmation', () => 'Waiting for the reader to confirm on its next sync.'],
  pending: ['wait', 'Ready to send', () => 'Goes out the next time this reader syncs.'],
  queued: ['wait', 'Retry queued', () => 'Enve will try again the next time this reader syncs.'],
  disabled: [
    'action',
    'Sharing off',
    (p) =>
      p === 'kobo'
        ? 'Turn on sharing in Reader connections → Kobo → Highlights & notes.'
        : 'Turn on Highlights and notes in this book’s Link to KOReader.',
  ],
  unlinked: ['action', 'Not linked', () => 'Open the book and choose Link to KOReader.'],
  download: ['action', 'Not downloaded', () => 'Download the book from the Kobo shelf on this reader.'],
  shelf: ['action', 'Not on a Kobo shelf', () => 'Add the book to a Kobo shelf in Reader connections, then sync.'],
  kepub: ['action', 'Needs KEPUB', () => 'Set Book format to Convert to KEPUB, then download the book again.'],
  replacement: ['action', 'Confirm new copy', () => 'Confirm the copy in Reader connections → Kobo sync → Replaced books.'],
  edition: [
    'action',
    'Different edition',
    (p) =>
      p === 'kobo'
        ? 'Download the current edition from the Kobo shelf.'
        : 'Link KOReader to the current edition of this book.',
  ],
  unplaced: ['action', 'Needs exact passage', () => 'Use Find passage in Notebook to attach the highlight.'],
  unmatched: ['action', 'No match on reader', () => 'This reader’s copy has no verifiable match. Check that it is the same edition.'],
  unavailable: ['problem', 'Temporarily unavailable', () => 'Refresh in a few minutes.'],
}
const UNKNOWN = ['problem', 'Unknown', () => 'Refresh to check again.']

export const canSync = (item) => ['epub', 'kepub'].includes(String(item.jumpFileFormat ?? '').toLowerCase())

const clock = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function highlightSync({ apiJson, jsonBody, state }) {
  let session = null

  function open(item, { stale, onGone, restoreFocus }) {
    if (session) return
    const s = {
      id: item.id,
      account: state.user?.id,
      stale,
      onGone,
      restoreFocus,
      controller: new AbortController(),
      updatedAt: item.updatedAt,
      run: 0,
      busy: false,
      gone: false,
    }
    session = s

    const dialog = el('dialog', 'hs-dialog')
    dialog.setAttribute('aria-labelledby', 'hs-title')
    const head = el('header', 'hs-head')
    const title = el('h2', null, 'Sync details')
    title.id = 'hs-title'
    const dismiss = el('button', 'hs-close', '×')
    dismiss.type = 'button'
    dismiss.setAttribute('aria-label', 'Close')
    head.append(title, dismiss)

    const body = el('div', 'hs-body')
    const book = el('p', 'hs-book', item.bookTitle || 'Untitled')
    const quote = el('blockquote', 'hs-quote', item.text)
    const place = el('p', 'hs-place')
    const timing = el('p', 'hs-timing', 'Readers collect changes the next time they sync with Enve.')
    const summary = el('p', 'hs-summary', 'Checking readers…')
    summary.tabIndex = -1
    summary.setAttribute('role', 'status')
    const rows = el('ul', 'hs-rows')
    rows.setAttribute('aria-label', 'Readers')
    const error = el('p', 'hl-error hs-error')
    error.setAttribute('role', 'alert')
    body.append(book, quote, place, timing, summary, rows, error)

    const foot = el('footer', 'hs-foot')
    const refresh = el('button', 'btn btn-ghost', 'Refresh')
    refresh.type = 'button'
    const done = el('button', 'btn btn-primary', 'Close')
    done.type = 'button'
    foot.append(refresh, done)

    dialog.append(head, body, foot)
    s.ui = { dialog, place, summary, rows, error, refresh, done }

    const close = () => dialog.open && dialog.close()
    s.close = close
    dismiss.onclick = done.onclick = close
    refresh.onclick = () => load(s)
    s.onHash = close
    dialog.addEventListener('close', () => end(s), { once: true })
    addEventListener('hashchange', s.onHash)

    paintPlace(s, item.positionStatus)
    document.body.append(dialog)
    dialog.showModal()
    load(s)
  }

  function end(s) {
    if (session !== s) return
    session = null
    s.run++
    s.controller.abort()
    removeEventListener('hashchange', s.onHash)
    s.ui.dialog.remove()
    s.ui = null
    if (s.gone) s.onGone()
    s.restoreFocus()
  }

  function alive(s) {
    if (session !== s || !s.ui.dialog.open) return false
    if (s.stale() || state.user?.id !== s.account) {
      s.close()
      return false
    }
    return true
  }

  function setBusy(s, busy) {
    s.busy = busy
    const { dialog, refresh, rows } = s.ui
    dialog.setAttribute('aria-busy', String(busy))
    refresh.hidden = s.gone
    refresh.textContent = busy ? 'Checking…' : 'Refresh'
    for (const button of [refresh, ...rows.querySelectorAll('button')]) button.setAttribute('aria-disabled', String(busy))
  }

  async function load(s, notice = '') {
    if (s.busy || s.gone || !alive(s)) return
    const run = ++s.run
    setBusy(s, true)
    s.ui.error.textContent = ''
    try {
      const result = await apiJson('/annotations/' + encodeURIComponent(s.id) + '/sync', {
        signal: s.controller.signal,
      })
      if (run !== s.run || !alive(s)) return
      paint(s, result, notice)
    } catch (failure) {
      if (run !== s.run || !alive(s)) return
      fail(s, failure, 'Could not load sync details.')
    } finally {
      if (run === s.run && session === s) setBusy(s, false)
    }
  }

  async function retry(s, item) {
    if (s.busy || s.gone || !alive(s)) return
    const run = ++s.run
    setBusy(s, true)
    s.ui.error.textContent = ''
    try {
      const result = await apiJson('/annotations/' + encodeURIComponent(s.id) + '/sync/retry', {
        method: 'POST',
        signal: s.controller.signal,
        ...jsonBody({ retryToken: item.retryToken, expectedUpdatedAt: s.updatedAt }),
      })
      if (run !== s.run || !alive(s)) return
      paint(s, result, 'Retry queued for ' + (item.label || 'this reader') + '.')
    } catch (failure) {
      if (run !== s.run || !alive(s)) return
      if (failure.status === 409) {
        setBusy(s, false)
        return load(s, 'Statuses changed. Showing the latest.')
      }
      fail(s, failure, 'Could not queue the retry.')
    } finally {
      if (run === s.run && session === s) setBusy(s, false)
    }
  }

  function fail(s, failure, message) {
    if (failure.name === 'AbortError') return
    const { summary, rows, error, done } = s.ui
    if (failure.status === 403 || failure.status === 404) {
      s.gone = true
      rows.replaceChildren()
      summary.textContent = ''
      error.textContent =
        failure.status === 403 ? 'Access to this book has changed.' : 'This highlight is no longer available.'
      done.focus()
      return
    }
    summary.textContent = 'Could not confirm the latest status.'
    error.textContent = failure.status ? message + ' Try again.' : 'Could not reach the library. Check your connection and try again.'
  }

  function paintPlace(s, status) {
    s.ui.place.textContent =
      status === 'exact' ? 'Exact location' : 'Approximate location. Readers need the exact passage.'
    s.ui.place.classList.toggle('is-approximate', status !== 'exact')
  }

  function paint(s, result, notice) {
    s.updatedAt = result.updatedAt
    paintPlace(s, result.positionStatus)
    const items = Array.isArray(result.items) ? result.items : []
    const focused = s.ui.rows.contains(document.activeElement)
    if (!items.length) {
      s.ui.rows.replaceChildren(
        el('li', 'hs-empty', 'No paired readers can receive this highlight. Pair a Kobo or KOReader in Reader connections.'),
      )
    } else {
      s.ui.rows.replaceChildren(...items.map((entry) => row(s, entry)))
    }
    const received = items.filter((entry) => entry.state === 'synced').length
    const parts = []
    if (notice) parts.push(notice)
    if (items.length) parts.push(received + ' of ' + items.length + (items.length === 1 ? ' connection confirmed' : ' connections confirmed'))
    parts.push('Checked ' + clock())
    s.ui.summary.textContent = parts.join(' · ')
    if (focused) s.ui.summary.focus({ preventScroll: true })
  }

  function row(s, entry) {
    const [tone, label, next] = STATES[entry.state] ?? UNKNOWN
    const name = entry.label || PROTOCOLS[entry.protocol] || 'Reader'
    const item = el('li', 'hs-row is-' + tone)

    const who = el('div', 'hs-who')
    who.append(el('span', 'hs-device', name))
    const kind = [PROTOCOLS[entry.protocol] ?? 'Reader']
    if (entry.protocol === 'koreader' && METHODS[entry.method]) kind.push(METHODS[entry.method])
    who.append(el('span', 'hs-kind', kind.join(' · ')))

    const state = el('span', 'hs-state', label)
    const detail = el('p', 'hs-next', next(entry.protocol))
    item.append(who, state, detail)

    if (typeof entry.retryToken === 'string' && entry.retryToken) {
      const again = el('button', 'btn btn-ghost btn-small hs-retry', entry.state === 'synced' ? 'Send again' : 'Retry sync')
      again.type = 'button'
      again.setAttribute('aria-label', again.textContent + ' to ' + name + (entry.method ? ' via ' + METHODS[entry.method] : ''))
      again.setAttribute('aria-disabled', String(s.busy))
      again.onclick = () => retry(s, entry)
      item.append(again)
    }
    return item
  }

  return { open }
}
