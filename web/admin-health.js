const base = '/enve/admin/health'
const sections = new Set(['libraries', 'metadata', 'plugins', 'requests', 'backups'])
const storageLabels = { ready: 'OK', low: 'Low space', full: 'Full', unavailable: 'Unavailable' }
const jobLabels = { attention: 'Needs attention', running: 'Running', completed: 'Completed', idle: 'Idle' }
const numbers = new Intl.NumberFormat()
const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
const sizes = units.map((unit, index) => new Intl.NumberFormat(undefined,
  { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: index ? 1 : 0 }))

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

function plural(value, one, many = one + 's') {
  return `${numbers.format(value)} ${value === 1 ? one : many}`
}

function size(bytes) {
  let value = bytes
  let index = 0
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000
    index++
  }
  return sizes[index].format(value)
}

function time(iso) {
  return el('time', { dateTime: iso, textContent: new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) })
}

function tag(text, tone) {
  const node = el('span', { className: 'health-tag', textContent: text })
  node.dataset.tone = tone
  return node
}

export function adminHealth({ $, call, status, selectTab }) {
  const root = $('#admin-health')
  let ui, scope, loader, view, busy = false, generation = 0

  const live = (current) => current && current === scope && !current.aborted

  function build() {
    const heading = el('h3', { id: 'admin-health-title', tabIndex: -1, textContent: 'Server health' })
    const refresh = el('button', { type: 'button', className: 'btn btn-ghost', textContent: 'Refresh' })
    const overview = el('p', { className: 'health-overview' })
    const storage = el('ul', { className: 'health-storage' })
    const missing = el('ul', { className: 'health-missing' })
    const available = el('p', { className: 'health-hint' })
    const jobsTitle = el('h4', { id: 'admin-health-jobs-title', textContent: 'Jobs' })
    const counts = el('p', { className: 'health-hint' })
    const jobs = el('ol', { className: 'health-jobs' })
    jobs.setAttribute('aria-labelledby', jobsTitle.id)
    const previous = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Previous' })
    const next = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Next' })
    const pageLabel = el('span', { className: 'health-hint' })
    const pager = el('nav', { className: 'health-pager' }, previous, pageLabel, next)
    pager.setAttribute('aria-label', 'Job pages')
    const body = el('div', { className: 'health-body', hidden: true },
      overview,
      el('section', { className: 'health-group' }, el('h4', { textContent: 'Storage' }), storage),
      el('section', { className: 'health-group' }, el('h4', { textContent: 'Tools' }), missing, available),
      el('section', { className: 'health-group' }, el('div', { className: 'health-group-head' }, jobsTitle, counts), jobs, pager))
    root.replaceChildren(el('div', { className: 'admin-form-heading' }, heading, refresh), body)
    return { heading, refresh, body, overview, storage, missing, available, counts, jobs, previous, next, pageLabel, pager }
  }

  function storageRow(disk) {
    const known = disk.availableBytes != null && disk.totalBytes > 0
    const used = known ? Math.min(1, Math.max(0, 1 - disk.availableBytes / disk.totalBytes)) : 0
    const facts = known
      ? `${size(disk.availableBytes)} free of ${size(disk.totalBytes)} (${Math.round((1 - used) * 100)}% free)`
      : disk.state === 'unavailable' ? 'Enve Library cannot reach this location.' : 'Capacity unknown.'
    const bar = el('span', { className: 'health-bar', hidden: !known })
    bar.setAttribute('aria-hidden', 'true')
    bar.style.setProperty('--used', String(used))
    const item = el('li', { className: 'health-disk' },
      el('div', { className: 'health-row-head' }, el('strong', { textContent: disk.name }), tag(storageLabels[disk.state], disk.state)),
      bar, el('small', { textContent: facts }))
    item.dataset.state = disk.state
    return item
  }

  function jobRow(job) {
    const item = el('li', { className: 'health-job' })
    item.dataset.state = job.state
    const facts = el('small', {}, job.detail || null, job.detail && job.updatedAt ? ' · ' : null,
      job.updatedAt ? 'Updated ' : null, job.updatedAt ? time(job.updatedAt) : null)
    item.append(el('div', { className: 'health-row-head' }, el('strong', { textContent: job.title }), tag(jobLabels[job.state], job.state)), facts)
    const action = job.action
    if (action && (['task', 'scan'].includes(action.type) || (action.type === 'section' && sections.has(action.target)))) {
      const button = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: action.label })
      button.dataset.action = action.type
      button.addEventListener('click', () => run(action))
      item.append(button)
    }
    return item
  }

  function render(next) {
    view = next
    const disks = next.storage.filter((disk) => disk.state !== 'ready').length
    const tools = next.tools.filter((tool) => !tool.available)
    const issues = disks + tools.length + next.attention
    ui.overview.replaceChildren('Schema ', String(next.schemaVersion), ' · Checked ', time(next.checkedAt), '. ',
      issues ? `${plural(issues, 'item needs', 'items need')} attention.` : 'Nothing needs attention.')
    ui.overview.dataset.tone = issues ? 'attention' : 'ready'
    ui.storage.replaceChildren(...next.storage.map(storageRow))
    if (!next.storage.length) ui.storage.append(el('li', { className: 'health-hint', textContent: 'No storage locations reported.' }))
    ui.missing.replaceChildren(...tools.map((tool) => el('li', {},
      el('strong', { textContent: tool.name }), ' · Unavailable. ', el('span', { textContent: tool.purpose }))))
    const ready = next.tools.filter((tool) => tool.available).map((tool) => tool.name)
    ui.available.textContent = ready.length ? 'Available · ' + ready.join(', ') : ''
    ui.counts.textContent = [
      plural(next.total, 'job'),
      next.attention && plural(next.attention, 'needs attention', 'need attention'),
      next.running && `${numbers.format(next.running)} running`,
    ].filter(Boolean).join(' · ')
    ui.jobs.replaceChildren(...next.jobs.map(jobRow))
    if (!next.jobs.length) ui.jobs.append(el('li', { className: 'health-hint', textContent: next.page ? 'No jobs on this page.' : 'No jobs yet.' }))
    ui.pager.hidden = !next.page && !next.more
    ui.pageLabel.textContent = `Page ${numbers.format(next.page + 1)}`
    ui.body.hidden = false
  }

  function controls() {
    ui.refresh.disabled = busy
    ui.previous.disabled = busy || !view?.page
    ui.next.disabled = busy || !view?.more
    for (const button of ui.jobs.querySelectorAll('button')) button.disabled = busy
    root.setAttribute('aria-busy', String(busy))
  }

  async function load(page, message = '') {
    const current = scope
    const seen = ++generation
    loader?.abort()
    loader = new AbortController()
    busy = true
    controls()
    status.textContent = message || 'Checking server health…'
    const hadFocus = root.contains(document.activeElement)
    try {
      const next = await call(`${base}?page=${page}`, 'GET', undefined, loader.signal)
      if (!live(current) || seen !== generation) return
      const changedPage = view && view.page !== next.page
      render(next)
      if (changedPage) $('#admin-health-jobs-title').scrollIntoView({ block: 'start' })
      status.textContent = message
    } catch (error) {
      if (!live(current) || seen !== generation || error.name === 'AbortError') return
      status.textContent = [message, 'Could not check server health.', error.message].filter(Boolean).join(' ')
    } finally {
      if (live(current) && seen === generation) {
        busy = false
        controls()
        const lost = !document.activeElement || document.activeElement === document.body
        if (hadFocus && lost) ui.heading.focus({ preventScroll: true })
      }
    }
  }

  async function run(action) {
    if (busy) return
    if (action.type === 'section') return selectTab(action.target)
    const current = scope
    const target = encodeURIComponent(String(action.target))
    const path = action.type === 'scan' ? `/enve/libraries/${target}/scan` : `/enve/tasks/${target}`
    busy = true
    controls()
    status.textContent = `${action.label}…`
    let message
    try {
      await call(path, 'POST', {})
      message = 'Scan started. Refresh to check progress.'
    } catch (error) {
      if (error.name === 'AbortError') return
      message = error.message
    }
    if (live(current)) load(view?.page ?? 0, message)
  }

  function clear() {
    loader?.abort()
    generation++
    loader = ui = view = scope = undefined
    busy = false
    root.removeAttribute('aria-busy')
    root.replaceChildren()
  }

  function show(signal) {
    clear()
    scope = signal
    ui = build()
    signal.addEventListener('abort', () => scope === signal && loader?.abort(), { once: true })
    ui.refresh.addEventListener('click', () => load(view?.page ?? 0))
    ui.previous.addEventListener('click', () => load(Math.max(0, (view?.page ?? 0) - 1)))
    ui.next.addEventListener('click', () => load((view?.page ?? 0) + 1))
    load(0)
  }

  return { show, clear }
}
