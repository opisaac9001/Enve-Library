const runLimit = 25
const entryLimit = 500
const copyPage = 25
const statusLabels = { ready: 'Can hide', hidden: 'Hidden', existing: 'Already in Enve', protected: 'Protected' }
const statusTones = { ready: 'ready', hidden: 'review' }
const joined = new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' })

export function migrationRollback({ base, kit, run, busy, blocked, focus, runName, opened, reload, rolledBack }) {
  const { el, button, tag, plural, size, moments, numbers } = kit
  const chosen = new Map()
  const copies = new Set()
  const clubs = new Set()
  const grants = new Set()
  let ui, review, sent, clubIndex
  let runBoxes = new Map(), copyRows = new Map(), clubRows = new Map(), grantBoxes = new Map()
  let stale = false, shown = 0, notice = ''

  const edition = (count) => plural(count, 'edition')
  const copyCount = (count) => plural(count, 'copy', 'copies')
  const entries = () => [...chosen.values()].reduce((sum, entry) => sum + entry.total, 0)
  const group = () => chosen.values().next().value?.group
  const sameRuns = () => Boolean(sent) && sent.runIds.length === chosen.size && sent.runIds.every((id) => chosen.has(id))
  const hideable = (item) => item.status === 'ready' && (item.clubIds ?? []).every((id) => clubIndex.has(id))
  const bulk = (item) => hideable(item) && !item.clubIds?.length
  const pageItems = () => review.items.slice(shown * copyPage, (shown + 1) * copyPage)
  const clubNames = (ids) => joined.format(ids.map((id) => clubIndex.get(id).name))
  const confirmations = () => [ui.hideOk, ui.closeOk, ui.revokeOk]

  function required() {
    const ids = new Set()
    for (const item of review.items) if (copies.has(item.bookId)) for (const id of item.clubIds ?? []) ids.add(id)
    return ids
  }

  function refuse(entry) {
    if (chosen.size && entry.rollbackGroup !== group()) return true
    return chosen.size >= runLimit || entries() + entry.total > entryLimit
  }

  function barReason() {
    if (!chosen.size) return 'Select a run to review.'
    if (entries() > entryLimit) return `Untick runs to stay within ${edition(entryLimit)}.`
    return ''
  }

  function reason() {
    if (stale) return 'Review again to check what changed before continuing.'
    if (!sameRuns()) return 'Run selection changed. Review again.'
    if (!copies.size && !clubs.size && !grants.size) return 'Choose copies, clubs or grants to continue.'
    const gaps = [...required()].filter((id) => !clubs.has(id))
    if (gaps.length) return `Choose to close ${clubNames(gaps)} or deselect the copies that use ${gaps.length === 1 ? 'it' : 'them'}.`
    if (blocked()) return 'Wait for the current migration step to finish.'
    if ((copies.size && !ui.hideOk.box.checked) || (clubs.size && !ui.closeOk.box.checked) ||
        (grants.size && !ui.revokeOk.box.checked)) return 'Tick each confirmation to continue.'
    return ''
  }

  function confirmation(name) {
    const box = el('input', { type: 'checkbox', id: 'admin-migration-rollback-' + name })
    const text = el('span')
    return { box, text, row: el('label', { className: 'migration-check' }, box, text) }
  }

  function pager(label, previousText, nextText) {
    const previous = button(previousText, 'ghost btn-small')
    const next = button(nextText, 'ghost btn-small')
    const text = el('span', { className: 'migration-hint' })
    const nav = el('nav', { className: 'migration-pager' }, previous, text, next)
    nav.setAttribute('aria-label', label)
    return { previous, next, text, nav }
  }

  function section(id, heading, note, ...children) {
    const node = el('section', { className: 'rollback-section' }, el('h5', { id, textContent: heading }),
      el('p', { className: 'migration-hint', textContent: note }), ...children)
    node.setAttribute('aria-labelledby', id)
    return node
  }

  function list(labelledBy) {
    const node = el('ol', { className: 'migration-items' })
    node.setAttribute('aria-labelledby', labelledBy)
    return node
  }

  function fact(label, value) {
    return el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: value }))
  }

  function build(signal) {
    const limits = el('p', { className: 'migration-hint', id: 'admin-migration-rollback-limits',
      textContent: `Select up to ${numbers.format(runLimit)} of your runs from one source account and library pair. Review up to ${edition(entryLimit)} at a time.` })
    const tally = el('p', { className: 'rollback-tally' })
    const picks = el('ul', { className: 'rollback-picks' })
    picks.setAttribute('aria-label', 'Runs ticked for rollback')
    const note = el('p', { className: 'migration-space', hidden: true })
    const why = el('small', { className: 'migration-hint', id: 'admin-migration-rollback-why' })
    const open = button('Review rollback', 'primary btn-small')
    open.setAttribute('aria-describedby', why.id)
    const drop = button('Clear runs', 'ghost btn-small')
    const bar = el('section', { className: 'rollback-bar', hidden: true, tabIndex: -1 }, limits, tally, picks, note,
      el('div', { className: 'migration-actions' }, why, drop, open))
    bar.setAttribute('aria-label', 'Rollback of several runs')

    const title = el('h4', { id: 'admin-migration-rollback-title', tabIndex: -1 })
    const again = button('Review again', 'ghost btn-small')
    const close = button('Close review', 'ghost btn-small')
    const facts = el('dl', { className: 'migration-facts' })
    const runs = el('ul', { className: 'migration-readers' })
    runs.setAttribute('aria-label', 'Runs in this review')
    const intro = el('p', { className: 'migration-hint', textContent: 'Choose what to undo. Unchecked items stay as they are.' })

    const choose = button('Choose eligible on this page', 'ghost btn-small')
    const clearCopies = button('Clear chosen copies', 'ghost btn-small')
    const items = list('admin-migration-rollback-copies')
    const itemsPager = pager('Copy pages', 'Previous', 'Next')
    const copySection = section('admin-migration-rollback-copies', 'Copies',
      'Hidden books stay in storage. Restore them from the individual run review. Select club picks individually.',
      el('div', { className: 'migration-toolbar' }, choose, clearCopies), items, itemsPager.nav)

    const clubList = list('admin-migration-rollback-clubs')
    const clubSection = section('admin-migration-rollback-clubs', 'Imported clubs',
      'These private lists you imported use books from the selected runs. Closing a club keeps a private copy of its list for 90 days. Recover it from Clubs › Reading lists.', clubList)

    const grantList = list('admin-migration-rollback-grants')
    const grantsPager = pager('Grant pages', 'Previous grants', 'Next grants')
    const grantSection = section('admin-migration-rollback-grants', 'Whole-library access',
      'These grants share the same source account and library pair. Check the dates. Some may belong to other runs. Changing grant pages clears all selections.',
      grantList, grantsPager.nav)

    const summary = el('p', { className: 'migration-space' })
    const needs = el('p', { className: 'migration-space', hidden: true })
    needs.dataset.tone = 'danger'
    const hideOk = confirmation('hide')
    const closeOk = confirmation('close')
    const revokeOk = confirmation('revoke')
    const readers = el('ul', { className: 'migration-readers' })
    readers.setAttribute('aria-label', 'Readers losing access')
    const kept = el('p', { className: 'migration-hint', textContent: 'Accounts, private notes, highlights and reading history stay intact.' })
    const blocker = el('small', { className: 'migration-hint', id: 'admin-migration-rollback-blocker' })
    const apply = button('Roll back', 'primary')
    apply.setAttribute('aria-describedby', blocker.id)
    const panel = el('section', { className: 'migration-history-review rollback-review', hidden: true },
      el('div', { className: 'migration-head' }, title, el('div', { className: 'migration-toolbar' }, again, close)),
      facts, runs, intro, copySection, clubSection, grantSection, summary, needs,
      hideOk.row, closeOk.row, readers, revokeOk.row, kept, el('div', { className: 'migration-actions' }, blocker, apply))
    panel.setAttribute('aria-labelledby', title.id)

    ui = { bar, tally, picks, note, why, open, drop, panel, title, again, close, facts, runs, choose, clearCopies, items,
      itemsPager, clubSection, clubList, grantSection, grantList, grantsPager, summary, needs, hideOk, closeOk, revokeOk,
      readers, blocker, apply }

    const listeners = { signal }
    open.addEventListener('click', () => load([...chosen.keys()], 0), listeners)
    drop.addEventListener('click', untickAll, listeners)
    again.addEventListener('click', () => load([...chosen.keys()], sameRuns() ? sent.grantPage : 0), listeners)
    close.addEventListener('click', closeReview, listeners)
    choose.addEventListener('click', chooseCopies, listeners)
    clearCopies.addEventListener('click', () => {
      copies.clear()
      for (const { box } of copyRows.values()) if (box) box.checked = false
      picksChanged()
    }, listeners)
    itemsPager.previous.addEventListener('click', () => turn(-1), listeners)
    itemsPager.next.addEventListener('click', () => turn(1), listeners)
    grantsPager.previous.addEventListener('click', () => load(sent.runIds, review.grants.page - 1), listeners)
    grantsPager.next.addEventListener('click', () => load(sent.runIds, review.grants.page + 1), listeners)
    for (const { box } of confirmations()) box.addEventListener('change', controls, listeners)
    apply.addEventListener('click', submit, listeners)
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !busy()) {
        event.preventDefault()
        closeReview()
      }
    }, listeners)
    return { bar, panel }
  }

  function listed(items) {
    runBoxes = new Map()
    const dropped = []
    for (const entry of items) {
      const kept = chosen.get(entry.runId)
      if (!kept) continue
      if (entry.rollbackGroup === kept.group) kept.total = entry.total
      else {
        chosen.delete(entry.runId)
        dropped.push(kept.label)
      }
    }
    if (dropped.length)
      notice = `${joined.format(dropped)} can no longer join this rollback and ${dropped.length === 1 ? 'was' : 'were'} unticked.`
  }

  function pickFor(entry, index, label) {
    if (!entry.rollbackGroup) return null
    const box = el('input', { type: 'checkbox', id: `admin-migration-rollback-run-${index}`, checked: chosen.has(entry.runId) })
    box.setAttribute('aria-label', `Include ${label} in rollback`)
    box.setAttribute('aria-describedby', 'admin-migration-rollback-limits')
    box.onchange = () => {
      if (box.checked) chosen.set(entry.runId, { runId: entry.runId, group: entry.rollbackGroup, total: entry.total, label })
      else chosen.delete(entry.runId)
      notice = ''
      update()
    }
    runBoxes.set(entry.runId, { box, entry })
    return box
  }

  function update() {
    if (!ui) return
    if (review && !sameRuns()) {
      dismiss()
      notice = 'Run selection changed. Review again to choose what to undo.'
    }
    const runs = [...chosen.values()]
    ui.tally.textContent = runs.length ? `${plural(runs.length, 'run')} selected · ${edition(entries())}` : 'No runs selected.'
    ui.picks.replaceChildren(...runs.map((entry) => {
      const untick = button('Remove', 'ghost btn-small')
      untick.setAttribute('aria-label', 'Remove from selection ' + entry.label)
      untick.onclick = () => untickRun(entry.runId)
      return el('li', {}, el('span', { textContent: entry.label }), untick)
    }))
    ui.note.textContent = notice
    ui.note.hidden = !notice
    ui.bar.hidden = !runs.length && !runBoxes.size && !notice
    controls()
  }

  function untickRun(runId) {
    chosen.delete(runId)
    const shownBox = runBoxes.get(runId)?.box
    if (shownBox) shownBox.checked = false
    notice = ''
    update()
    ui.bar.focus()
  }

  function untickAll() {
    chosen.clear()
    for (const { box } of runBoxes.values()) box.checked = false
    notice = ''
    update()
    ui.bar.focus()
  }

  function controls() {
    if (!ui) return
    const idle = !busy()
    for (const { box, entry } of runBoxes.values()) box.disabled = !idle || (!box.checked && refuse(entry))
    for (const node of ui.picks.querySelectorAll('button')) node.disabled = !idle
    const why = barReason()
    ui.why.textContent = why
    ui.open.disabled = !idle || Boolean(why)
    ui.drop.disabled = !idle || !chosen.size
    if (!review) return
    const ready = idle && !stale
    ui.again.disabled = !idle || Boolean(why)
    ui.close.disabled = !idle
    for (const { box } of copyRows.values()) if (box) box.disabled = !ready
    for (const { box } of clubRows.values()) box.disabled = !ready
    for (const box of grantBoxes.values()) box.disabled = !ready
    ui.choose.disabled = !ready || !pageItems().some((item) => bulk(item) && !copies.has(item.bookId))
    ui.clearCopies.disabled = !idle || !copies.size
    ui.itemsPager.previous.disabled = !idle || !shown
    ui.itemsPager.next.disabled = !idle || shown >= Math.ceil(review.items.length / copyPage) - 1
    ui.grantsPager.previous.disabled = !idle || !review.grants.page
    ui.grantsPager.next.disabled = !idle || review.grants.page >= review.grants.pages - 1
    for (const { box } of confirmations()) box.disabled = !ready
    const blocker = reason()
    ui.blocker.textContent = blocker
    ui.apply.disabled = !ready || Boolean(blocker)
  }

  function load(runIds, grantPage) {
    if (busy() || !runIds.length) return
    run('Reviewing rollback…', 'Could not review the rollback.', async (fetch) => {
      adopt(await fetch(base + '/rollback/review', 'POST', { runIds, grantPage }), runIds)
      focus(ui.title)
      return `Reviewed ${plural(review.runs.length, 'run')}. ${copyCount(review.items.filter(hideable).length)} can be hidden, ${plural(review.clubs.length, 'club')} can be closed and ${plural(review.grants.items.filter(item => item.canUndo).length, 'grant')} can be removed on this page. Nothing is chosen yet.`
    })
  }

  function adopt(data, runIds) {
    const same = sent?.runIds.join() === runIds.join()
    opened()
    review = data
    sent = { runIds, grantPage: data.grants.page }
    clubIndex = new Map(data.clubs.map((club) => [club.id, club]))
    stale = false
    copies.clear()
    clubs.clear()
    grants.clear()
    for (const { box } of confirmations()) box.checked = false
    shown = same ? Math.min(shown, Math.max(0, Math.ceil(data.items.length / copyPage) - 1)) : 0
    renderReview()
  }

  function renderReview() {
    const editions = review.runs.reduce((sum, entry) => sum + entry.total, 0)
    ui.title.textContent = 'Rollback review · ' + runName(review)
    ui.facts.replaceChildren(fact('Runs', numbers.format(review.runs.length)), fact('Editions', numbers.format(editions)),
      fact('Can hide', numbers.format(review.items.filter(hideable).length)),
      fact('Already hidden', numbers.format(review.items.filter((item) => item.status === 'hidden').length)))
    ui.runs.replaceChildren(...review.runs.map((entry) =>
      el('li', { textContent: `${moments.format(new Date(entry.createdAt))} · ${entry.runId.slice(0, 8)} · ${edition(entry.total)}` })))
    clubRows = new Map()
    ui.clubList.replaceChildren(...review.clubs.map(clubRow))
    ui.clubSection.hidden = !review.clubs.length
    grantBoxes = new Map()
    const { page, pages, total, items } = review.grants
    ui.grantList.replaceChildren(...items.map(grantRow))
    ui.grantSection.hidden = !total
    ui.grantsPager.nav.hidden = pages <= 1
    ui.grantsPager.text.textContent = `Page ${numbers.format(page + 1)} of ${numbers.format(pages)} · ${plural(total, 'grant')}`
    renderCopies()
    ui.panel.hidden = false
  }

  function renderCopies() {
    const pages = Math.max(1, Math.ceil(review.items.length / copyPage))
    copyRows = new Map()
    ui.items.replaceChildren(...pageItems().map((item, offset) => copyRow(item, shown * copyPage + offset)))
    if (!review.items.length) ui.items.append(el('li', { className: 'migration-hint', textContent: 'These runs have no editions.' }))
    ui.itemsPager.nav.hidden = pages <= 1
    ui.itemsPager.text.textContent = `Page ${numbers.format(shown + 1)} of ${numbers.format(pages)}`
    renderChoices()
  }

  function copyRow(item, index) {
    const id = `admin-migration-rollback-copy-${index}`
    const used = item.clubIds ?? []
    const detail = item.reason && el('small', { id: id + '-reason', className: 'migration-detail', textContent: item.reason })
    const link = item.status === 'ready' && used.length > 0 && el('small', { id: id + '-clubs', className: 'migration-detail rollback-link',
      textContent: hideable(item)
        ? `To hide this copy, also close ${clubNames(used)}.`
        : 'Used by a club that cannot be closed here, so it stays.' })
    const node = el('li', { className: 'migration-item' })
    node.dataset.status = item.status
    let box, title
    if (hideable(item)) {
      box = el('input', { type: 'checkbox', id, checked: copies.has(item.bookId) })
      const notes = [detail, link].filter(Boolean).map((part) => part.id)
      if (notes.length) box.setAttribute('aria-describedby', notes.join(' '))
      box.onchange = () => toggle(copies, item.bookId, box.checked)
      node.append(box)
      title = el('label', { htmlFor: id, textContent: item.title })
    } else {
      node.append(el('span', { className: 'migration-gap' }))
      title = el('strong', { textContent: item.title })
    }
    node.append(el('div', { className: 'migration-text' }, title,
      el('small', { textContent: [item.format, size(item.bytes)].filter(Boolean).join(' · ') }), detail, link),
      tag(statusLabels[item.status] ?? item.status, statusTones[item.status] ?? ''))
    copyRows.set(item.bookId, { node, box, item })
    return node
  }

  function clubRow(club, index) {
    const id = `admin-migration-rollback-club-${index}`
    const box = el('input', { type: 'checkbox', id, checked: clubs.has(club.id) })
    const need = el('small', { id: id + '-need', className: 'migration-detail' })
    box.setAttribute('aria-describedby', need.id)
    box.onchange = () => toggle(clubs, club.id, box.checked)
    const node = el('li', { className: 'migration-item' }, box, el('div', { className: 'migration-text' },
      el('label', { htmlFor: id }, el('bdi', { textContent: club.name })),
      el('small', { textContent: `${plural(club.picks, 'pick')} · never used` }), need), tag('90-day recovery', 'review'))
    clubRows.set(club.id, { node, box, need })
    return node
  }

  function grantRow(grant, index) {
    const id = `admin-migration-rollback-grant-${index}`
    const meta = el('small', { id: id + '-meta', textContent: 'Granted ' + moments.format(new Date(grant.createdAt)) })
    const node = el('li', { className: 'migration-item' })
    let title, detail
    if (grant.canUndo) {
      const box = el('input', { type: 'checkbox', id, checked: grants.has(grant.id) })
      box.setAttribute('aria-describedby', meta.id)
      box.onchange = () => toggle(grants, grant.id, box.checked)
      grantBoxes.set(grant.id, box)
      node.append(box)
      title = el('label', { htmlFor: id }, el('bdi', { textContent: grant.username }))
    } else {
      node.append(el('span', { className: 'migration-gap' }))
      title = el('strong', {}, el('bdi', { textContent: grant.username }))
      detail = el('small', { className: 'migration-detail', textContent: 'This is the only library this reader can open. Add another library for them in Accounts first.' })
    }
    node.append(el('div', { className: 'migration-text' }, title, meta, detail),
      tag(grant.canUndo ? 'Removable' : 'Only library', grant.canUndo ? 'ready' : 'review'))
    return node
  }

  function toggle(set, id, on) {
    if (on) set.add(id)
    else set.delete(id)
    picksChanged()
  }

  function picksChanged() {
    for (const { box } of confirmations()) box.checked = false
    renderChoices()
  }

  function renderChoices() {
    for (const { node, item } of copyRows.values())
      node.dataset.needs = String(copies.has(item.bookId) && (item.clubIds ?? []).some((id) => !clubs.has(id)))
    for (const [id, { node, need }] of clubRows) {
      const count = review.items.filter((item) => copies.has(item.bookId) && item.clubIds?.includes(id)).length
      need.textContent = count ? `Required to hide ${copyCount(count)} you chose.` : 'Optional.'
      node.dataset.needs = String(count > 0 && !clubs.has(id))
    }
    const gaps = [...required()].filter((id) => !clubs.has(id))
    ui.needs.hidden = !gaps.length
    ui.needs.textContent = gaps.length
      ? `The chosen copies are used by ${clubNames(gaps)}. Choose to close ${gaps.length === 1 ? 'that club' : 'those clubs'} or deselect those copies.`
      : ''

    const removable = review.grants.items.filter((grant) => grant.canUndo).length
    ui.summary.textContent = `Selected · ${numbers.format(copies.size)} of ${copyCount(review.items.filter(hideable).length)} · ` +
      `${numbers.format(clubs.size)} of ${plural(review.clubs.length, 'club')} · ${numbers.format(grants.size)} of ${plural(removable, 'removable grant')} on this page.`

    ui.hideOk.row.hidden = !copies.size
    ui.hideOk.text.textContent = `Hide ${copyCount(copies.size)} from everyone. Keep the files for restoration.`
    ui.closeOk.row.hidden = !clubs.size
    ui.closeOk.text.textContent = clubs.size
      ? `Close ${clubNames([...clubs])}. Members, posts, votes and attendance are not restored. I can recover the list as a new private club for 90 days.`
      : ''
    const leaving = review.grants.items.filter((grant) => grants.has(grant.id))
    const readers = new Set(leaving.map((grant) => grant.username)).size
    ui.readers.replaceChildren(...leaving.map((grant) => el('li', {}, el('bdi', { textContent: grant.username }))))
    ui.readers.hidden = ui.revokeOk.row.hidden = !grants.size
    ui.revokeOk.text.textContent = `Remove access to all of ${review.library} for ${plural(readers, 'reader')} and revoke their API keys for this library.`

    ui.apply.textContent = actions(copies.size, clubs.size, grants.size) || 'Roll back'
    controls()
  }

  function actions(hide, close, revoke, done = false) {
    const parts = [hide && `${done ? 'hid' : 'hide'} ${copyCount(hide)}`, close && `${done ? 'closed' : 'close'} ${plural(close, 'club')}`,
      revoke && `${done ? 'removed' : 'remove'} ${plural(revoke, 'grant')}`].filter(Boolean)
    const text = joined.format(parts)
    return text && text[0].toUpperCase() + text.slice(1)
  }

  function chooseCopies() {
    for (const item of pageItems()) if (bulk(item)) copies.add(item.bookId)
    for (const [id, { box }] of copyRows) if (box) box.checked = copies.has(id)
    picksChanged()
  }

  function turn(step) {
    shown += step
    renderCopies()
    ui.title.focus()
  }

  async function refreshList(fetch) {
    try {
      await reload(fetch)
      return ''
    } catch (error) {
      if (error.name === 'AbortError') throw error
      return ' Could not refresh transfer history.'
    }
  }

  function submit() {
    if (busy() || !review || reason()) return
    const body = { runIds: sent.runIds, grantPage: sent.grantPage, revision: review.revision, bookIds: [...copies],
      grantIds: [...grants], clubIds: [...clubs], confirm: true }
    run('Applying the rollback…', 'Could not roll back.', async (fetch) => {
      let result
      try {
        result = await fetch(base + '/rollback/apply', 'POST', body)
      } catch (error) {
        if (error.name === 'AbortError') throw error
        if (error.status === 409) {
          stale = true
          controls()
          adopt(await fetch(base + '/rollback/review', 'POST', { runIds: body.runIds, grantPage: body.grantPage }), body.runIds)
          focus(ui.title)
          return `${error.message} The rollback review was refreshed. Choose again.`
        }
        if (error.status != null && error.status < 500) throw error
        stale = true
        rolledBack()
        controls()
        const note = await refreshList(fetch)
        throw new Error(`Enve Library did not confirm the rollback. ${error.message} Review again to see whether it was applied.${note}`)
      }
      rolledBack()
      dismiss()
      untickAll()
      focus(ui.bar)
      const note = await refreshList(fetch)
      return `${actions(result.hidden, result.closed, result.revoked, true) || 'Nothing needed changing'}. Stored files were kept and no reader records or accounts were removed. Any open media preview must be refreshed before copying.${note}`
    }, true)
  }

  function dismiss() {
    review = sent = clubIndex = undefined
    copies.clear()
    clubs.clear()
    grants.clear()
    stale = false
    shown = 0
    copyRows = new Map()
    clubRows = new Map()
    grantBoxes = new Map()
    if (!ui) return
    ui.panel.hidden = true
    ui.items.replaceChildren()
    ui.clubList.replaceChildren()
    ui.grantList.replaceChildren()
  }

  function closeReview() {
    if (busy() || !review) return
    dismiss()
    controls()
    ;(ui.open.disabled ? ui.bar : ui.open).focus()
  }

  function refresh() {
    if (review) stale = true
    controls()
  }

  function clear() {
    chosen.clear()
    dismiss()
    ui = undefined
    runBoxes = new Map()
    notice = ''
  }

  return { build, listed, pickFor, update, controls, dismiss, refresh, clear }
}
