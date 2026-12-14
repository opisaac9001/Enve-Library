const scanLabels = {
  idle: 'Not scanned yet', running: 'Scanning', completed: 'Scan complete', failed: 'Scan failed', interrupted: 'Scan interrupted',
}
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's')
const sizeUnits = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']

function fileSize(bytes) {
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < sizeUnits.length - 1) {
    value /= 1000
    unit++
  }
  if (!unit) return plural(bytes, 'byte')
  return new Intl.NumberFormat(undefined, {
    style: 'unit', unit: sizeUnits[unit], unitDisplay: 'short', maximumFractionDigits: 1,
  }).format(value)
}

function idleChanges() {
  return { scan: null, reviewed: false, page: 0, more: false, items: null, fetching: null, posting: false, stale: false }
}

export function adminFolders({ $, call, refreshFolders }) {
  const panel = $('#admin-sources')
  const list = $('#admin-sources-list')
  const scanButton = $('#admin-sources-scan')
  const meter = $('#admin-sources-meter')
  const scanStatus = $('#admin-sources-scan-status')
  const scanNote = $('#admin-sources-scan-note')
  const issues = $('#admin-sources-issues')
  const noRoots = $('#admin-sources-no-roots')
  const add = $('#admin-sources-add')
  const picker = $('#admin-sources-picker')
  const rootField = $('#admin-sources-root-field')
  const root = $('#admin-sources-root')
  const up = $('#admin-sources-up')
  const crumbs = $('#admin-sources-crumbs')
  const entries = $('#admin-sources-browse')
  const more = $('#admin-sources-more')
  const reason = $('#admin-sources-reason')
  const watch = $('#admin-sources-watch')
  const connect = $('#admin-sources-connect')
  const status = $('#admin-sources-status')
  const changesBox = $('#admin-sources-changes')
  const changesSummary = $('#admin-sources-changes-summary')
  const changesTabs = [$('#admin-sources-changes-pending'), $('#admin-sources-changes-reviewed')]
  const changesList = $('#admin-sources-changes-list')
  const changesPager = $('#admin-sources-changes-pager')
  const changesPrev = $('#admin-sources-changes-prev')
  const changesPage = $('#admin-sources-changes-page')
  const changesNext = $('#admin-sources-changes-next')
  const changesStatus = $('#admin-sources-changes-status')
  const changesRefresh = $('#admin-sources-changes-refresh')

  let changes = idleChanges()
  let library = null
  let session = null
  let browsing = null
  let view = null
  let place = null
  let timer = 0
  let failures = 0
  let pending = false
  let awaitingScan = false
  let confirming = null
  let rendered = ''
  let restore = null

  const base = () => '/enve/admin/libraries/' + library.id + '/sources'
  const running = () => view?.scan?.state === 'running'
  const locked = () => pending || running()
  const folderTitle = (folder) => folder.path ? folder.path.split('/').at(-1) : folder.name
  const blocked = (button) => button.getAttribute('aria-disabled') === 'true'
  const changesReady = () => view?.scan?.state === 'completed' && Number.isInteger(view.scan.pendingChanges)

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function button(text, className, focus, onclick) {
    const node = element('button', 'btn ' + className, text)
    node.type = 'button'
    node.dataset.focus = focus
    node.onclick = onclick
    return node
  }

  function show(selected) {
    if (library?.id === selected.id && session && !session.signal.aborted) {
      library = selected
      return load(session)
    }
    clear()
    library = selected
    session = new AbortController()
    panel.hidden = false
    status.textContent = 'Loading folders…'
    load(session)
  }

  function clear() {
    session?.abort()
    clearTimeout(timer)
    closePicker(false)
    library = session = view = place = confirming = restore = null
    pending = awaitingScan = false
    failures = 0
    rendered = ''
    panel.hidden = true
    list.replaceChildren()
    issues.replaceChildren()
    scanStatus.textContent = scanNote.textContent = status.textContent = ''
    meter.hidden = scanButton.hidden = noRoots.hidden = add.hidden = true
    root.replaceChildren()
    crumbs.replaceChildren()
    connect.textContent = 'Connect this folder'
    reason.textContent = ''
    watch.checked = true
    resetChanges()
    changesBox.open = false
    changesBox.hidden = true
  }

  function schedule(current, delay) {
    clearTimeout(timer)
    timer = setTimeout(() => load(current), delay)
  }

  async function load(current) {
    clearTimeout(timer)
    try {
      const next = await call(base(), 'GET', undefined, current.signal)
      if (current.signal.aborted) return
      if (!view || failures) status.textContent = ''
      failures = 0
      render(next)
    } catch (error) {
      if (current.signal.aborted) return
      if (!view) return void (status.textContent = error.message)
      if (!failures++) status.textContent = 'Could not refresh folders. Retrying…'
      schedule(current, Math.min(30000, 2000 * 2 ** failures))
    }
  }

  function render(next) {
    const wasRunning = running()
    view = next
    const scanning = running()
    if ((wasRunning || awaitingScan) && !scanning) {
      awaitingScan = false
      refreshFolders()
    }
    renderFolders()
    renderScan()
    syncChanges()
    updateControls()
    if (scanning) schedule(session, document.hidden ? 10000 : 1500)
  }

  function renderFolders() {
    const signature = JSON.stringify([view.folders, confirming, locked()])
    if (signature === rendered) return
    rendered = signature
    if (list.contains(document.activeElement)) restore ??= document.activeElement.dataset.focus
    list.replaceChildren(...view.folders.map(folderRow))
    if (!view.folders.length) list.append(element('li', 'admin-source-empty', 'No folders connected yet.'))
    const lost = document.activeElement === document.body || list.contains(document.activeElement)
    const target = restore && list.querySelector(`[data-focus="${CSS.escape(restore)}"]`)
    if (target && !target.disabled) {
      if (lost) target.focus()
      restore = null
    } else if (!target && !locked()) restore = null
  }

  function folderRow(folder) {
    const item = element('li', 'admin-source')
    const text = element('div', 'admin-source-text')
    const location = folder.path ? folder.name + ' / ' + folder.path : folder.name
    text.append(
      element('strong', '', folderTitle(folder)),
      element('small', '', [location, plural(folder.bookCount, 'book')].join(' · ')),
    )
    if (folder.fixed || !folder.available) {
      const flags = element('small', 'admin-source-flags')
      flags.textContent = [folder.fixed && 'Set by server operator', !folder.available && 'Unavailable'].filter(Boolean).join(' · ')
      text.append(flags)
    }
    item.append(text)
    if (confirming === folder.key) {
      item.append(confirmation(folder))
      return item
    }
    const actions = element('div', 'admin-source-actions')
    const toggle = element('label', 'admin-source-watch')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = folder.watch
    input.disabled = folder.fixed || !folder.available || locked()
    input.dataset.focus = folder.key + ':watch'
    input.onchange = () => mutate(
      () => call(base() + '/' + encodeURIComponent(folder.key), 'PATCH', { revision: view.revision, watch: input.checked }, session.signal),
      (input.checked ? 'Watching ' : 'Stopped watching ') + folderTitle(folder) + '.',
    )
    toggle.append(input, ' Watch')
    actions.append(toggle)
    if (!folder.fixed) {
      const disconnect = button('Disconnect', 'btn-ghost', folder.key + ':remove', () => {
        confirming = folder.key
        restore = folder.key + ':confirm'
        renderFolders()
      })
      disconnect.disabled = locked()
      actions.append(disconnect)
    }
    item.append(actions)
    return item
  }

  function confirmation(folder) {
    const box = element('div', 'admin-source-confirm')
    box.setAttribute('role', 'group')
    box.setAttribute('aria-label', 'Disconnect ' + folderTitle(folder))
    const books = folder.bookCount ? plural(folder.bookCount, 'book') + ' from this folder will be hidden from the catalog.' : 'Nothing from this folder is in the catalog yet.'
    const confirm = button('Disconnect', 'btn-ghost admin-source-danger', folder.key + ':confirm', () => mutate(
      () => call(base() + '/' + encodeURIComponent(folder.key) + '/remove', 'POST', { revision: view.revision }, session.signal),
      'Disconnected ' + folderTitle(folder) + '. Files and reading history were kept.',
      () => (add.hidden ? $('#admin-library-back') : add).focus(),
    ))
    const keep = button('Keep folder', 'btn-ghost', folder.key + ':keep', () => {
      confirming = null
      restore = folder.key + ':remove'
      renderFolders()
    })
    confirm.disabled = keep.disabled = locked()
    box.onkeydown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      keep.click()
    }
    const actions = element('div', 'dialog-actions')
    actions.append(confirm, keep)
    box.append(element('p', '', books + ' Files on disk and reading history are kept.'), actions)
    return box
  }

  function renderScan() {
    const scan = view.scan
    const scanning = running()
    meter.hidden = !scanning
    issues.replaceChildren()
    scanNote.textContent = ''
    if (!scan) {
      scanStatus.textContent = view.folders.length ? 'No connected folders are approved for scanning.' : ''
      return
    }
    const when = !scanning && scan.finishedAt && new Date(scan.finishedAt)
    const parts = [scanLabels[scan.state] ?? 'Scan status unknown']
    if (when && Number.isFinite(when.getTime())) parts.push(timeFormat.format(when))
    if (scan.state !== 'idle') {
      if (scanning && Number.isFinite(scan.visited)) parts.push(plural(scan.visited, 'file') + ' checked')
      if (scan.excludedFolders) parts.push(plural(scan.excludedFolders, 'folder') + ' excluded')
      parts.push(scan.added + ' added', scan.matched + ' matched', scan.missing + ' missing', plural(scan.errors, 'error'))
    }
    scanStatus.textContent = parts.join(' · ')
    scanNote.textContent = [
      scan.message,
      scan.watchUnavailable && 'Watching is limited on this server. Scan again after adding files.',
    ].filter(Boolean).join(' ')
    const found = scan.issues ?? []
    issues.append(...found.slice(0, 5).map(({ name, reason }) => element('li', '', name + ' · ' + reason)))
    if (found.length > 5) issues.append(element('li', '', 'and ' + (found.length - 5) + ' more'))
  }

  function setBlocked(target, value) {
    target.setAttribute('aria-disabled', String(value))
  }

  function updateControls() {
    if (!view) return
    const scanning = running()
    scanButton.hidden = !view.scan
    scanButton.textContent = scanning ? 'Scanning…' : 'Scan now'
    setBlocked(scanButton, locked())
    noRoots.hidden = view.roots.length > 0
    add.hidden = !view.roots.length || !picker.hidden
    root.disabled = watch.disabled = pending
    picker.inert = pending
    setBlocked(connect, locked() || !place?.canConnect || place.loading)
    updateChangeControls()
  }

  function resetChanges() {
    changes.fetching?.abort()
    changes = idleChanges()
    changesList.replaceChildren()
    changesList.setAttribute('aria-busy', 'false')
    changesStatus.textContent = ''
    changesRefresh.hidden = changesPager.hidden = true
    updateChangeControls()
  }

  function syncChanges() {
    if (!changesReady()) {
      changesBox.hidden = true
      if (changes.scan !== null) {
        resetChanges()
        changesBox.open = false
      }
      return
    }
    const count = view.scan.pendingChanges
    changesSummary.textContent = 'Changed editions (' + (count ? count + ' to review' : 'none to review') + ')'
    changesBox.hidden = false
    const key = view.scan.finishedAt ?? 'completed'
    if (changes.scan === key) return
    resetChanges()
    changes.scan = key
    if (changesBox.open) loadChanges(0)
  }

  function updateChangeControls() {
    const busy = locked() || changes.posting
    changesTabs.forEach((tab, index) => {
      tab.setAttribute('aria-pressed', String(changes.reviewed === (index === 1)))
      setBlocked(tab, changes.posting)
    })
    setBlocked(changesPrev, busy || !!changes.fetching || changes.page === 0)
    setBlocked(changesNext, busy || !!changes.fetching || !changes.more)
    for (const action of changesList.querySelectorAll('button')) setBlocked(action, busy || changes.stale || !!changes.fetching)
  }

  async function loadChanges(page, focus, message = '') {
    changes.fetching?.abort()
    const state = changes
    const fetching = state.fetching = new AbortController()
    const signal = AbortSignal.any([session.signal, fetching.signal])
    changesList.setAttribute('aria-busy', 'true')
    changesStatus.textContent = message || 'Loading…'
    changesRefresh.hidden = true
    updateChangeControls()
    try {
      const query = new URLSearchParams({ reviewed: String(state.reviewed), page: String(page) })
      const result = await call(base() + '/changes?' + query, 'GET', undefined, signal)
      if (signal.aborted) return
      view.scan.pendingChanges = result.pendingChanges
      syncChanges()
      if (!result.items.length && page > 0) return loadChanges(0, focus, message)
      Object.assign(state, { page: result.page, more: result.more, items: result.items, fetching: null, stale: false })
      changesStatus.textContent = message || (result.items.length ? '' : state.reviewed ? 'No reviewed changes yet.' : 'Nothing left to review.')
      renderChangeRows(focus)
    } catch (error) {
      if (signal.aborted) return
      state.fetching = null
      changesList.replaceChildren()
      changesPager.hidden = true
      state.items = null
      changesStatus.textContent = [message, 'Could not load changed editions.', error.message].filter(Boolean).join(' ')
      changesRefresh.textContent = 'Try again'
      changesRefresh.hidden = false
    }
    changesList.setAttribute('aria-busy', 'false')
    updateChangeControls()
  }

  function renderChangeRows(focus) {
    changesList.replaceChildren(...changes.items.map(changeRow))
    changesPage.textContent = 'Page ' + (changes.page + 1)
    changesPager.hidden = changes.page === 0 && !changes.more
    if (focus === undefined) return
    const actions = changesList.querySelectorAll('button')
    const target = actions[Math.min(focus, actions.length - 1)] ?? changesTabs[Number(changes.reviewed)]
    target.focus()
  }

  function changeRow(row, index) {
    const item = element('li', 'admin-change')
    const location = element('p', 'admin-change-location')
    const folder = view.folders.find(entry => entry.key === row.folderKey)
    const prefix = folder && [folder.name, folder.path].filter(Boolean).join(' / ')
    location.textContent = [prefix, row.location].filter(Boolean).join(' / ')
    const editions = element('dl', 'admin-change-editions')
    editions.append(edition('Earlier edition', row.previous), edition('Current edition in catalog', row.current))
    const title = row.current.title || row.previous.title || row.location
    const action = button(row.reviewed ? 'Restore for review' : 'Mark reviewed', 'btn-ghost', '', () => {
      if (!blocked(action)) review(row, index)
    })
    action.setAttribute('aria-label', (row.reviewed ? 'Restore for review: ' : 'Mark reviewed: ') + title)
    item.append(location, editions, folder?.available ? action : element('p', 'admin-sources-hint', 'Folder unavailable. Check the mount and scan again.'))
    return item
  }

  function edition(label, book) {
    const group = element('div')
    const details = element('dd')
    details.append(element('strong', '', book.title || 'Untitled'))
    if (book.authors?.length) details.append(element('span', '', book.authors.join(', ')))
    const facts = [
      book.format?.toUpperCase(),
      Number.isFinite(book.bytes) && fileSize(book.bytes),
      book.tracks > 1 && plural(book.tracks, 'track'),
      'ID ' + book.id,
    ].filter(Boolean)
    if (facts.length) details.append(element('small', '', facts.join(' · ')))
    group.append(element('dt', '', label), details)
    return group
  }

  async function review(row, index) {
    if (locked() || changes.posting || changes.stale) return
    const state = changes
    const current = session
    state.posting = true
    changesStatus.textContent = 'Saving…'
    updateChangeControls()
    try {
      const result = await call(base() + '/changes', 'POST', {
        previousId: row.previous.id, currentId: row.current.id, revision: row.revision, reviewed: !row.reviewed,
      }, current.signal)
      if (current.signal.aborted || state !== changes) return
      state.posting = false
      if (Number.isInteger(result.pendingChanges) && changesReady()) {
        view.scan.pendingChanges = result.pendingChanges
        syncChanges()
      }
      const name = row.current.title || row.location
      await loadChanges(state.page, index, row.reviewed ? 'Returned “' + name + '” to review.' : 'Marked “' + name + '” reviewed.')
    } catch (error) {
      if (current.signal.aborted || state !== changes) return
      state.posting = false
      if (error.status === 409) {
        state.stale = true
        changesStatus.textContent = error.message || 'Refresh the folder list to continue.'
        changesRefresh.textContent = 'Refresh folders'
        changesRefresh.hidden = false
        changesRefresh.focus()
      } else {
        changesStatus.textContent = error.message
      }
      updateChangeControls()
    }
  }

  changesBox.ontoggle = () => {
    if (!changesBox.open) {
      if (!changes.fetching) return
      changes.fetching.abort()
      changes.fetching = changes.items = null
      changesList.replaceChildren()
      changesList.setAttribute('aria-busy', 'false')
      changesStatus.textContent = ''
      changesPager.hidden = true
      updateChangeControls()
    } else if (changesReady() && !changes.posting) {
      loadChanges(changes.page)
    }
  }
  changesTabs.forEach((tab, index) => {
    tab.onclick = () => {
      const reviewed = index === 1
      if (blocked(tab) || changes.reviewed === reviewed) return
      Object.assign(changes, { reviewed, page: 0, more: false, items: null, stale: false })
      changesList.replaceChildren()
      changesPager.hidden = true
      loadChanges(0)
    }
  })
  changesPrev.onclick = () => blocked(changesPrev) || loadChanges(changes.page - 1)
  changesNext.onclick = () => blocked(changesNext) || loadChanges(changes.page + 1)
  changesRefresh.onclick = async () => {
    const state = changes
    const current = session
    if (state.stale) {
      changesStatus.textContent = 'Refreshing folders…'
      changesRefresh.hidden = true
      await load(current)
      if (current.signal.aborted) return
    }
    if (state === changes && changesReady() && changesBox.open) loadChanges(state.page, 0)
    else if (!changesBox.hidden) changesSummary.focus()
  }

  async function mutate(operation, message, done) {
    if (locked()) return
    const current = session
    pending = true
    status.textContent = 'Saving…'
    renderFolders()
    updateControls()
    try {
      const next = await operation()
      if (current.signal.aborted) return
      pending = false
      confirming = null
      render(next)
      status.textContent = message
      refreshFolders()
      done?.()
    } catch (error) {
      if (current.signal.aborted) return
      pending = false
      rendered = ''
      if (error.status === 409) {
        confirming = null
        status.textContent = error.message
        render(view)
        await load(current)
        if (!current.signal.aborted && !picker.hidden) {
          if (view.roots.length) openPicker()
          else closePicker()
        }
        return
      }
      status.textContent = error.message
      render(view)
    }
  }

  scanButton.onclick = async () => {
    if (blocked(scanButton)) return
    const current = session
    pending = true
    status.textContent = 'Starting scan…'
    renderFolders()
    updateControls()
    try {
      await call('/enve/libraries/' + library.id + '/scan', 'POST', {}, current.signal)
      if (current.signal.aborted) return
      status.textContent = ''
    } catch (error) {
      if (current.signal.aborted) return
      status.textContent = error.status === 409 ? '' : error.message
    }
    pending = false
    render(view)
    awaitingScan = true
    load(current)
  }

  function openPicker() {
    picker.hidden = false
    root.replaceChildren(...view.roots.map(({ id, name }) => new Option(name, id)))
    rootField.hidden = view.roots.length < 2
    const known = place && view.roots.some(({ id }) => id === place.root)
    root.value = known ? place.root : view.roots[0].id
    updateControls()
    browse(root.value, known ? place.path : '', null, true)
  }

  function closePicker(focus = true) {
    browsing?.abort()
    browsing = null
    picker.hidden = true
    entries.replaceChildren()
    if (place) place.loading = false
    if (view) updateControls()
    if (focus && !add.hidden) add.focus()
  }

  async function browse(rootId, path, after, focus = picker.contains(document.activeElement)) {
    browsing?.abort()
    const current = browsing = new AbortController()
    const signal = AbortSignal.any([session.signal, current.signal])
    if (!after) place = { root: rootId, path, items: [], next: null, canConnect: false, reason: '' }
    place.loading = true
    renderPlace()
    try {
      const query = new URLSearchParams({ root: rootId, path })
      if (after) query.set('after', after)
      const page = await call(base() + '/browse?' + query, 'GET', undefined, signal)
      if (signal.aborted) return
      const start = place.items.length
      place = { ...place, items: [...place.items, ...page.items], next: page.next, canConnect: page.canConnect, reason: page.reason, loading: false }
      renderPlace()
      if (after) entries.children[start]?.querySelector('button')?.focus()
      else if (focus) crumbs.querySelector('[aria-current]')?.focus()
    } catch (error) {
      if (signal.aborted) return
      place = { ...place, loading: false, canConnect: false, reason: error.message }
      renderPlace()
    }
  }

  function renderPlace() {
    const rootName = view.roots.find(({ id }) => id === place.root)?.name ?? ''
    const parts = place.path ? place.path.split('/') : []
    const names = [rootName, ...parts]
    place.label = names.at(-1)
    crumbs.replaceChildren(...names.map((label, index) => {
      const item = element('li')
      if (index === names.length - 1) {
        const current = element('span', '', label)
        current.setAttribute('aria-current', 'location')
        current.tabIndex = -1
        item.append(current)
      } else {
        item.append(button(label, 'btn-ghost', 'crumb', () => browse(place.root, parts.slice(0, index).join('/'))))
      }
      return item
    }))
    up.disabled = !parts.length
    const rows = place.items.map((entry) => {
      const item = element('li')
      item.append(button(entry.name, 'btn-ghost admin-source-entry', 'entry', () => browse(place.root, entry.path)))
      return item
    })
    if (!rows.length && !place.loading) rows.push(element('li', 'admin-source-empty', 'No folders inside.'))
    entries.replaceChildren(...rows)
    entries.setAttribute('aria-busy', String(place.loading))
    more.hidden = !place.next
    more.disabled = place.loading
    reason.textContent = place.loading ? 'Loading…' : place.canConnect ? '' : place.reason
    connect.textContent = 'Connect “' + place.label + '”'
    updateControls()
  }

  add.onclick = openPicker
  $('#admin-sources-cancel').onclick = () => closePicker()
  root.onchange = () => browse(root.value, '')
  up.onclick = () => browse(place.root, place.path.split('/').slice(0, -1).join('/'))
  more.onclick = () => place.next && browse(place.root, place.path, place.next)
  connect.onclick = () => {
    if (blocked(connect) || picker.hidden) return
    const { root: rootId, path, label } = place
    mutate(
      () => call(base(), 'POST', { revision: view.revision, root: rootId, path, watch: watch.checked }, session.signal),
      'Connected “' + label + '”.',
      () => closePicker(),
    )
  }

  return { show, clear }
}
