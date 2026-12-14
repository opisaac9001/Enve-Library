const base = '/enve/admin/backups'
const pollDelay = 2000
const retryDelay = 6000
const numbers = new Intl.NumberFormat()
const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
const sizes = units.map((unit, index) => new Intl.NumberFormat(undefined,
  { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: index ? 1 : 0 }))
const nouns = { create: 'Backup', verify: 'Verification' }
const outcomes = { completed: 'completed', failed: 'failed', cancelled: 'cancelled' }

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

function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function whenZoned(iso) {
  return new Date(iso).toLocaleString(undefined,
    { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
}

function utcHour(hour) {
  return String(hour).padStart(2, '0') + ':00 UTC'
}

function localHour(hour) {
  const at = new Date()
  at.setUTCHours(hour, 0, 0, 0)
  return at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
}

function button(label, style, focus) {
  const node = el('button', { type: 'button', className: 'btn btn-' + style, textContent: label })
  if (focus) node.dataset.focus = focus
  return node
}

function tag(text, tone) {
  const node = el('span', { className: 'backups-tag', textContent: text })
  if (tone) node.dataset.tone = tone
  return node
}

function separator() {
  return el('span', { className: 'visually-hidden', textContent: ', ' })
}

export function adminBackups({ $, call }) {
  const root = $('#admin-backups')
  let ui, scope, controller, listeners, timer, view, saved, busy, lastJob, listKey, stale
  let version = 0

  const live = (current) => current && current === scope && !current.aborted

  function build() {
    const heading = el('h3', { id: 'admin-backups-title', tabIndex: -1, textContent: 'Backups' })
    const start = button('Back up now', 'primary', 'start')
    const status = el('p', { className: 'backups-status' })
    status.setAttribute('role', 'status')
    const notice = el('p', { className: 'backups-notice', hidden: true },
      'Backups are off. Ask the server operator to set ',
      el('code', { textContent: 'ENVE_BACKUP_DIR' }),
      ' to a folder outside the Enve data directory, ideally on another disk, and restart Enve Library.')

    const jobTitle = el('strong')
    const jobFacts = el('small')
    const jobMessage = el('small', { className: 'backups-job-message' })
    const cancel = button('Cancel', 'ghost', 'cancel')
    const meter = el('progress')
    const job = el('div', { className: 'backups-job', hidden: true },
      el('div', { className: 'backups-job-text' }, jobTitle, jobFacts, jobMessage), cancel, meter)

    const enabled = el('input', { type: 'checkbox', id: 'admin-backups-enabled' })
    const hour = el('select', { id: 'admin-backups-hour', required: true })
    for (let value = 0; value < 24; value++) hour.append(el('option', { value: String(value), textContent: utcHour(value) }))
    const keep = el('input', { type: 'number', id: 'admin-backups-keep', min: '1', max: '30', step: '1', required: true, inputMode: 'numeric' })
    const local = el('small', { id: 'admin-backups-local' })
    const keepHint = el('small', { id: 'admin-backups-keep-hint' })
    hour.setAttribute('aria-describedby', local.id)
    keep.setAttribute('aria-describedby', keepHint.id)
    const next = el('p', { className: 'backups-next' })
    const save = el('button', { type: 'submit', className: 'btn btn-ghost', textContent: 'Save schedule' })
    save.dataset.focus = 'save'
    const scheduleTitle = el('h4', { id: 'admin-backups-schedule-title', textContent: 'Daily backup' })
    const form = el('form', { className: 'backups-schedule' },
      scheduleTitle,
      el('label', { className: 'backups-check' }, enabled, 'Back up every day'),
      el('div', { className: 'backups-schedule-fields' },
        el('div', { className: 'backups-field' }, el('label', { htmlFor: hour.id, textContent: 'Time' }), hour, local),
        el('div', { className: 'backups-field' }, el('label', { htmlFor: keep.id, textContent: 'Scheduled snapshots to keep' }), keep)),
      keepHint,
      el('div', { className: 'backups-schedule-actions' }, next, save))
    form.setAttribute('aria-labelledby', scheduleTitle.id)

    const listTitle = el('h4', { id: 'admin-backups-list-title', textContent: 'Snapshots' })
    const list = el('ol', { className: 'backups-list' })
    list.setAttribute('aria-labelledby', listTitle.id)
    const listNote = el('p', { className: 'backups-hint' })

    const restore = el('details', { className: 'backups-restore' },
      el('summary', { textContent: 'Restoring a snapshot' }),
      el('p', { textContent: 'Copy the snapshot ID to locate its folder. On the server, run the restore tool with that folder and a destination that does not exist yet. Check the new copy before switching Enve Library to it.' }),
      el('p', { textContent: 'Restore source folders, configuration and secrets such as ENVE_PLUGIN_SECRET from their own backups.' }))

    root.replaceChildren(
      el('div', { className: 'admin-form-heading' }, heading, start),
      el('p', { className: 'backups-hint', textContent: 'Protect these private copies of accounts, activity, clubs, settings, covers and managed books. Back up scanned folders, configuration and secret files separately.' }),
      notice, status, job, form,
      el('section', { className: 'backups-snapshots' }, listTitle, list, listNote),
      restore)
    return { heading, start, status, notice, job, jobTitle, jobFacts, jobMessage, cancel, meter,
      form, enabled, hour, keep, local, keepHint, next, save, list, listNote }
  }

  function draft() {
    return { enabled: ui.enabled.checked, hour: Number(ui.hour.value), keep: Number(ui.keep.value) }
  }

  function dirty() {
    if (!saved) return false
    const values = draft()
    return values.enabled !== saved.enabled || values.hour !== saved.hour || values.keep !== saved.keep
  }

  function fillSchedule(schedule) {
    saved = schedule
    stale = false
    ui.enabled.checked = schedule.enabled
    ui.hour.value = String(schedule.hour)
    ui.keep.value = String(schedule.keep)
  }

  function running() {
    return view?.job?.state === 'running'
  }

  function renderSchedule() {
    const values = draft()
    const keep = Number.isInteger(values.keep) && values.keep >= 1 && values.keep <= 30 ? values.keep : saved?.keep
    ui.local.textContent = `Today, ${localHour(values.hour)} in your time zone.`
    ui.keepHint.textContent = keep
      ? `Keeps the newest ${plural(keep, 'scheduled snapshot')}. Older ones are removed only after a scheduled backup succeeds. Manual snapshots are never removed.`
      : ''
    const facts = !saved ? []
      : [!saved.enabled ? 'Daily backups are off.' : saved.next ? `Next backup ${whenZoned(saved.next)}.` : 'Next backup not scheduled yet.']
    if (dirty()) facts.push('Unsaved changes.')
    if (stale) facts.push('Another administrator changed this schedule.')
    ui.next.textContent = facts.join(' ')
  }

  function renderControls() {
    const configured = Boolean(view?.configured)
    ui.start.disabled = busy || !configured || running()
    ui.cancel.disabled = busy
    for (const field of [ui.enabled, ui.hour, ui.keep]) field.disabled = !configured
    ui.save.disabled = busy || running() || !configured || !dirty()
    for (const verify of ui.list.querySelectorAll('[data-action="verify"]')) verify.disabled = busy || !configured || running()
    root.setAttribute('aria-busy', String(Boolean(busy)))
    renderSchedule()
  }

  function renderJob() {
    const job = view.job
    ui.job.hidden = !job
    if (!job) return
    const active = job.state === 'running'
    ui.job.dataset.state = job.state
    ui.job.setAttribute('aria-busy', String(active))
    ui.jobTitle.textContent = active
      ? (job.action === 'verify' ? 'Verifying snapshot…' : 'Creating snapshot…')
      : `${nouns[job.action]} ${outcomes[job.state]}`
    const moved = `${plural(job.files, 'file')} · ${size(job.bytes)} ${job.action === 'verify' ? 'checked' : 'copied'}`
    const time = active ? `Started ${whenZoned(job.started)}` : job.finished && `Finished ${whenZoned(job.finished)}`
    ui.jobFacts.textContent = [moved, time].filter(Boolean).join(' · ')
    ui.jobMessage.textContent = job.message ?? ''
    ui.meter.hidden = ui.cancel.hidden = !active
    ui.meter.setAttribute('aria-label', ui.jobTitle.textContent)
    ui.cancel.setAttribute('aria-label', job.action === 'verify' ? 'Cancel verification' : 'Cancel backup')
  }

  function announce(job) {
    const key = job ? job.id + ':' + job.state : ''
    if (lastJob !== undefined && key !== lastJob && job) {
      const noun = nouns[job.action]
      ui.status.textContent = job.state === 'running' ? `${noun} started.`
        : [`${noun} ${outcomes[job.state]}.`, job.state === 'failed' && job.message].filter(Boolean).join(' ')
    }
    lastJob = key
  }

  function row(item) {
    const created = when(item.created)
    const head = el('div', { className: 'backups-item-head' },
      el('strong', {}, el('time', { dateTime: item.created, textContent: created })), separator(),
      tag(item.source === 'scheduled' ? 'Scheduled' : 'Manual'), separator(),
      item.verified ? tag('Verified', 'good') : tag('Not verified', 'warn'))
    const facts = el('small', { textContent: [
      plural(item.books, 'book'),
      item.external && `${numbers.format(item.external)} in source folders`,
      plural(item.files, 'file'),
      size(item.bytes),
      item.verified && `Verified ${whenZoned(item.verified)}`,
    ].filter(Boolean).join(' · ') })
    const id = el('code', { className: 'backups-id', textContent: item.id })
    const copy = button('Copy ID', 'ghost btn-small', 'copy:' + item.id)
    copy.setAttribute('aria-label', `Copy ID of snapshot from ${created}`)
    copy.addEventListener('click', () => copyId(item.id, id), listeners)
    const verify = button(item.verified ? 'Verify again' : 'Verify', 'ghost btn-small', 'verify:' + item.id)
    verify.dataset.action = 'verify'
    verify.setAttribute('aria-label', `${verify.textContent} snapshot from ${created}`)
    verify.addEventListener('click', () => task((current) =>
      call(base + '/' + encodeURIComponent(item.id) + '/verify', 'POST', {}).then((next) => live(current) && apply(next))), listeners)
    return el('li', { className: 'backups-item' }, head, facts,
      el('div', { className: 'backups-item-actions' }, id, copy, verify))
  }

  function renderList() {
    const key = JSON.stringify([view.configured, view.items])
    if (key === listKey) return
    listKey = key
    const focused = ui.list.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined
    ui.list.replaceChildren(...view.items.map(row))
    ui.listNote.textContent = !view.items.length
      ? (view.configured ? 'No snapshots yet. Back up now or turn on the daily backup.' : '')
      : view.items.length >= 25 ? 'Showing the 25 newest snapshots.' : ''
    if (focused) restoreFocus(focused)
  }

  function restoreFocus(key) {
    const target = key && root.querySelector(`[data-focus="${CSS.escape(key)}"]`)
    const fallback = [target, !ui.cancel.hidden && ui.cancel, ui.start].find((node) => node && !node.hidden && !node.disabled)
    const focus = fallback || ui.heading
    focus.focus({ preventScroll: true })
  }

  function apply(next, replaceSchedule = false) {
    version++
    const keepEdits = !replaceSchedule && dirty()
    view = next
    if (!keepEdits) fillSchedule(next.schedule)
    else if (next.schedule.revision !== saved.revision) stale = true
    ui.notice.hidden = next.configured
    ui.form.hidden = !next.configured
    renderJob()
    renderList()
    renderControls()
    announce(next.job)
    schedulePoll(pollDelay)
  }

  function schedulePoll(delay) {
    clearTimeout(timer)
    if (!scope || !live(scope) || !running()) return
    timer = setTimeout(poll, delay)
  }

  async function poll() {
    const current = scope
    if (!live(current)) return
    if (busy) return schedulePoll(pollDelay)
    const seen = version
    try {
      const next = await call(base)
      if (!live(current) || seen !== version) return
      apply(next)
    } catch (error) {
      if (!live(current) || error.name === 'AbortError') return
      ui.status.textContent = `Could not refresh progress. ${error.message} Trying again shortly.`
      schedulePoll(retryDelay)
    }
  }

  async function task(work) {
    if (busy || !view) return
    const current = scope
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined
    busy = true
    renderControls()
    ui.status.textContent = ''
    try {
      await work(current)
    } catch (error) {
      if (!live(current) || error.name === 'AbortError') return
      ui.status.textContent = error.message
      if (error.status === 409) {
        const fresh = await call(base).catch(() => undefined)
        if (fresh && live(current)) {
          apply(fresh, saved.revision !== fresh.schedule.revision)
          ui.status.textContent = error.message + ' The latest backup settings were loaded. Review them and try again.'
        }
      }
    } finally {
      if (live(current)) {
        busy = false
        renderControls()
        const lost = !document.activeElement || document.activeElement === document.body
        if (focused && lost) restoreFocus(focused)
      }
    }
  }

  async function copyId(id, code) {
    const current = scope
    let copied = false
    try {
      await navigator.clipboard.writeText(id)
      copied = true
    } catch {
      if (!live(current)) return
      const range = document.createRange()
      range.selectNodeContents(code)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      try {
        copied = document.execCommand('copy')
      } catch {}
    }
    if (!live(current)) return
    ui.status.textContent = copied ? 'Snapshot ID copied.' : 'Could not copy. Select the ID and copy it manually.'
  }

  function startBackup() {
    if (!window.confirm('Copy the database and all managed media? This requires space for a full copy. Manual snapshots stay until you remove them from the server.')) return
    task((current) => call(base, 'POST', {}).then((next) => live(current) && apply(next)))
  }

  function cancelJob() {
    const job = view?.job
    if (job?.state !== 'running') return
    if (!window.confirm(job.action === 'verify' ? 'Stop verifying this snapshot?' : 'Stop this backup?')) return
    task((current) => call(base + '/' + encodeURIComponent(job.id) + '/cancel', 'POST', {}).then((next) => live(current) && apply(next)))
  }

  function saveSchedule(event) {
    event.preventDefault()
    if (running() || !dirty()) return
    const values = draft()
    task(async (current) => {
      const next = await call(base + '/schedule', 'PUT', { revision: saved.revision, ...values })
      if (!live(current)) return
      apply(next, true)
      ui.status.textContent = next.schedule.enabled ? 'Daily backup saved.' : 'Daily backup is off.'
    })
  }

  function clear() {
    controller?.abort()
    clearTimeout(timer)
    controller = listeners = timer = ui = view = saved = lastJob = listKey = scope = undefined
    busy = stale = false
    version++
    root.removeAttribute('aria-busy')
    root.replaceChildren()
  }

  function show(signal) {
    clear()
    scope = signal
    controller = new AbortController()
    listeners = { signal: controller.signal }
    ui = build()
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true, ...listeners })
    ui.start.addEventListener('click', startBackup, listeners)
    ui.cancel.addEventListener('click', cancelJob, listeners)
    ui.form.addEventListener('submit', saveSchedule, listeners)
    ui.form.addEventListener('input', renderControls, listeners)
    renderControls()
    ui.status.textContent = 'Loading backups…'
    call(base).then((next) => {
      if (!live(signal)) return
      ui.status.textContent = ''
      apply(next)
    }, (error) => {
      if (live(signal) && error.name !== 'AbortError') ui.status.textContent = error.message
    })
  }

  return { show, clear }
}
