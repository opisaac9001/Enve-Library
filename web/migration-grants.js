const providers = { enve: 'Enve Library', grimmory: 'Grimmory', audiobookshelf: 'Audiobookshelf' }
const permissionLabels = {
  admin: 'Administrator', canDownload: 'Download', canUpload: 'Upload', canEditMetadata: 'Edit metadata',
  canBulkEditMetadata: 'Bulk edit metadata', canDeleteBook: 'Delete books', canManageLibrary: 'Manage libraries',
  canAccessBookdrop: 'Bookdrop', canAccessTaskManager: 'Task manager', canAccessLibraryStats: 'Library statistics',
  canAccessUserStats: 'Reader statistics', canAccessOpds: 'OPDS catalog', canSyncKoReader: 'KOReader sync',
  canCreateApiKeys: 'Create API keys', canEmailBook: 'Email books', canSyncKobo: 'Kobo sync',
}

export function permissionNames(list) {
  return list.map((key) => permissionLabels[key] ?? key.replace(/^can/, '').replace(/([a-z])([A-Z])/g, '$1 $2'))
}

export function grantHistory({ base, call, status, kit, blocked, notify, changed }) {
  const { el, button, tag, plural, moments, numbers } = kit
  const picked = new Set()
  let ui, scope, loader, list, boxes, focusNext
  let pending = false, writing = false, queued = false

  const live = (current) => current && current === scope && !current.aborted
  const removable = () => list?.items.filter((entry) => entry.canUndo) ?? []

  function build() {
    const count = el('span', { className: 'migration-hint' })
    const summary = el('summary', {}, el('strong', { textContent: 'Reader access grants' }), count)
    const note = el('p', { className: 'migration-hint', textContent: 'Any administrator can remove active grants here without connecting to the source. To restore access, use Accounts or review the reader again.' })
    const error = el('p', { className: 'migration-space', hidden: true })
    error.dataset.tone = 'danger'
    const retry = button('Try again', 'ghost btn-small')
    retry.hidden = true
    const title = el('h4', { id: 'admin-migration-grants-title', tabIndex: -1, textContent: 'Active grants' })
    const items = el('ol', { className: 'migration-items' })
    items.setAttribute('aria-labelledby', title.id)
    const previous = button('Newer grants', 'ghost btn-small')
    const next = button('Older grants', 'ghost btn-small')
    const pageLabel = el('span', { className: 'migration-hint' })
    const pager = el('nav', { className: 'migration-pager', hidden: true }, previous, pageLabel, next)
    pager.setAttribute('aria-label', 'Reader access grants pages')
    const selectAll = button('Select all removable', 'ghost btn-small')
    const clearPicks = button('Clear selection', 'ghost btn-small')
    const toolbar = el('div', { className: 'migration-toolbar' }, selectAll, clearPicks)
    const explain = el('p', { className: 'migration-hint', textContent: 'Removing access takes away only the library shown for each selected reader. API keys limited to that library are revoked. Notes, highlights, reading history and media files are kept, and other libraries and permissions stay as they are.' })
    const selection = el('p', { className: 'migration-space' })
    const chosen = el('ul', { className: 'migration-readers' })
    chosen.setAttribute('aria-label', 'Selected readers')
    const consent = el('input', { type: 'checkbox', id: 'admin-migration-grants-consent' })
    const consentText = el('span')
    const consentRow = el('label', { className: 'migration-check' }, consent, consentText)
    const blocker = el('small', { className: 'migration-hint', id: 'admin-migration-grants-blocker' })
    blocker.setAttribute('role', 'status')
    const remove = button('Remove access', 'primary')
    remove.setAttribute('aria-describedby', blocker.id)
    const actions = el('div', { className: 'migration-actions' }, blocker, remove)
    const node = el('details', { className: 'migration-history' }, summary,
      el('div', { className: 'migration-history-body' }, note, error, retry, title, items, pager,
        toolbar, explain, selection, chosen, consentRow, actions))
    return { node, count, error, retry, title, items, previous, next, pageLabel, pager, selectAll, clearPicks, toolbar,
      explain, selection, chosen, consent, consentText, consentRow, blocker, remove, actions }
  }

  function reason() {
    if (!picked.size) return 'Select readers to remove access.'
    const counts = new Map()
    for (const entry of list.items) {
      if (!picked.has(entry.id)) continue
      const count = (counts.get(entry.username) ?? 0) + 1
      if (count >= entry.libraryCount) return `Keep at least one library for ${entry.username}. Deselect a grant above.`
      counts.set(entry.username, count)
    }
    if (blocked()) return 'Wait for the current migration step to finish.'
    if (!ui.consent.checked) return 'Confirm the removal to continue.'
    return ''
  }

  function controls() {
    if (!ui) return
    const idle = !pending
    const ready = idle && Boolean(list)
    ui.retry.disabled = !idle
    ui.previous.disabled = !idle || !list?.page
    ui.next.disabled = !idle || !list || list.page >= list.pages - 1
    for (const box of boxes?.values() ?? []) box.disabled = !ready
    ui.selectAll.disabled = !ready || !removable().some((entry) => !picked.has(entry.id))
    ui.clearPicks.disabled = !idle || !picked.size
    ui.consent.disabled = !ready || !picked.size
    const why = reason()
    ui.blocker.textContent = why
    ui.remove.disabled = !ready || Boolean(why)
    ui.node.setAttribute('aria-busy', String(pending))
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
        if (queued) {
          queued = false
          load(list?.page ?? 0, true)
        }
      }
    }
  }

  function adopt(data, keep = false) {
    list = data
    const retained = new Set(keep ? removable().map(entry => entry.id) : [])
    const before = picked.size
    for (const id of picked) if (!retained.has(id)) picked.delete(id)
    if (keep && before > picked.size) status.textContent += ' Some selected grants are no longer available on this page.'
    ui.consent.checked = false
    ui.retry.hidden = ui.error.hidden = true
    ui.count.textContent = ' · ' + plural(list.total, 'active grant')
    boxes = new Map()
    ui.items.replaceChildren(...list.items.map(row))
    if (!list.items.length) ui.items.append(el('li', { className: 'migration-hint', textContent: 'No active grants. New grants appear here until removed.' }))
    ui.pager.hidden = list.pages <= 1
    ui.pageLabel.textContent = `Page ${numbers.format(list.page + 1)} of ${numbers.format(list.pages)}`
    const none = !removable().length
    for (const node of [ui.toolbar, ui.explain, ui.selection, ui.chosen, ui.consentRow, ui.actions]) node.hidden = none
    renderSelection()
  }

  function forget() {
    list = undefined
    picked.clear()
    boxes = new Map()
    ui.items.replaceChildren()
    ui.pager.hidden = true
    ui.count.textContent = ' · unavailable'
    for (const node of [ui.toolbar, ui.explain, ui.selection, ui.chosen, ui.consentRow, ui.actions]) node.hidden = true
    ui.retry.hidden = false
  }

  function row(entry, index) {
    const id = `admin-migration-grant-${index}`
    const meta = el('small', { id: id + '-meta', textContent: [entry.library, providers[entry.provider] ?? entry.provider,
      entry.grantedBy && 'granted by ' + entry.grantedBy, moments.format(new Date(entry.createdAt))].filter(Boolean).join(' · ') })
    const detail = !entry.canUndo && el('small', { id: id + '-reason', className: 'migration-detail',
      textContent: `This is the only library this reader can open. Add another library for them in Accounts first, then remove this one.` })
    const node = el('li', { className: 'migration-item' })
    let title
    if (entry.canUndo) {
      const box = el('input', { type: 'checkbox', id, checked: picked.has(entry.id) })
      box.setAttribute('aria-describedby', meta.id)
      box.onchange = () => {
        if (box.checked) picked.add(entry.id)
        else picked.delete(entry.id)
        ui.consent.checked = false
        renderSelection()
      }
      boxes.set(entry.id, box)
      node.append(box)
      title = el('label', { htmlFor: id }, el('bdi', { textContent: entry.username }))
    } else {
      node.append(el('span', { className: 'migration-gap' }))
      title = el('strong', {}, el('bdi', { textContent: entry.username }))
    }
    node.append(el('div', { className: 'migration-text' }, title, meta, detail),
      tag(entry.canUndo ? 'Removable' : 'Only library', entry.canUndo ? 'ready' : 'review'))
    return node
  }

  function renderSelection() {
    const chosen = list.items.filter((entry) => picked.has(entry.id))
    ui.selection.textContent = `${numbers.format(picked.size)} of ${plural(removable().length, 'removable grant')} selected.`
    ui.chosen.replaceChildren(...chosen.map((entry) => el('li', {}, el('bdi', { textContent: entry.username }), ' · ' + entry.library)))
    const readers = new Set(chosen.map(entry => entry.username)).size
    ui.consentText.textContent = picked.size
      ? `Remove the selected access for ${plural(readers, 'reader')}. Keys for those libraries stop working. Notes and media stay.`
      : 'Select readers to confirm removing their access.'
    ui.remove.textContent = picked.size ? `Remove access for ${plural(readers, 'reader')}` : 'Remove access'
    controls()
  }

  function load(page, quiet) {
    run(quiet ? '' : 'Loading reader access grants…', 'Could not load reader access grants.', async (fetch) => {
      try {
        adopt(await fetch(`${base}/reader-grants?page=${page}`), quiet)
      } catch (error) {
        if (error.name !== 'AbortError' && ui) forget()
        throw error
      }
      if (quiet) return ''
      focusNext = ui.title
      return `Reader access grants page ${numbers.format(list.page + 1)} of ${numbers.format(list.pages)}.`
    })
  }

  function selectAll() {
    for (const entry of removable()) picked.add(entry.id)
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

  function undo() {
    if (pending || !list || reason()) return
    const sent = list
    const ids = [...picked]
    const count = plural(ids.length, 'grant')
    run(`Removing ${count}…`, 'Could not remove access.', async (fetch) => {
      let result, note
      try {
        result = await fetch(base + '/reader-grants/undo', 'POST', { ids, page: sent.page, revision: sent.revision, confirm: true })
      } catch (error) {
        if (error.name === 'AbortError') throw error
        if (error.status !== 409 && error.status != null && error.status < 500) throw error
        note = error.status === 409
          ? `${error.message} The history was refreshed. Select again.`
          : `Enve Library did not confirm the removal. ${error.message} Check the refreshed history to see whether it was applied.`
      }
      changed()
      focusNext = ui.title
      try {
        adopt(await fetch(`${base}/reader-grants?page=${sent.page}`))
      } catch (error) {
        if (error.name === 'AbortError') throw error
        forget()
        note = [note, 'Could not refresh reader access grants.'].filter(Boolean).join(' ')
      }
      return [result && `Removed ${plural(result.removed, 'grant')}. Notes and media were kept.`, note,
        'Any open media preview must be refreshed before copying.'].filter(Boolean).join(' ')
    }, true)
  }

  function refresh() {
    if (!ui) return
    if (pending) queued = true
    else load(list?.page ?? 0, true)
  }

  function clear() {
    loader?.abort()
    picked.clear()
    ui = scope = loader = list = boxes = focusNext = undefined
    pending = writing = queued = false
  }

  function show(signal) {
    clear()
    scope = signal
    ui = build()
    const listeners = { signal }
    ui.retry.addEventListener('click', () => load(list?.page ?? 0), listeners)
    ui.previous.addEventListener('click', () => load(list.page - 1), listeners)
    ui.next.addEventListener('click', () => load(list.page + 1), listeners)
    ui.selectAll.addEventListener('click', selectAll, listeners)
    ui.clearPicks.addEventListener('click', clearSelection, listeners)
    ui.consent.addEventListener('change', controls, listeners)
    ui.remove.addEventListener('click', undo, listeners)
    load(0, true)
    return ui.node
  }

  return { show, clear, controls, refresh, writing: () => writing }
}
