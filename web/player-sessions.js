const BASE = '/enve/player-sessions'
const PER_PAGE = 10
const UNAVAILABLE = 'Player sign-ins are unavailable right now. Try again in a moment.'
const GONE = 'That sign-in had already ended. The list is up to date now.'
const PROTOCOLS = { silo: 'Silo', audiobookshelf: 'Audiobookshelf' }

const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const button = (textContent, kind, onclick) => el('button', { type: 'button', className: 'btn ' + kind, textContent, onclick })
const facts = (rows) => el('dl', { className: 'ak-facts' }, ...rows.flatMap(([term, value]) =>
  [el('dt', { textContent: term }), el('dd', { textContent: value })]))

export function playerSessions({ $, api }) {
  const dialog = $('#player-sessions-dialog')
  dialog.innerHTML = `<div class="ak-head"><h2 tabindex="-1">Player sign-ins</h2>
    <form method="dialog"><button class="btn btn-ghost">Close</button></form></div>
    <p class="ak-error" role="alert"></p><p class="ak-status" role="status"></p><fieldset class="ak-body"></fieldset>`
  const [heading, error, status, body] = ['h2', '.ak-error', '.ak-status', '.ak-body'].map((s) => $(s, dialog))
  let controller
  let page = 0
  let busy = false

  const setBusy = (value) => {
    busy = value
    body.disabled = value
    dialog.setAttribute('aria-busy', value)
  }

  async function request(path, options = {}) {
    const { signal } = controller
    setBusy(true)
    try {
      const response = await api(BASE + path, { ...options, signal })
      const result = await response.json().catch(() => null)
      if (signal.aborted) return null
      setBusy(false)
      return { code: response.status, ok: response.ok, result }
    } catch {
      if (signal.aborted) return null
      setBusy(false)
      return { code: 0, ok: false, result: null }
    }
  }

  const message = ({ code, result }) => (code && code < 500 && result?.message) || UNAVAILABLE

  async function load(target = page, note = '', done = '') {
    if (busy) return
    error.textContent = ''
    status.textContent = 'Loading…'
    const reply = await request(`?page=${target}&itemsPerPage=${PER_PAGE}`)
    if (!reply) return
    if (!reply.ok || !Array.isArray(reply.result?.sessions)) {
      error.textContent = message(reply)
      status.textContent = ''
      body.replaceChildren(button('Try again', 'btn-ghost', () => load()))
      return heading.focus()
    }
    const { sessions, total, numPages } = reply.result
    if (!sessions.length && target > 0) return load(Math.max(0, Math.min(target, numPages) - 1), note, done)
    page = target
    error.textContent = note
    status.textContent = done
    render(sessions, total, numPages)
    dialog.scrollTop = 0
    heading.focus()
  }

  function render(sessions, total, numPages) {
    const nav = (text, to, off) => Object.assign(button(text, 'btn-ghost btn-small', () => load(to)), { disabled: off })
    body.replaceChildren(
      el('p', { className: 'ak-hint', textContent: 'Each sign-in belongs to a player connected through Silo or Audiobookshelf.' }),
      el('p', { className: 'ak-count', textContent: `${total} active sign-in${total === 1 ? '' : 's'}` }),
      sessions.length ? el('ul', { className: 'ak-list' }, ...sessions.map(row)) : el('p', { className: 'ak-hint', textContent: 'No players are signed in.' }),
      numPages > 1 ? el('div', { className: 'ak-toolbar' }, nav('Previous', page - 1, page === 0),
        el('p', { className: 'ak-count', textContent: `Page ${page + 1} of ${numPages}` }),
        nav('Next', page + 1, page >= numPages - 1)) : '')
  }

  function row(session) {
    const agent = session.userAgent?.trim() || 'Unknown player'
    const protocol = PROTOCOLS[session.protocol]
    const platform = session.devicePlatform?.trim()
    const name = protocol ? `${agent} (${protocol})` : agent
    const actions = el('div', { className: 'dialog-actions' })
    const idle = () => {
      const start = button('Sign out', 'ak-danger btn-small', review)
      start.setAttribute('aria-label', `Sign out ${name}`)
      actions.replaceChildren(start)
      return start
    }
    const review = () => {
      const keep = button('Keep signed in', 'btn-ghost btn-small', () => idle().focus())
      const confirm = button('Sign out', 'ak-danger btn-small', () => signOut(session))
      confirm.setAttribute('aria-label', `Confirm sign out ${name}`)
      actions.replaceChildren(el('p', { className: 'ak-hint', textContent: 'This ends the session. A player with a saved password can sign in again.' }),
        keep, confirm)
      keep.focus()
    }
    idle()
    const rows = []
    if (platform) rows.push(['Platform', platform])
    rows.push(
      ['Signed in', session.createdAt == null ? 'Not recorded' : stamp.format(session.createdAt)],
      ['Last refreshed', stamp.format(session.updatedAt)])
    if (Number.isFinite(session.lastSeenAt)) rows.push(['Last seen', stamp.format(session.lastSeenAt)])
    return el('li', { className: 'ak-key' },
      el('div', { className: 'ak-key-head' },
        el('h3', { textContent: agent, translate: false }),
        protocol ? el('span', { className: 'ak-badge', textContent: protocol, title: `Signed in with ${protocol}`, translate: false }) : ''),
      facts(rows),
      actions)
  }

  async function signOut(session) {
    if (busy) return
    error.textContent = ''
    status.textContent = 'Signing out…'
    const reply = await request('/' + encodeURIComponent(session.id), { method: 'DELETE' })
    if (!reply) return
    if (reply.code === 404) return load(page, GONE)
    if (reply.ok) return load(page, '', 'Player signed out.')
    error.textContent = message(reply)
    status.textContent = ''
  }

  function reset() {
    controller?.abort()
    setBusy(false)
    page = 0
    error.textContent = status.textContent = ''
    body.replaceChildren()
  }

  dialog.addEventListener('close', () => { if (!dialog.open) reset() })

  return {
    open() {
      reset()
      controller = new AbortController()
      if (!dialog.open) dialog.showModal()
      load(0)
    },
    close() {
      if (dialog.open) dialog.close()
      else reset()
    },
  }
}
