const base = '/enve/admin/activity'
const limit = 25
const numbers = new Intl.NumberFormat()
const categories = [
  ['', 'All activity'],
  ['sign-in', 'Sign-in'],
  ['accounts', 'Accounts'],
  ['libraries', 'Libraries'],
  ['backups', 'Backups'],
  ['access', 'Access'],
  ['settings', 'Settings'],
]
const outcomes = [['', 'Any outcome'], ['success', 'Succeeded'], ['failure', 'Failed']]
const categoryNames = Object.fromEntries(categories.filter(([value]) => value))

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

function picker(id, label, options) {
  const select = el('select', { id }, ...options.map(([value, text]) => el('option', { value, textContent: text })))
  return { select, field: el('div', { className: 'activity-field' }, el('label', { htmlFor: id, textContent: label }), select) }
}

function time(iso) {
  return el('time', {
    dateTime: iso,
    title: new Date(iso).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }),
    textContent: new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  })
}

function actorText(entry) {
  if (entry.actor) return entry.actor
  if (entry.actorId != null) return `Deleted account · ID ${entry.actorId}`
  return 'Unknown account'
}

export function adminActivity({ $, call, status }) {
  const root = $('#admin-activity')
  let ui, scope, loader, view, busy = false, generation = 0
  let cursor = null
  let history = []

  const live = (current) => current && current === scope && !current.aborted

  function build() {
    const heading = el('h3', { id: 'admin-activity-title', tabIndex: -1, textContent: 'Activity' })
    const refresh = el('button', { type: 'button', className: 'btn btn-ghost', textContent: 'Refresh' })
    const category = picker('admin-activity-category', 'Type', categories)
    const outcome = picker('admin-activity-outcome', 'Outcome', outcomes)
    const filters = el('div', { className: 'activity-filters' }, category.field, outcome.field)
    filters.setAttribute('role', 'group')
    filters.setAttribute('aria-label', 'Filter activity')
    const listTitle = el('h4', { id: 'admin-activity-list-title', className: 'visually-hidden', textContent: 'Activity entries' })
    const list = el('ol', { className: 'activity-list' })
    list.setAttribute('aria-labelledby', listTitle.id)
    const newer = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Newer' })
    const older = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Older' })
    const pageLabel = el('span', { className: 'activity-hint' })
    const pager = el('nav', { className: 'activity-pager', hidden: true }, newer, pageLabel, older)
    pager.setAttribute('aria-label', 'Activity pages')
    const retention = el('p', { className: 'activity-hint' })
    const body = el('div', { className: 'activity-body', hidden: true }, listTitle, list, pager, retention)
    root.replaceChildren(el('div', { className: 'admin-form-heading' }, heading, refresh), filters, body)
    return { heading, refresh, category: category.select, outcome: outcome.select, list, newer, older, pageLabel, pager, retention, body }
  }

  function row(entry) {
    const failed = entry.outcome === 'failure'
    const tag = el('span', { className: 'activity-tag', textContent: failed ? 'Failed' : 'Succeeded' })
    tag.dataset.tone = entry.outcome
    const target = entry.targetId == null ? null
      : `${entry.category === 'libraries' || entry.category === 'settings' ? 'Library' : 'Account'} ID ${entry.targetId}`
    const actor = el('span', { className: 'activity-actor', textContent: actorText(entry) })
    if (!entry.actor) actor.dataset.missing = 'true'
    const facts = el('small', {}, time(entry.at), ' · ', actor,
      ' · ', categoryNames[entry.category] ?? entry.category, target && ' · ', target)
    const item = el('li', { className: 'activity-entry' },
      el('div', { className: 'activity-row-head' }, el('strong', { textContent: entry.label }), tag), facts)
    item.dataset.outcome = entry.outcome
    return item
  }

  function render(next) {
    view = next
    ui.list.replaceChildren(...next.items.map(row))
    if (!next.items.length) {
      const filtered = ui.category.value || ui.outcome.value
      ui.list.append(el('li', { className: 'activity-empty', textContent: history.length
        ? 'No older activity.' : filtered ? 'No activity matches these filters.' : 'No activity yet.' }))
    }
    ui.pager.hidden = !history.length && next.nextBefore == null
    ui.pageLabel.textContent = `Page ${numbers.format(history.length + 1)}`
    ui.retention.textContent = `Entries are kept for ${numbers.format(next.retentionDays)} days, up to ${numbers.format(next.maxEntries)} in total, including up to 2,000 failures.`
    ui.body.hidden = false
  }

  function controls() {
    ui.refresh.disabled = busy
    ui.category.disabled = busy
    ui.outcome.disabled = busy
    ui.newer.disabled = busy || !history.length
    ui.older.disabled = busy || view?.nextBefore == null
    root.setAttribute('aria-busy', String(busy))
  }

  function query(before) {
    const params = new URLSearchParams({ limit: String(limit) })
    if (ui.category.value) params.set('category', ui.category.value)
    if (ui.outcome.value) params.set('outcome', ui.outcome.value)
    if (before != null) params.set('before', String(before))
    return `${base}?${params}`
  }

  async function load(before, trail) {
    const current = scope
    const seen = ++generation
    loader?.abort()
    loader = new AbortController()
    busy = true
    controls()
    status.textContent = 'Loading activity…'
    const hadFocus = root.contains(document.activeElement)
    try {
      const next = await call(query(before), 'GET', undefined, loader.signal)
      if (!live(current) || seen !== generation) return
      const moved = cursor !== before
      cursor = before
      history = trail
      render(next)
      if (moved) ui.heading.scrollIntoView({ block: 'start' })
      status.textContent = ''
    } catch (error) {
      if (!live(current) || seen !== generation || error.name === 'AbortError') return
      ui.body.hidden = true
      status.textContent = ['Could not load activity.', error.message].filter(Boolean).join(' ')
    } finally {
      if (live(current) && seen === generation) {
        busy = false
        controls()
        const lost = !document.activeElement || document.activeElement === document.body
        if (hadFocus && lost) ui.heading.focus({ preventScroll: true })
      }
    }
  }

  function clear() {
    loader?.abort()
    generation++
    loader = ui = view = scope = undefined
    cursor = null
    history = []
    busy = false
    root.removeAttribute('aria-busy')
    root.replaceChildren()
  }

  function show(signal) {
    clear()
    scope = signal
    ui = build()
    signal.addEventListener('abort', () => scope === signal && loader?.abort(), { once: true })
    ui.refresh.addEventListener('click', () => load(null, []))
    ui.category.addEventListener('change', () => load(null, []))
    ui.outcome.addEventListener('change', () => load(null, []))
    ui.older.addEventListener('click', () => {
      if (view?.nextBefore != null) load(view.nextBefore, [...history, cursor])
    })
    ui.newer.addEventListener('click', () => {
      if (history.length) load(history.at(-1), history.slice(0, -1))
    })
    load(null, [])
  }

  return { show, clear }
}
