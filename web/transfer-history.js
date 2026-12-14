import { migrationRollback } from './migration-rollback.js'

const providers = { enve: 'Enve Library', grimmory: 'Grimmory', audiobookshelf: 'Audiobookshelf' }
const statusLabels = { ready: 'Can undo', existing: 'Already in Enve', protected: 'Protected', hidden: 'Hidden' }
const statusTones = { ready: 'ready', hidden: 'review' }
const eligibleStatus = { undo: 'ready', restore: 'hidden' }
const reviewPage = 25

export function transferHistory({ base, call, status, kit, blocked, notify, changed, rolledBack }) {
  const { el, button, tag, plural, size, moments, numbers } = kit
  const picked = new Set()
  let ui, scope, loader, list, review, action, boxes, focusNext
  let pending = false, writing = false, stale = false, shown = 0

  const live = (current) => current && current === scope && !current.aborted
  const runName = (run) => `${providers[run.provider] ?? run.provider} · ${run.library}`
  const eligible = (item) => Boolean(action) && item.status === eligibleStatus[action]
  const counted = (state) => review.items.filter((item) => item.status === state).length
  const rollback = migrationRollback({ base, kit, run, blocked, runName,
    busy: () => pending,
    focus: (node) => { focusNext = node },
    opened: () => {
      if (!review) return
      dismiss()
      ui.runs.querySelector('[data-current]')?.removeAttribute('data-current')
    },
    reload: async (fetch) => {
      list = await fetch(`${base}/transfers?page=${list?.page ?? 0}`)
      renderRuns()
    },
    rolledBack })

  function build() {
    const count = el('span', { className: 'migration-hint' })
    const summary = el('summary', {}, el('strong', { textContent: 'Transfer history' }), count)
    const note = el('p', { className: 'migration-hint', textContent: 'Undo or restore copies from earlier migrations. No source connection is needed.' })
    const error = el('p', { className: 'migration-space', hidden: true })
    error.dataset.tone = 'danger'
    const retry = button('Try again', 'ghost btn-small')
    retry.hidden = true
    const runs = el('ol', { className: 'migration-items' })
    runs.setAttribute('aria-label', 'Copy runs, newest first')
    const previous = button('Newer runs', 'ghost btn-small')
    const next = button('Older runs', 'ghost btn-small')
    const pageLabel = el('span', { className: 'migration-hint' })
    const pager = el('nav', { className: 'migration-pager', hidden: true }, previous, pageLabel, next)
    pager.setAttribute('aria-label', 'Transfer history pages')

    const title = el('h4', { id: 'admin-migration-history-title', tabIndex: -1 })
    const close = button('Close review', 'ghost btn-small')
    const again = button('Review again', 'ghost btn-small')
    const facts = el('dl', { className: 'migration-facts' })
    const undo = el('input', { type: 'radio', name: 'admin-migration-history-action', id: 'admin-migration-history-undo', value: 'undo' })
    const restore = el('input', { type: 'radio', name: 'admin-migration-history-action', id: 'admin-migration-history-restore', value: 'restore' })
    const undoText = el('small')
    const restoreText = el('small')
    const modes = el('fieldset', { className: 'migration-sources' }, el('legend', { textContent: 'Action' }),
      el('label', { className: 'migration-source', htmlFor: undo.id }, undo,
        el('span', { className: 'migration-text' }, el('strong', { textContent: 'Undo copies' }), undoText)),
      el('label', { className: 'migration-source', htmlFor: restore.id }, restore,
        el('span', { className: 'migration-text' }, el('strong', { textContent: 'Restore hidden copies' }), restoreText)))
    const none = el('p', { className: 'migration-hint' })
    const selectAll = button('Select all eligible', 'ghost btn-small')
    const clearPicks = button('Clear selection', 'ghost btn-small')
    const items = el('ol', { className: 'migration-items' })
    items.setAttribute('aria-labelledby', title.id)
    const itemsPrevious = button('Previous', 'ghost btn-small')
    const itemsNext = button('Next', 'ghost btn-small')
    const itemsLabel = el('span', { className: 'migration-hint' })
    const itemsPager = el('nav', { className: 'migration-pager' }, itemsPrevious, itemsLabel, itemsNext)
    itemsPager.setAttribute('aria-label', 'Run review pages')
    const explain = el('p', { className: 'migration-hint' })
    const selection = el('p', { className: 'migration-space' })
    const consent = el('input', { type: 'checkbox', id: 'admin-migration-history-consent' })
    const consentText = el('span')
    const consentRow = el('label', { className: 'migration-check' }, consent, consentText)
    const blocker = el('small', { className: 'migration-hint', id: 'admin-migration-history-blocker' })
    const apply = button('Apply', 'primary')
    apply.setAttribute('aria-describedby', blocker.id)
    const panel = el('section', { className: 'migration-history-review', hidden: true },
      el('div', { className: 'migration-head' }, title, el('div', { className: 'migration-toolbar' }, again, close)),
      facts, modes, none, el('div', { className: 'migration-toolbar' }, selectAll, clearPicks), items, itemsPager,
      explain, selection, consentRow, el('div', { className: 'migration-actions' }, blocker, apply))
    panel.setAttribute('aria-labelledby', title.id)

    const node = el('details', { className: 'migration-history' }, summary,
      el('div', { className: 'migration-history-body' }, note, error, retry, runs, pager, panel))
    return { node, count, error, retry, runs, previous, next, pageLabel, pager, title, close, again, facts, undo, restore,
      undoText, restoreText, modes, none, selectAll, clearPicks, items, itemsPrevious, itemsNext, itemsLabel, itemsPager,
      explain, selection, consent, consentText, consentRow, blocker, apply, panel }
  }

  function reason() {
    if (stale) return 'Review again to check what changed before continuing.'
    if (!action) return ''
    if (!picked.size) return action === 'undo' ? 'Select copies to undo.' : 'Select hidden copies to restore.'
    if (blocked()) return 'Wait for the current migration step to finish.'
    if (!ui.consent.checked) return 'Confirm the change to continue.'
    return ''
  }

  function controls() {
    if (!ui) return
    const idle = !pending
    const ready = idle && !stale && Boolean(review)
    ui.retry.disabled = !idle
    for (const node of ui.runs.querySelectorAll('button')) node.disabled = !idle
    ui.previous.disabled = !idle || !list?.page
    ui.next.disabled = !idle || !list || list.page >= list.pages - 1
    ui.close.disabled = ui.again.disabled = !idle || !review
    if (review) {
      ui.undo.disabled = !ready || !counted('ready')
      ui.restore.disabled = !ready || !counted('hidden')
      ui.selectAll.disabled = !ready || !review.items.some((item) => eligible(item) && !picked.has(item.bookId))
      ui.clearPicks.disabled = !idle || !picked.size
      const pages = Math.ceil(review.items.length / reviewPage)
      ui.itemsPrevious.disabled = !idle || !shown
      ui.itemsNext.disabled = !idle || shown >= pages - 1
    }
    for (const box of boxes?.values() ?? []) box.disabled = !ready
    ui.consent.disabled = !ready || !picked.size
    const why = reason()
    ui.blocker.textContent = why
    ui.apply.disabled = !ready || !action || Boolean(why)
    ui.node.setAttribute('aria-busy', String(pending))
    rollback.controls()
  }

  async function run(message, failure, work, write = false) {
    const current = scope
    loader?.abort()
    const controller = loader = new AbortController()
    const owned = () => live(current) && loader === controller
    const fetch = async (path, method, data) => {
      const result = await call(path, method, data, controller.signal)
      if (!owned()) throw new DOMException('Superseded', 'AbortError')
      return result
    }
    const hadFocus = ui.node.contains(document.activeElement)
    pending = true
    writing = write
    notify()
    if (message) status.textContent = message
    try {
      const result = await work(fetch)
      if (owned() && result) status.textContent = result
    } catch (error) {
      if (!owned() || error.name === 'AbortError') return
      if (message) status.textContent = `${failure} ${error.message}`
      else {
        ui.error.textContent = `${failure} ${error.message}`
        ui.error.hidden = false
      }
    } finally {
      if (owned()) {
        loader = undefined
        pending = writing = false
        notify()
        const target = focusNext
        focusNext = undefined
        const lost = !document.activeElement || document.activeElement === document.body
        if (target?.isConnected) target.focus()
        else if (hadFocus && lost) ui.node.querySelector('summary').focus()
      }
    }
  }

  function renderRuns() {
    ui.count.textContent = ' · ' + plural(list.total, 'run')
    rollback.listed(list.items)
    ui.runs.replaceChildren(...list.items.map(runRow))
    if (!list.items.length) ui.runs.append(el('li', { className: 'migration-hint', textContent: 'No copies yet. Each copy queue appears here as one run.' }))
    ui.pager.hidden = list.pages <= 1
    ui.pageLabel.textContent = `Page ${numbers.format(list.page + 1)} of ${numbers.format(list.pages)}`
    rollback.update()
  }

  function runRow(entry, index) {
    const name = runName(entry)
    const when = moments.format(new Date(entry.createdAt)) + ' · ' + entry.runId.slice(0, 8)
    const open = button('Review', 'ghost btn-small')
    open.dataset.run = entry.runId
    open.setAttribute('aria-label', `Review ${name}, ${when}`)
    open.onclick = () => openReview(entry.runId)
    const meta = [when, plural(entry.total, 'edition'),
      entry.existing && `${numbers.format(entry.existing)} already in Enve`,
      entry.hidden && `${numbers.format(entry.hidden)} hidden`]
    const box = rollback.pickFor(entry, index, `${name}, ${when}`)
    const heading = box ? el('label', { htmlFor: box.id, textContent: name }) : el('strong', { textContent: name })
    const node = el('li', { className: 'migration-run rollback-run' }, box ?? el('span', { className: 'migration-gap' }),
      el('div', { className: 'migration-text' }, heading, el('small', { textContent: meta.filter(Boolean).join(' · ') })), open)
    if (review?.runId === entry.runId) node.dataset.current = 'true'
    return node
  }

  function loadRuns(page, quiet) {
    run(quiet ? '' : 'Loading transfer history…', 'Could not load transfer history.', async (fetch) => {
      try {
        list = await fetch(`${base}/transfers?page=${page}`)
      } catch (error) {
        if (error.name !== 'AbortError' && ui) {
          ui.retry.hidden = false
          if (!list) ui.count.textContent = ' · unavailable'
        }
        throw error
      }
      ui.retry.hidden = ui.error.hidden = true
      renderRuns()
      if (quiet) return ''
      focusNext = ui.runs.querySelector('button') ?? ui.node.querySelector('summary')
      return `Transfer history page ${numbers.format(list.page + 1)} of ${numbers.format(list.pages)}.`
    })
  }

  function adopt(data) {
    review = data
    stale = false
    picked.clear()
    ui.consent.checked = false
    if (!action || !counted(eligibleStatus[action])) action = counted('ready') ? 'undo' : counted('hidden') ? 'restore' : undefined
    shown = Math.min(shown, Math.max(0, Math.ceil(data.items.length / reviewPage) - 1))
    renderReview()
    if (list) renderRuns()
  }

  function renderReview() {
    const ready = counted('ready'), hidden = counted('hidden')
    ui.title.textContent = 'Review · ' + runName(review)
    ui.facts.replaceChildren(
      el('div', {}, el('dt', { textContent: 'Copied' }), el('dd', { textContent: moments.format(new Date(review.createdAt)) })),
      el('div', {}, el('dt', { textContent: 'Editions' }), el('dd', { textContent: numbers.format(review.total) })),
      el('div', {}, el('dt', { textContent: 'Already in Enve' }), el('dd', { textContent: numbers.format(review.existing) })),
      el('div', {}, el('dt', { textContent: 'Hidden' }), el('dd', { textContent: numbers.format(review.hidden) })))
    ui.undoText.textContent = plural(ready, 'copy', 'copies') + ' can be undone'
    ui.restoreText.textContent = plural(hidden, 'copy', 'copies') + ' can be restored'
    ui.undo.checked = action === 'undo'
    ui.restore.checked = action === 'restore'
    ui.modes.hidden = !action
    ui.none.textContent = action ? ''
      : 'Nothing in this run can be undone or restored. Reasons are listed with each edition.'
    if (review.items.length < review.total)
      ui.none.textContent = `${ui.none.textContent} Showing the first ${plural(review.items.length, 'edition')} of ${numbers.format(review.total)}.`.trim()
    ui.explain.textContent = action === 'undo'
      ? 'Undo hides the selected copies from everyone, including administrators. It does not free storage and does not change anything on the source server. Editions that were already in Enve and copies with later reading activity are protected.'
      : 'Restore shares the selected copies again with everyone who can open the library now, which may differ from when they were copied. Editions that were already in Enve and copies with later reading activity are protected.'
    ui.consentText.textContent = action === 'undo'
      ? 'Hide the selected copies from everyone. Storage stays in use and the source is untouched.'
      : 'Share the selected copies with everyone who can open this library now.'
    for (const node of [ui.explain, ui.selection, ui.consentRow, ui.apply, ui.blocker, ui.selectAll, ui.clearPicks])
      node.hidden = !action
    renderItems()
    ui.panel.hidden = false
  }

  function renderItems() {
    const pages = Math.max(1, Math.ceil(review.items.length / reviewPage))
    const start = shown * reviewPage
    boxes = new Map()
    ui.items.replaceChildren(...review.items.slice(start, start + reviewPage).map((item, offset) => itemRow(item, start + offset)))
    if (!review.items.length) ui.items.append(el('li', { className: 'migration-hint', textContent: 'This run has no editions.' }))
    ui.itemsPager.hidden = pages <= 1
    ui.itemsLabel.textContent = `Page ${numbers.format(shown + 1)} of ${numbers.format(pages)}`
    renderSelection()
  }

  function itemRow(item, index) {
    const id = `admin-migration-history-item-${index}`
    const detail = item.reason && el('small', { id: id + '-reason', className: 'migration-detail', textContent: item.reason })
    const node = el('li', { className: 'migration-item' })
    node.dataset.status = item.status
    let title
    if (eligible(item)) {
      const box = el('input', { type: 'checkbox', id, checked: picked.has(item.bookId) })
      if (detail) box.setAttribute('aria-describedby', detail.id)
      box.onchange = () => {
        if (box.checked) picked.add(item.bookId)
        else picked.delete(item.bookId)
        ui.consent.checked = false
        renderSelection()
      }
      boxes.set(item.bookId, box)
      node.append(box)
      title = el('label', { htmlFor: id, textContent: item.title })
    } else {
      node.append(el('span', { className: 'migration-gap' }))
      title = el('strong', { textContent: item.title })
    }
    node.append(el('div', { className: 'migration-text' }, title,
      el('small', { textContent: [item.format, size(item.bytes)].filter(Boolean).join(' · ') }), detail),
      tag(statusLabels[item.status] ?? item.status, statusTones[item.status] ?? ''))
    return node
  }

  function renderSelection() {
    let bytes = 0
    for (const item of review.items) if (picked.has(item.bookId)) bytes += item.bytes
    const total = review.items.filter(eligible).length
    ui.selectAll.textContent = total === 1 ? 'Select eligible copy' : `Select all ${numbers.format(total)} eligible`
    ui.selection.textContent = `${numbers.format(picked.size)} of ${plural(total, 'copy', 'copies')} selected · ${size(bytes)}`
    ui.apply.textContent = !picked.size ? (action === 'undo' ? 'Undo copies' : 'Restore copies')
      : `${action === 'undo' ? 'Undo' : 'Restore'} ${plural(picked.size, 'copy', 'copies')}`
    controls()
  }

  function openReview(runId) {
    if (pending) return
    run('Reviewing copy run…', 'Could not review this run.', async (fetch) => {
      const data = await fetch(base + '/transfers/review', 'POST', { runId })
      rollback.dismiss()
      if (review?.runId !== runId) {
        action = undefined
        shown = 0
      }
      adopt(data)
      focusNext = ui.title
      return `Reviewed ${runName(data)}. ${plural(counted('ready'), 'copy', 'copies')} can be undone, ${plural(counted('hidden'), 'copy', 'copies')} can be restored.`
    })
  }

  function dismiss() {
    review = action = boxes = undefined
    picked.clear()
    stale = false
    ui.consent.checked = false
    ui.panel.hidden = true
    ui.items.replaceChildren()
  }

  function closeReview() {
    if (pending || !review) return
    const runId = review.runId
    dismiss()
    if (list) renderRuns()
    controls()
    const trigger = [...ui.runs.querySelectorAll('button')].find((node) => node.dataset.run === String(runId))
    ;(trigger ?? ui.node.querySelector('summary')).focus()
  }

  function choose(next) {
    if (pending || next === action) return
    action = next
    picked.clear()
    ui.consent.checked = false
    shown = 0
    renderReview()
  }

  function selectAll() {
    for (const item of review.items) if (eligible(item)) picked.add(item.bookId)
    for (const [id, box] of boxes) box.checked = picked.has(id)
    ui.consent.checked = false
    renderSelection()
  }

  function clearSelection() {
    picked.clear()
    for (const box of boxes.values()) box.checked = false
    ui.consent.checked = false
    renderSelection()
  }

  function turn(step) {
    shown += step
    renderItems()
    ui.title.focus()
  }

  function apply() {
    if (pending || blocked() || !action || reason()) return
    const sent = review
    const verb = action
    const bookIds = [...picked]
    const count = plural(bookIds.length, 'copy', 'copies')
    run(verb === 'undo' ? `Undoing ${count}…` : `Restoring ${count}…`,
      verb === 'undo' ? 'Could not undo.' : 'Could not restore.', async (fetch) => {
        let data
        try {
          data = await fetch(base + '/transfers/apply', 'POST', { runId: sent.runId, action: verb, revision: sent.revision, bookIds })
        } catch (error) {
          if (error.name === 'AbortError') throw error
          if (error.status !== 409) {
            if (error.status == null || error.status >= 500) {
              stale = true
              changed()
              throw Object.assign(new Error(`${error.message} Review again to see whether it was applied.`), { status: error.status })
            }
            throw error
          }
          stale = true
          changed()
          adopt(await fetch(base + '/transfers/review', 'POST', { runId: sent.runId }))
          focusNext = ui.title
          return `${error.message} Check the refreshed review and select again.`
        }
        changed()
        adopt(data)
        focusNext = ui.title
        try {
          list = await fetch(`${base}/transfers?page=${list?.page ?? 0}`)
          renderRuns()
        } catch (error) {
          if (error.name === 'AbortError') throw error
        }
        return verb === 'undo'
          ? `Hid ${count} from everyone. Storage was not freed and the source was not changed.`
          : `Restored ${count} for everyone who can open the library.`
      }, true)
  }

  function refresh() {
    if (!ui) return
    if (review) stale = true
    rollback.refresh()
    if (!pending) loadRuns(list?.page ?? 0, true)
    controls()
  }

  function clear() {
    loader?.abort()
    rollback.clear()
    picked.clear()
    ui = scope = loader = list = review = action = boxes = focusNext = undefined
    pending = writing = stale = false
    shown = 0
  }

  function show(signal) {
    clear()
    scope = signal
    ui = build()
    const parts = rollback.build(signal)
    ui.pager.after(parts.bar)
    ui.panel.after(parts.panel)
    const listeners = { signal }
    ui.retry.addEventListener('click', () => loadRuns(list?.page ?? 0), listeners)
    ui.previous.addEventListener('click', () => loadRuns(list.page - 1), listeners)
    ui.next.addEventListener('click', () => loadRuns(list.page + 1), listeners)
    ui.close.addEventListener('click', closeReview, listeners)
    ui.again.addEventListener('click', () => openReview(review.runId), listeners)
    ui.undo.addEventListener('change', () => choose('undo'), listeners)
    ui.restore.addEventListener('change', () => choose('restore'), listeners)
    ui.selectAll.addEventListener('click', selectAll, listeners)
    ui.clearPicks.addEventListener('click', clearSelection, listeners)
    ui.itemsPrevious.addEventListener('click', () => turn(-1), listeners)
    ui.itemsNext.addEventListener('click', () => turn(1), listeners)
    ui.consent.addEventListener('change', controls, listeners)
    ui.apply.addEventListener('click', apply, listeners)
    ui.panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !pending) {
        event.preventDefault()
        closeReview()
      }
    }, listeners)
    loadRuns(0, true)
    return ui.node
  }

  return { show, clear, controls, refresh, writing: () => writing }
}
