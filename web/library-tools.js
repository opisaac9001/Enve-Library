import { ratingKeys, ratingFields, ratingText } from './provider-ratings.js'
import { koboPairing } from './kobo-pairing.js'
import { koboDelivery } from './kobo-delivery.js'
import { bookdropReview } from './bookdrop-review.js'
import { metadataPluginSearch } from './metadata-plugin-search.js'
import { creditRoles, creditInputs, creditLookup } from './comic-credits.js'

export function libraryTools({ $, apiJson, jsonBody, mutate, state, loadDetail }) {
  const bookdrop = $('#bookdrop')
  const bookdropTarget = $('#bookdrop-target')
  const bookdropFiles = $('#bookdrop-files')
  const bookdropStatus = $('#bookdrop-status')
  const bookdropImport = $('#bookdrop-import')
  const bookdropSelect = $('#bookdrop-select-page')
  const review = bookdropReview({ apiJson, jsonBody, state })
  const tasks = $('#library-tasks')
  const taskStatuses = {
    ACCEPTED: 'Queued', IN_PROGRESS: 'Running', COMPLETED: 'Completed',
    FAILED: 'Failed', INTERRUPTED: 'Interrupted', CANCELLED: 'Cancelled',
  }
  const taskRunning = (row) => row.last?.status === 'ACCEPTED' || row.last?.status === 'IN_PROGRESS'
  const taskEntries = new Map()
  let taskRequest = 0
  let taskTimer = 0
  let taskFailures = 0
  let bookdropRequest = 0
  let bookdropPage = 0

  const taskActive = (request, user) => request === taskRequest && tasks.open && state.user === user
  const timeFormat = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
  const localTime = (value) => {
    const date = new Date(value)
    return value && Number.isFinite(date.getTime()) ? timeFormat.format(date) : ''
  }

  tasks.addEventListener('close', () => {
    taskRequest++
    clearTimeout(taskTimer)
  })

  $('#library-tasks-open').onclick = async () => {
    const request = ++taskRequest
    const user = state.user
    const list = $('#library-task-rows')
    const status = $('#library-tasks-status')
    clearTimeout(taskTimer)
    taskEntries.clear()
    taskFailures = 0
    list.replaceChildren()
    status.textContent = 'Loading scans…'
    $('#drawer').close()
    tasks.showModal()
    try {
      const rows = await apiJson('/enve/tasks')
      if (!taskActive(request, user)) return
      status.textContent = rows.length ? '' : 'No scheduled scans are available.'
      list.append(...rows.map((row) => taskForm(row, request, user)))
      pollTasks(request, user)
    } catch {
      if (taskActive(request, user)) status.textContent = 'Could not load scheduled scans.'
    }
  }

  function pollTasks(request, user) {
    clearTimeout(taskTimer)
    if (![...taskEntries.values()].some((entry) => entry.waiting || taskRunning(entry.row))) return
    const delay = taskFailures ? Math.min(30000, 2000 * 2 ** taskFailures) : document.hidden ? 10000 : 3000
    taskTimer = setTimeout(async () => {
      const status = $('#library-tasks-status')
      try {
        const rows = await apiJson('/enve/tasks')
        if (!taskActive(request, user)) return
        if (taskFailures) status.textContent = ''
        taskFailures = 0
        for (const row of rows) taskEntries.get(row.id)?.refresh(row)
      } catch {
        if (!taskActive(request, user)) return
        if (++taskFailures === 1) status.textContent = 'Could not refresh scan status. Retrying…'
      }
      pollTasks(request, user)
    }, delay)
  }

  function taskForm(row, request, user) {
    const form = $('#tpl-library-task').content.firstElementChild.cloneNode(true)
    $('h3', form).textContent = row.name
    const cron = $('.task-cron', form)
    const enabled = $('.task-enabled', form)
    const status = $('.task-status', form)
    const last = $('.task-last', form)
    const next = $('.task-next', form)
    const run = $('.task-run', form)
    cron.value = row.cronExpression
    enabled.checked = row.enabled
    $('.task-zone', form).textContent = row.timezone ? `Schedule (${row.timezone})` : 'Schedule in server time'
    const entry = { row, waiting: null, starting: false, refresh }
    taskEntries.set(row.id, entry)
    const path = '/enve/tasks/' + encodeURIComponent(row.id)

    function showRun() {
      const { last: latest, nextRun } = entry.row
      const updated = localTime(latest?.updatedAt)
      last.textContent = latest && updated ? `${taskStatuses[latest.status] ?? 'Updated'} · ${updated}` : 'No recent run.'
      next.textContent = localTime(nextRun) && entry.row.enabled ? 'Next run · ' + localTime(nextRun) : ''
      next.hidden = !next.textContent
      const busy = entry.starting || Boolean(entry.waiting) || taskRunning(entry.row)
      run.setAttribute('aria-disabled', String(busy))
      run.textContent = entry.starting ? 'Starting…' : busy ? 'Scanning…' : 'Scan now'
    }

    function settle(text) {
      entry.waiting = null
      status.textContent = text
    }

    function refresh(updated) {
      entry.row = updated
      const waiting = entry.waiting
      if (waiting && taskRunning(updated)) {
        waiting.seen = true
        if (status.textContent !== 'Scan running…') status.textContent = 'Scan running…'
      } else if (waiting && (waiting.seen || (updated.last && updated.last.updatedAt !== waiting.since))) {
        settle(`Scan ${(taskStatuses[updated.last?.status] ?? 'finished').toLowerCase()}.`)
      } else if (waiting && Date.now() > waiting.until) {
        settle('Scan requested. Its result appears here once the server records it.')
      }
      showRun()
    }

    form.onsubmit = async (event) => {
      event.preventDefault()
      const button = $('button[type="submit"]', form)
      button.disabled = cron.disabled = enabled.disabled = true
      try {
        const result = await apiJson(path, {
          method: 'PATCH', ...jsonBody({ cronExpression: cron.value, enabled: enabled.checked }),
        })
        if (!taskActive(request, user)) return
        cron.value = result.cronExpression
        enabled.checked = result.enabled
        entry.row = { ...entry.row, ...result }
        showRun()
        status.textContent = 'Schedule saved.'
      } catch {
        if (taskActive(request, user)) status.textContent = 'Could not save the schedule. Check the six fields and try again.'
      } finally {
        button.disabled = cron.disabled = enabled.disabled = false
      }
    }
    run.onclick = async () => {
      if (run.getAttribute('aria-disabled') === 'true') return
      entry.starting = true
      showRun()
      try {
        const result = await apiJson(path, { method: 'POST', ...jsonBody({}) })
        if (!taskActive(request, user)) return
        if (result.status === 'FAILED' || result.status === 'CANCELLED') {
          status.textContent = 'The scan did not start.'
        } else {
          entry.waiting = { since: entry.row.last?.updatedAt, until: Date.now() + 120000, seen: false }
          status.textContent = 'Scan started. Status updates here.'
        }
      } catch {
        if (taskActive(request, user)) status.textContent = 'Could not start the scan.'
      } finally {
        entry.starting = false
        if (taskActive(request, user)) {
          showRun()
          pollTasks(request, user)
        }
      }
    }
    showRun()
    return form
  }

  const bookdropRescan = $('#bookdrop-rescan')
  const bookdropChanged = $('#bookdrop-changed')
  const bookdropRetry = $('#bookdrop-retry')
  let bookdropSession = 0
  let bookdropTimer = 0
  let bookdropFailures = 0
  let bookdropIds = ''
  let bookdropScan = null
  let scanRequested = null
  let pageConfirm = 0
  let switchConfirm = ''
  let bookdropInbox = null

  const bookdropActive = (session, user) => session === bookdropSession && state.user === user && bookdrop.open
  const checkedIds = () => new Set([...bookdropFiles.querySelectorAll(':checked')].map((input) => Number(input.value)))
  const inboxOf = (data) => Number.isInteger(data.inboxLibraryId) ? data.inboxLibraryId : null
  const targetLibrary = (value = bookdropTarget.value) => Number(value.split('/')[0])
  const inboxOption = () => [...bookdropTarget.options].find((option) => targetLibrary(option.value) === bookdropInbox)
  const bookdropQuery = () => '/enve/bookdrop?page=' + bookdropPage + (bookdropInbox === null ? '' : '&libraryId=' + bookdropInbox)
  const baseName = (name) => String(name ?? '').split(/[\\/]/).filter(Boolean).pop() ?? ''
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`

  function showIssues(details, issues, label) {
    const shown = (issues ?? []).slice(0, 50)
    details.hidden = !shown.length
    if (!shown.length) return
    $('summary', details).textContent = label(issues.length)
    const items = shown.map(({ name, reason }) => {
      const item = document.createElement('li')
      item.textContent = [baseName(name) || 'Unnamed file', reason].filter(Boolean).join(' · ')
      return item
    })
    if (issues.length > shown.length) {
      const more = document.createElement('li')
      more.textContent = `${issues.length - shown.length} more not shown`
      items.push(more)
    }
    $('ul', details).replaceChildren(...items)
  }

  function updateBookdropAction() {
    const boxes = [...bookdropFiles.querySelectorAll('input')]
    const selected = boxes.filter(box => box.checked).length
    const ready = Boolean(bookdropTarget.value) && !(state.user?.standalone && bookdropScan?.state !== 'completed')
      && !(bookdropInbox !== null && targetLibrary() !== bookdropInbox)
    $('#bookdrop-select-row').hidden = boxes.length === 0
    bookdropSelect.checked = boxes.length > 0 && selected === boxes.length
    bookdropSelect.indeterminate = selected > 0 && selected < boxes.length
    bookdropImport.disabled = !ready || !selected
    bookdropImport.textContent = selected ? `Review ${selected} selected` : 'Review selected'
    for (const button of bookdropFiles.querySelectorAll('.bd-combine-action')) button.disabled = !ready || selected > 0
    for (const note of bookdropFiles.querySelectorAll('.bd-combine-blocked')) note.hidden = !selected
  }

  function syncRescan(pending = false) {
    const running = bookdropScan?.state === 'running'
    const busy = pending || running || Boolean(scanRequested)
    bookdropRescan.setAttribute('aria-disabled', String(busy || (state.user?.standalone && !bookdropTarget.value)))
    bookdropRescan.textContent = pending ? 'Requesting…' : busy ? 'Scanning…' : 'Rescan folder'
  }

  function renderBookdropScan(data, session, user) {
    const scan = data.scan
    const total = $('#bookdrop-total')
    total.hidden = !Number.isFinite(data.total)
    const inboxName = data.libraries.find((library) => library.id === inboxOf(data))?.name
    const noun = data.rows.some((file) => Number.isInteger(file.trackCount)) ? 'item' : 'file'
    total.textContent = total.hidden ? '' : `${plural(data.total, noun)} waiting ${inboxName ? 'in ' + inboxName : 'to import'}`
    $('#bookdrop-scan').hidden = !scan
    if (!scan) return syncRescan()
    const running = scan.state === 'running'
    if (scanRequested && (running || scan.finishedAt !== scanRequested.finishedAt || ++scanRequested.polls > 5)) scanRequested = null
    const finished = localTime(scan.finishedAt)
    const title = running ? 'Scanning the drop folder…'
      : scanRequested ? 'Scan requested…'
        : scan.state === 'completed' ? 'Last scan finished' + (finished ? ' ' + finished : '')
          : scan.state === 'failed' ? 'Last scan failed' + (finished ? ' ' + finished : '')
            : 'The drop folder has not been scanned yet.'
    const heading = $('#bookdrop-scan-state')
    if (heading.textContent !== title) heading.textContent = title
    $('#bookdrop-scan').classList.toggle('is-failed', scan.state === 'failed')
    $('#bookdrop-scan-counts').textContent = scan.state === 'idle' ? ''
      : [`${scan.visited ?? 0} checked`, `${scan.skipped ?? 0} skipped`,
        ...(scan.excludedFolders ? [plural(scan.excludedFolders, 'folder') + ' excluded'] : []), plural(scan.errors ?? 0, 'error')].join(' · ')
    const message = $('#bookdrop-scan-message')
    message.textContent = scan.message ?? ''
    message.hidden = !message.textContent
    showIssues($('#bookdrop-scan-issues'), scan.issues, (n) => scan.errors > n ? 'First ' + n + ' errors' : plural(n, 'file') + ' could not be read')
    bookdropScan = scan
    updateBookdropAction()
    syncRescan()
    clearTimeout(bookdropTimer)
    if (running || scanRequested) bookdropTimer = setTimeout(() => pollBookdrop(session, user), document.hidden ? 10000 : 2000)
  }

  function renderBookdropQueue(data, keep) {
    const existingTarget = bookdropTarget.value
    const scoped = bookdropInbox !== null
    $('label[for="bookdrop-target"]').textContent = scoped ? 'Library inbox' : 'Library folder'
    bookdropTarget.replaceChildren(...data.libraries.flatMap((library) =>
      library.paths.map((path) => new Option(
        scoped && library.paths.length === 1 ? library.name : library.name + ' · ' + path.label,
        library.id + '/' + path.id,
      )),
    ))
    const kept = [...bookdropTarget.options].some((option) => option.value === existingTarget)
    if (scoped) bookdropTarget.value = inboxOption()?.value ?? ''
    else if (kept) bookdropTarget.value = existingTarget
    const combined = new Set()
    bookdropFiles.replaceChildren(...data.rows.flatMap((file) => {
      const row = fileRow(file, keep)
      const group = file.audioGroup
      if (!group || combined.has(group.id)) return [row]
      combined.add(group.id)
      return [combineRow(file.id, group), row]
    }))
    bookdropIds = data.rows.map((file) => file.id).join()
    bookdropChanged.hidden = true
    $('#bookdrop-pages').hidden = bookdropPage === 0 && !data.more
    $('#bookdrop-previous').disabled = bookdropPage === 0
    $('#bookdrop-next').disabled = !data.more
    updateBookdropAction()
  }

  function combineRow(fileId, group) {
    const row = document.createElement('div')
    const text = document.createElement('div')
    const name = document.createElement('span')
    const meta = document.createElement('span')
    const blocked = document.createElement('span')
    const button = document.createElement('button')
    row.className = 'bd-combine'
    text.className = 'bd-group'
    text.id = 'bookdrop-combine-' + fileId
    name.className = 'bd-combine-name'
    name.textContent = baseName(group.name) || 'Unnamed folder'
    meta.className = 'bd-group-meta'
    meta.textContent = `Folder · ${plural(group.count, 'recording')} · Choose individual files or combine the folder`
    blocked.className = 'bd-group-meta bd-combine-blocked'
    blocked.id = text.id + '-blocked'
    blocked.textContent = 'Clear the selection to review this folder as one audiobook.'
    blocked.hidden = true
    text.append(name, meta, blocked)
    button.type = 'button'
    button.className = 'btn btn-ghost btn-small bd-combine-action'
    button.textContent = 'Review as one audiobook'
    button.disabled = true
    button.setAttribute('aria-describedby', text.id)
    button.onclick = () => {
      if (button.disabled) return
      const [libraryId, pathId] = bookdropTarget.value.split('/').map(Number)
      if (!libraryId || !pathId) return
      openReview({ libraryId, pathId, page: bookdropPage, fileIds: [fileId], groupId: group.id }, 'audiobook')
    }
    row.append(text, button)
    return row
  }

  function fileRow(file, keep) {
    const row = document.createElement('p')
    const label = document.createElement('label')
    const select = document.createElement('input')
    select.type = 'checkbox'
    select.value = file.id
    select.checked = keep.has(file.id)
    select.onchange = () => { pageConfirm = 0; switchConfirm = ''; updateBookdropAction() }
    const name = baseName(file.fileName)
    const stem = name.replace(/\.[^.]+$/, '')
    if (Number.isInteger(file.trackCount)) {
      const text = document.createElement('span')
      const meta = document.createElement('span')
      text.className = 'bd-group'
      meta.className = 'bd-group-meta'
      meta.textContent = `Audiobook · ${plural(file.trackCount, 'track')}`
      text.append(file.title && file.title !== stem ? `${file.title} · ${stem}` : stem, meta)
      label.append(select, text)
      row.append(label)
      return row
    }
    const showTitle = file.title && stem !== file.title && !stem.endsWith(' - ' + file.title)
    label.append(select, ' ' + name + (showTitle ? ' · ' + file.title : ''))
    row.append(label)
    return row
  }

  async function loadBookdrop(message = '', keep = new Set()) {
    const session = bookdropSession
    const user = state.user
    const id = ++bookdropRequest
    const inbox = bookdropInbox
    clearTimeout(bookdropTimer)
    pageConfirm = 0
    switchConfirm = ''
    bookdropStatus.textContent = message
    bookdropRetry.hidden = true
    bookdropFiles.replaceChildren()
    bookdropChanged.hidden = true
    $('#bookdrop-previous').disabled = true
    $('#bookdrop-next').disabled = true
    updateBookdropAction()
    try {
      const data = await apiJson(bookdropQuery())
      if (!bookdropActive(session, user) || id !== bookdropRequest) return
      if (inbox !== null && inboxOf(data) !== inbox) return showInbox(inboxOf(data), 'That library inbox is no longer available.')
      bookdropInbox = inboxOf(data)
      if (!data.rows.length && bookdropPage > 0 && !data.more) {
        bookdropPage--
        return loadBookdrop(message, keep)
      }
      renderBookdropQueue(data, keep)
      const lost = [...keep].filter((fileId) => !data.rows.some((file) => file.id === fileId)).length
      if (lost) bookdropStatus.textContent = [message, `${plural(lost, 'selected item')} left this page or the queue.`].filter(Boolean).join(' ')
      else if (!data.rows.length && !message) bookdropStatus.textContent = 'No queued files on this page.'
      renderBookdropScan(data, session, user)
    } catch {
      if (!bookdropActive(session, user) || id !== bookdropRequest) return
      bookdropStatus.textContent = 'Could not load BookDrop.'
      bookdropRetry.hidden = false
    }
  }

  async function pollBookdrop(session, user) {
    const id = ++bookdropRequest
    const inbox = bookdropInbox
    let data
    try {
      data = await apiJson(bookdropQuery())
    } catch {
      if (!bookdropActive(session, user) || id !== bookdropRequest) return
      if (++bookdropFailures === 1) bookdropStatus.textContent = 'Could not refresh scan progress. Retrying…'
      bookdropTimer = setTimeout(() => pollBookdrop(session, user), Math.min(30000, 2000 * 2 ** bookdropFailures))
      return
    }
    if (!bookdropActive(session, user) || id !== bookdropRequest) return
    if (inboxOf(data) !== inbox) return loadBookdrop()
    if (bookdropFailures || data.rows.length && bookdropStatus.textContent === 'No queued files on this page.') bookdropStatus.textContent = ''
    bookdropFailures = 0
    if (data.rows.map((file) => file.id).join() !== bookdropIds) {
      if (!data.rows.length && bookdropPage > 0 && !data.more && !checkedIds().size) return loadBookdrop()
      if (checkedIds().size) bookdropChanged.hidden = false
      else renderBookdropQueue(data, new Set())
    }
    renderBookdropScan(data, session, user)
  }

  function changePage(step, button) {
    const selected = checkedIds().size
    if (selected && pageConfirm !== step) {
      pageConfirm = step
      bookdropStatus.textContent = `Changing pages clears ${plural(selected, 'selected item')}. Press ${button.textContent} again to continue.`
      return
    }
    bookdropPage += step
    loadBookdrop()
  }

  function showInbox(libraryId, message = '') {
    bookdropSession++
    bookdropInbox = libraryId
    bookdropPage = 0
    bookdropFailures = 0
    bookdropIds = ''
    bookdropScan = scanRequested = null
    $('#bookdrop-total').hidden = $('#bookdrop-scan').hidden = $('#bookdrop-result').hidden = true
    syncRescan()
    loadBookdrop(message)
  }

  $('#bookdrop-open').onclick = () => {
    $('#drawer').close()
    bookdropTarget.replaceChildren()
    $('#bookdrop-note').hidden = !state.user.standalone
    bookdrop.showModal()
    showInbox(null)
  }
  bookdropSelect.onchange = () => {
    for (const box of bookdropFiles.querySelectorAll('input')) box.checked = bookdropSelect.checked
    pageConfirm = 0
    switchConfirm = ''
    updateBookdropAction()
  }
  bookdrop.onclose = () => {
    bookdropSession++
    clearTimeout(bookdropTimer)
    review.close()
  }
  $('#bookdrop-close').onclick = () => bookdrop.close()
  $('#bookdrop-previous').onclick = ({ currentTarget }) => changePage(-1, currentTarget)
  $('#bookdrop-next').onclick = ({ currentTarget }) => changePage(1, currentTarget)
  bookdropRetry.onclick = () => loadBookdrop()
  $('#bookdrop-refresh').onclick = () => loadBookdrop('', checkedIds())
  bookdropTarget.onchange = () => {
    const value = bookdropTarget.value
    const libraryId = targetLibrary(value)
    if (bookdropInbox === null || libraryId === bookdropInbox) return updateBookdropAction()
    const selected = checkedIds().size
    if (selected && switchConfirm !== value) {
      const name = bookdropTarget.selectedOptions[0].text
      switchConfirm = value
      bookdropTarget.value = inboxOption()?.value ?? ''
      bookdropStatus.textContent = `Switching to ${name} clears ${plural(selected, 'selected item')}. Choose it again to continue.`
      return
    }
    showInbox(libraryId)
  }
  bookdropRescan.onclick = async () => {
    if (bookdropRescan.getAttribute('aria-disabled') === 'true') return
    const session = bookdropSession
    const user = state.user
    const inbox = bookdropInbox
    syncRescan(true)
    try {
      await mutate('/enve/bookdrop/rescan', 'POST', inbox === null ? {} : { libraryId: inbox })
      if (!bookdropActive(session, user) || inbox !== bookdropInbox) return
      if (user.standalone) {
        scanRequested = { finishedAt: bookdropScan?.finishedAt, polls: 0 }
        syncRescan()
        $('#bookdrop-scan-state').textContent = 'Scan requested…'
        clearTimeout(bookdropTimer)
        pollBookdrop(session, user)
      } else {
        syncRescan()
        await loadBookdrop('Scan requested. Reopen BookDrop to see newly discovered files.', checkedIds())
      }
    } catch {
      if (!bookdropActive(session, user) || inbox !== bookdropInbox) return
      syncRescan()
      bookdropStatus.textContent = 'Could not scan the BookDrop folder.'
    }
  }

  function showImportResult(result, noun) {
    const panel = $('#bookdrop-result')
    const failed = result.failed ?? 0
    const duplicates = result.duplicates ?? 0
    panel.hidden = false
    $('#bookdrop-result-summary').textContent = [
      `Imported ${plural(result.imported ?? 0, noun)}`,
      duplicates && `${duplicates} already in your library`,
      failed && `${failed} failed`,
    ].filter(Boolean).join(' · ') + '.'
    showIssues($('#bookdrop-result-issues'), result.issues, (n) => plural(n, noun) + ' not imported')
  }

  function openReview(request, noun) {
    const user = state.user
    const session = bookdropSession
    const inbox = bookdropInbox
    review.open(request, result => {
      if (!bookdropActive(session, user) || inbox !== bookdropInbox) return
      if (!result) return loadBookdrop('Queue refreshed. Select the current files to review.')
      showImportResult(result, noun)
      loadBookdrop()
    })
  }

  $('#bookdrop-form').onsubmit = (event) => {
    event.preventDefault()
    const [libraryId, pathId] = bookdropTarget.value.split('/').map(Number)
    const fileIds = [...checkedIds()]
    if (bookdropImport.disabled || !libraryId || !pathId || !fileIds.length) return
    openReview({ libraryId, pathId, fileIds, page: bookdropPage },
      bookdropFiles.querySelector('input:checked + .bd-group') ? 'item' : 'file')
  }

  const scan = $('#library-scan')
  const scanStatus = $('#scan-status')
  const scanChoices = $('#scan-choices')
  const scanRows = new Map()
  const scanStates = { idle: 'Not scanned yet', running: 'Scanning', completed: 'Completed', failed: 'Failed', interrupted: 'Interrupted' }
  let scanSession = 0
  let scanRequest = 0
  let scanTimer = 0
  let scanFailures = 0

  scan.addEventListener('close', () => {
    scanSession++
    clearTimeout(scanTimer)
  })

  const scanActive = (session, user) => session === scanSession && state.user === user && scan.open

  function scanTime(value) {
    const date = new Date(value)
    return value && Number.isFinite(date.getTime()) ? timeFormat.format(date) : ''
  }

  function scanSummary(row) {
    const when = row.state === 'running'
      ? scanTime(row.startedAt) && 'started ' + scanTime(row.startedAt)
      : scanTime(row.finishedAt) || scanTime(row.startedAt)
    return [scanStates[row.state] ?? 'Unknown', when].filter(Boolean).join(' · ')
  }

  function scanCounts(row) {
    const count = row.folders === 1 ? '1 folder' : row.folders + ' folders'
    const folders = row.watching ? count + (row.watchUnavailable ? ' · Watching limited' : ' · Watching for changes') : count
    if (row.state === 'idle') return folders
    return [folders, row.visited + ' visited', row.added + ' added', row.matched + ' matched', row.missing + ' missing',
      ...(row.excludedFolders ? [plural(row.excludedFolders, 'folder') + ' excluded'] : []),
      row.skipped + ' skipped', row.errors + (row.errors === 1 ? ' error' : ' errors')].join(' · ')
  }

  function scanEntry(row, session, user) {
    const existing = scanRows.get(row.libraryId)
    if (existing) return existing
    const element = document.createElement('div')
    const title = document.createElement('h3')
    const summary = document.createElement('p')
    const counts = document.createElement('p')
    const message = document.createElement('p')
    const issues = document.createElement('ul')
    issues.style.overflowWrap = 'anywhere'
    const actions = document.createElement('div')
    const button = document.createElement('button')
    element.className = 'library-task'
    summary.className = 'task-last'
    summary.setAttribute('role', 'status')
    summary.id = 'scan-summary-' + row.libraryId
    counts.className = 'pager-label'
    actions.className = 'dialog-actions'
    button.className = 'btn btn-ghost'
    button.type = 'button'
    button.setAttribute('aria-describedby', summary.id)
    actions.append(button)
    element.append(title, summary, counts, message, issues, actions)
    const entry = { element, title, summary, counts, message, issues, button, row, pending: false }
    button.onclick = () => startScan(entry, session, user)
    scanRows.set(row.libraryId, entry)
    return entry
  }

  function updateScanEntry(entry, row) {
    entry.row = row
    entry.title.textContent = row.name
    entry.summary.textContent = scanSummary(row)
    entry.counts.textContent = scanCounts(row)
    entry.message.textContent = row.message ?? ''
    entry.message.hidden = !row.message
    entry.issues.hidden = !row.issues?.length
    entry.issues.replaceChildren(...(row.issues ?? []).map(({ name, reason }) => {
      const item = document.createElement('li')
      item.textContent = name + ' · ' + reason
      return item
    }))
    const running = row.state === 'running'
    const busy = running || entry.pending
    entry.button.textContent = running ? 'Scanning…' : entry.pending ? 'Starting…' : row.state === 'idle' ? 'Scan now' : 'Scan again'
    // Keep keyboard focus on the button while a scan runs.
    entry.button.setAttribute('aria-disabled', String(busy))
    entry.button.style.opacity = busy ? '0.4' : ''
    entry.button.style.cursor = busy ? 'default' : ''
  }

  function renderScans(scans, session, user) {
    const ids = new Set(scans.map(row => row.libraryId))
    for (const [id, entry] of scanRows) if (!ids.has(id)) { entry.element.remove(); scanRows.delete(id) }
    scans.forEach((row, index) => {
      const entry = scanEntry(row, session, user)
      updateScanEntry(entry, row)
      if (scanChoices.children[index] !== entry.element) scanChoices.insertBefore(entry.element, scanChoices.children[index] ?? null)
    })
  }

  async function refreshScans(session, user) {
    clearTimeout(scanTimer)
    const request = ++scanRequest
    let delay = 0
    try {
      const { scans } = await apiJson('/enve/libraries/scans')
      if (!scanActive(session, user) || request !== scanRequest) return
      if (scanFailures || !scanRows.size) scanStatus.textContent = scans.length ? '' : 'No configured libraries are assigned to your account.'
      scanFailures = 0
      renderScans(scans, session, user)
      if (scans.some(row => row.state === 'running')) delay = document.hidden ? 10000 : 2000
      else if (scans.some(row => row.watching)) delay = document.hidden ? 30000 : 5000
    } catch {
      if (!scanActive(session, user) || request !== scanRequest) return
      scanFailures++
      if (!scanRows.size) scanStatus.textContent = 'Could not load library scans.'
      else {
        if (scanFailures === 1) scanStatus.textContent = 'Could not refresh scan progress. Retrying…'
        delay = Math.min(30000, 2000 * 2 ** scanFailures)
      }
    }
    if (delay) scanTimer = setTimeout(() => refreshScans(session, user), delay)
  }

  async function startScan(entry, session, user) {
    if (entry.pending || entry.row.state === 'running') return
    const { libraryId, name } = entry.row
    entry.pending = true
    updateScanEntry(entry, entry.row)
    try {
      const result = await (await mutate('/enve/libraries/' + libraryId + '/scan', 'POST', {})).json()
      if (!scanActive(session, user)) return
      entry.pending = false
      scanStatus.textContent = ''
      updateScanEntry(entry, { ...entry.row, ...result, libraryId })
    } catch {
      if (!scanActive(session, user)) return
      entry.pending = false
      updateScanEntry(entry, entry.row)
      scanStatus.textContent = 'Could not start the scan for ' + name + '.'
    }
    refreshScans(session, user)
  }

  $('#scan-open').onclick = async () => {
    const user = state.user
    $('#drawer').close()
    scanChoices.replaceChildren()
    scanStatus.textContent = ''
    scan.showModal()
    if (user.standalone) {
      const session = ++scanSession
      scanRows.clear()
      scanFailures = 0
      scanStatus.textContent = 'Loading scans…'
      return refreshScans(session, user)
    }
    try {
      const libraries = await apiJson('/libraries')
      if (state.user !== user || !scan.open) return
      scanChoices.replaceChildren(...libraries.map(({ id, name }) => {
        const button = document.createElement('button')
        button.className = 'btn btn-ghost'
        button.type = 'button'
        button.textContent = 'Scan ' + name
        button.onclick = async () => {
          button.disabled = true
          try {
            await mutate('/enve/libraries/' + id + '/scan', 'POST', {})
            if (state.user === user && scan.open) scanStatus.textContent = 'Scan started for ' + name + '.'
          } catch {
            if (state.user === user && scan.open) scanStatus.textContent = 'Could not start the scan.'
          } finally {
            button.disabled = false
          }
        }
        return button
      }))
    } catch {
      if (state.user === user && scan.open) scanStatus.textContent = 'Could not load your libraries.'
    }
  }

  const metadataEditor = $('#metadata-editor')
  const pluginSearch = metadataPluginSearch({ $, apiJson, jsonBody })
  const creditSection = $('#metadata-comic-credits')
  const configureCredits = creditLookup({ $, apiJson, editor: metadataEditor })
  $('#metadata-comic-roles').replaceChildren(...creditInputs())
  $('#metadata-close').onclick = () => metadataEditor.close()

  function openMetadataEditor(id, book) {
    const user = state.user
    const form = $('#metadata-form')
    const title = $('#metadata-title')
    const description = $('#metadata-description')
    const optional = { subtitle: 'subtitle', publisher: 'publisher', seriesName: 'series' }
    const numbers = { seriesNumber: book.seriesIndex, seriesTotal: book.seriesTotal }
    for (const [key, value] of Object.entries(numbers)) $('#metadata-' + key).value = value ?? ''
    const locks = book.metadataLocks
    const narration = Boolean(locks && Object.hasOwn(locks.fields, 'narrator')
      && (book.files?.some(f => f.kind === 'AUDIOBOOK') || book.narrators?.length))
    const narrators = $('#metadata-narrators')
    narrators.hidden = !narration
    narrators.labels[0].hidden = !narration
    narrators.value = ''
    const comic = book.files?.some(f => f.kind === 'CBX')
    const roles = Object.keys(creditRoles).filter(key => state.user.standalone && locks && Object.hasOwn(locks.fields, key))
    for (const key of Object.keys(creditRoles)) {
      const input = $('#metadata-' + key)
      input.hidden = input.labels[0].hidden = !roles.includes(key)
      input.value = ''
    }
    const readable = book.files?.some(file => ['CBX', 'EPUB', 'AUDIOBOOK'].includes(file.kind))
    configureCredits(id, locks, readable ? roles : [], comic)
    creditSection.querySelector('summary').textContent = comic ? 'Comic credits' : 'Contributor credits'
    creditSection.hidden = !roles.length
    creditSection.open = roles.some(key => book[key]?.length)
    const lists = {
      authors: (book.authors ?? []).map(({ name }) => name), tags: book.tags ?? [], genres: book.genres ?? [],
      ...(narration && { narrators: book.narrators ?? [] }),
      ...Object.fromEntries(roles.map(key => [key, book[key] ?? []])),
    }
    const error = $('#metadata-error')
    const protection = $('#metadata-protection')
    protection.hidden = !locks
    protection.open = false
    const removeRatings = $('#metadata-remove-ratings')
    const removable = ratingKeys.filter(key => book[key] && Object.hasOwn(locks?.fields ?? {}, key))
    removeRatings.hidden = !removable.length
    removeRatings.replaceChildren(...removable.map(key => {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.value = key
      label.append(input, ' Remove ' + ratingFields[key] + ' · ' + ratingText(key, book[key]))
      return label
    }))
    const labels = { ...creditRoles, ...ratingFields, narrator: 'Narrators', isbn10: 'ISBN-10', isbn13: 'ISBN-13', categories: 'Genres', seriesNumber: 'Volume number',
      seriesTotal: 'Books in series', openlibraryId: 'Open Library ID', applebooksId: 'Apple Books ID', googleId: 'Google Books ID',
      audibleId: 'Audible ASIN' }
    const checkboxes = $('#metadata-locks')
    const lockable = Object.entries(locks?.fields ?? {})
      .filter(([key]) => (key !== 'narrator' || narration) && (!Object.hasOwn(creditRoles, key) || roles.includes(key)))
    checkboxes.replaceChildren(...lockable.map(([key, locked]) => {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.value = key
      input.checked = locked
      const name = labels[key] ?? key.replace(/^[a-z]/, letter => letter.toUpperCase()).replace(/[A-Z]/g, ' $&').trim()
      label.append(input, ' ' + name)
      return label
    }))
    title.value = book.title
    description.value = book.description ?? ''
    for (const [key, input] of Object.entries(optional)) $('#metadata-' + input).value = book[key] ?? ''
    for (const [key, values] of Object.entries(lists)) $('#metadata-' + key).value = values.join('\n')
    error.textContent = ''
    metadataEditor.showModal()
    pluginSearch.configure(book, (fields) => {
      for (const [key, value] of Object.entries(fields)) {
        const target = $('#metadata-' + (optional[key] ?? key))
        if (target) target.value = Array.isArray(value) ? value.join('\n') : value
      }
    })
    form.onsubmit = async (event) => {
      event.preventDefault()
      const save = form.querySelector('button[type="submit"]')
      if (save.disabled) return
      const fields = {}
      if (title.value.trim() !== book.title) fields.title = title.value.trim()
      if (description.value.trim() !== (book.description ?? '').trim()) fields.description = description.value.trim() || null
      for (const [key, input] of Object.entries(optional)) {
        const value = $('#metadata-' + input).value.trim()
        if (value !== (book[key] ?? '').trim()) fields[key] = value || null
      }
      for (const [key, before] of Object.entries(numbers)) {
        const input = $('#metadata-' + key)
        const value = input.value === '' ? null : input.valueAsNumber
        if (value !== (before ?? null)) fields[key] = value
      }
      for (const [key, values] of Object.entries(lists)) {
        const updated = $('#metadata-' + key).value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
        if (updated.join('\n') !== values.join('\n')) fields[key] = updated
      }
      if (locks) {
        for (const input of removeRatings.querySelectorAll('input:checked')) fields[input.value] = null
        const changes = [...checkboxes.querySelectorAll('input')].filter(input => input.checked !== locks.fields[input.value])
        if (changes.length || Object.keys(fields).length) fields.locks = {
          revision: locks.revision, fields: Object.fromEntries(changes.map(input => [input.value, input.checked])),
        }
      }
      if (!Object.keys(fields).length) return metadataEditor.close()
      save.disabled = true
      try {
        await apiJson('/books/' + id + '/metadata', { method: 'PATCH', ...jsonBody(fields) })
        if (state.user !== user || !metadataEditor.open) return
        metadataEditor.close()
        if (state.detail.id === id) loadDetail(id)
      } catch (cause) {
        if (state.user === user && metadataEditor.open) error.textContent = cause.status === 409
          ? 'The book changed. Reopen its details before saving.' : 'Could not save the metadata.'
      } finally {
        save.disabled = false
      }
    }
  }

  const pairing = koboPairing({ $, apiJson, jsonBody, refresh: () => showFeedKeys(feedOpening) })
  const feedEditor = $('#opds-editor')
  const feedForm = $('#opds-form')
  const feedStatus = $('#opds-status')
  const deviceKind = $('#device-kind')
  const storeSection = $('#kobo-store')
  const storeStatus = $('#kobo-store-status')
  const storeRefresh = $('#kobo-store-refresh')
  let feedOpening = 0
  let keysRequest = 0
  let keysAbort = null
  let storePending = new Set()

  const devicePath = () => '/enve/' + deviceKind.value + '-keys'

  function resetKoboStore() {
    keysAbort?.abort()
    keysAbort = null
    storePending = new Set()
    storeSection.hidden = true
    storeStatus.textContent = ''
    storeRefresh.disabled = false
  }

  function storeSummary(key) {
    if (!key.storeSync) return { text: 'Off · Enve library only', tone: 'off' }
    const last = key.storeStatus
    if (!last) return { text: 'On · Waiting for this Kobo to sync', tone: 'waiting' }
    const at = Date.parse(last.at)
    const when = Number.isFinite(at) ? ' · ' + ago(at) : ''
    const items = last.count === 1 ? '1 item' : last.count + ' items'
    const messages = {
      paging: { text: 'Syncing Kobo Store · ' + items + ' so far', tone: 'waiting' },
      ok: { text: 'Store synced · ' + items, tone: 'ok' },
      unavailable: { text: 'Kobo Store unreachable · Enve books still synced', tone: 'failed' },
      stalled: { text: 'Store sync stopped after ' + items + ' · Sync the Kobo again', tone: 'failed' },
      'sign-in': { text: 'Sign in to Kobo on this e-reader, then sync', tone: 'failed' },
      invalid: { text: 'Kobo Store sent an unusable reply · Enve books still synced', tone: 'failed' },
    }
    const message = messages[last.result] ?? { text: 'Store status unknown', tone: 'failed' }
    return { text: message.text + when, tone: message.tone }
  }

  function koboStoreRow(key, path, opening, keyRow) {
    const wrapper = document.createElement('div')
    const option = document.createElement('label')
    const toggle = document.createElement('input')
    const text = document.createElement('span')
    const summary = document.createElement('p')
    const pending = storePending
    const { text: summaryText, tone } = storeSummary(key)
    wrapper.className = 'kobo-key'
    option.className = 'kobo-store-option'
    toggle.type = 'checkbox'
    toggle.checked = key.storeSync
    toggle.disabled = pending.has(key.id)
    toggle.setAttribute('aria-describedby', 'kobo-store-note')
    toggle.setAttribute('aria-label', 'Kobo Store purchases and Kobo Plus for ' + key.label)
    text.textContent = 'Kobo Store purchases & Kobo Plus'
    summary.className = 'kobo-store-summary ' + (pending.has(key.id) ? '' : tone)
    summary.textContent = pending.has(key.id) ? 'Saving…' : summaryText
    toggle.onchange = async () => {
      const enabled = toggle.checked
      const user = state.user
      pending.add(key.id)
      toggle.disabled = true
      summary.textContent = 'Saving…'
      summary.className = 'kobo-store-summary'
      storeStatus.textContent = ''
      let saved = false
      try {
        await mutate(path + '/' + key.id + '/store', 'PUT', { enabled })
        saved = true
      } catch {}
      pending.delete(key.id)
      if (opening !== feedOpening || state.user !== user) return
      const loaded = await showFeedKeys(opening)
      if (opening !== feedOpening || state.user !== user) return
      if (loaded === false && toggle.isConnected) {
        toggle.checked = saved ? enabled : !enabled
        toggle.disabled = false
        summary.textContent = saved ? 'Saved · Refresh status to check' : summaryText
        summary.className = 'kobo-store-summary ' + (saved ? '' : tone)
      }
      storeStatus.textContent = !saved ? `Could not change Kobo Store for ${key.label}. Try again.`
        : enabled ? `Kobo Store on for ${key.label}. It starts with the next sync.`
          : `Kobo Store off for ${key.label}. Enve library sync continues.`
    }
    option.append(toggle, text)
    wrapper.append(keyRow, option, summary)
    return wrapper
  }

  async function showFeedKeys(opening) {
    if (opening !== feedOpening || !feedEditor.open) return null
    const request = ++keysRequest
    const user = state.user
    const kind = deviceKind.value
    const path = devicePath()
    keysAbort?.abort()
    keysAbort = new AbortController()
    const current = () =>
      feedEditor.open && opening === feedOpening && request === keysRequest && state.user === user && deviceKind.value === kind
    let keys
    try {
      keys = await apiJson(path, { signal: keysAbort.signal })
    } catch {
      return current() ? false : null
    }
    if (!current()) return null
    const rows = keys.map((key) => {
      const row = document.createElement('p')
      const label = document.createElement('span')
      label.textContent = key.label + ' · expires ' + new Date(key.expires).toLocaleDateString()
      if (key.catalog) label.textContent += ' · catalog access'
      const revoke = document.createElement('button')
      revoke.className = 'btn btn-ghost btn-small'
      revoke.type = 'button'
      revoke.textContent = 'Revoke'
      revoke.onclick = async () => {
        revoke.disabled = true
        try {
          await mutate(path + '/' + key.id, 'DELETE')
          if (kind === 'kobo' && opening === feedOpening) pairing.clear(key.id)
          if (await showFeedKeys(opening) === false) feedStatus.textContent = 'Could not load feed keys.'
          if (opening === feedOpening && activityPanel.open) await loadKoboActivity()
          if (opening === feedOpening && deviceKind.value === 'kobo') await loadKoboReplacements()
        } catch {
          if (opening === feedOpening) feedStatus.textContent = 'Could not revoke this key.'
        } finally {
          revoke.disabled = false
        }
      }
      row.append(label, revoke)
      if (kind !== 'kobo') return row
      const lastSync = document.createElement('small')
      lastSync.textContent = key.lastSync ? 'Last sync ' + new Date(key.lastSync).toLocaleString() : 'No completed sync yet'
      label.append(lastSync)
      const renew = pairing.renewal(key, row, () =>
        feedEditor.open && opening === feedOpening && state.user === user && row.isConnected)
      const rename = document.createElement('button')
      rename.type = 'button'
      rename.className = 'btn btn-ghost btn-small'
      rename.textContent = 'Rename'
      rename.setAttribute('aria-label', 'Rename ' + key.label)
      rename.onclick = () => {
        const input = document.createElement('input')
        input.setAttribute('aria-label', 'New Kobo name')
        input.maxLength = 80
        input.value = key.label
        const save = document.createElement('button')
        save.type = 'button'
        save.className = 'btn btn-primary btn-small'
        save.textContent = 'Save name'
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.className = 'btn btn-ghost btn-small'
        cancel.textContent = 'Cancel'
        cancel.onclick = () => {
          row.replaceChildren(label, rename, renew.button, revoke)
          rename.focus()
        }
        save.onclick = async () => {
          if (!current() || !input.value.trim()) return
          input.disabled = save.disabled = cancel.disabled = true
          try {
            await mutate(path + '/' + key.id, 'PATCH', {
              label: input.value.trim(), previousLabel: key.label, created: key.created,
            })
            if (!current()) return
            feedStatus.textContent = 'Name saved. The sync address stays the same.'
            if (activityPanel.open) loadKoboActivity()
            loadKoboReplacements()
            if (await showFeedKeys(opening) === false) feedStatus.textContent = 'Name saved. Reopen to refresh.'
          } catch {
            if (!current()) return
            input.disabled = save.disabled = cancel.disabled = false
            feedStatus.textContent = 'Could not rename this reader. Refresh the list and try again.'
          }
        }
        input.oninput = () => { save.disabled = !input.value.trim() }
        input.onkeydown = (event) => {
          if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return
          event.preventDefault()
          if (event.key === 'Enter') save.click()
          else cancel.click()
        }
        row.replaceChildren(input, save, cancel)
        input.select()
      }
      row.insertBefore(rename, revoke)
      row.insertBefore(renew.button, revoke)
      const wrapper = koboStoreRow(key, path, opening, row)
      row.after(renew.form)
      return wrapper
    })
    if (kind === 'kobo') {
      const selected = activityDevice.value
      const options = keys.map(key => {
        const duplicate = keys.some(other => other.id !== key.id && other.label === key.label)
        return new Option(duplicate ? key.label + ' · #' + key.id : key.label, key.id)
      })
      activityDevice.replaceChildren(new Option('All Kobos', ''), ...options)
      if (keys.some(key => String(key.id) === selected)) activityDevice.value = selected
      else if (selected && activityPanel.open) loadKoboActivity()
    }
    $('#opds-keys').replaceChildren(...rows)
    storeSection.hidden = kind !== 'kobo' || !keys.length
    return true
  }

  storeRefresh.onclick = async () => {
    const opening = feedOpening
    storeRefresh.disabled = true
    storeStatus.textContent = 'Checking…'
    const loaded = await showFeedKeys(opening)
    if (opening !== feedOpening) return
    storeRefresh.disabled = false
    storeStatus.textContent = loaded === null ? '' : loaded ? 'Status updated.' : 'Could not refresh status.'
  }

  const shelfPanel = $('#kobo-shelves')
  const shelfForm = $('#kobo-shelves-form')
  const shelfStatus = $('#kobo-shelves-status')
  const shelfSave = $('#kobo-shelves-save')
  const shelfGroups = [
    { name: 'collections', fieldset: $('#kobo-shelves-collections'), empty: 'No collections yet.' },
    { name: 'smartScopes', fieldset: $('#kobo-shelves-smart'), empty: 'No smart shelves yet.' },
  ]
  let shelfRequest = 0
  let shelfRevision = null

  const shelvesCurrent = (request, user) =>
    request === shelfRequest && feedEditor.open && state.user === user && deviceKind.value === 'kobo'

  function setShelvesBusy(busy) {
    for (const { fieldset } of shelfGroups) fieldset.disabled = busy
    shelfSave.disabled = busy || shelfRevision === null
  }

  function updateShelfCount() {
    const count = shelfForm.querySelectorAll('input:checked').length
    $('#kobo-shelves-count').textContent = shelfRevision === null ? '' : '· ' + count + ' selected'
  }

  function clearKoboShelves() {
    shelfRevision = null
    for (const { fieldset } of shelfGroups) fieldset.replaceChildren($('legend', fieldset))
    shelfStatus.textContent = ''
    setShelvesBusy(false)
    updateShelfCount()
  }

  function resetKoboShelves() {
    shelfRequest++
    clearKoboShelves()
    shelfPanel.open = false
    shelfPanel.hidden = true
  }

  function showKoboShelves(data) {
    shelfRevision = data.revision
    for (const { name, fieldset, empty } of shelfGroups) {
      const rows = data[name].map((shelf) => {
        const label = document.createElement('label')
        const input = document.createElement('input')
        const text = document.createElement('span')
        input.type = 'checkbox'
        input.name = name
        input.value = shelf.id
        input.checked = shelf.selected
        text.textContent = shelf.name
        label.append(input, text)
        return label
      })
      if (!rows.length) {
        const note = document.createElement('p')
        note.textContent = empty
        rows.push(note)
      }
      fieldset.replaceChildren($('legend', fieldset), ...rows)
    }
    setShelvesBusy(false)
    updateShelfCount()
  }

  async function loadKoboShelves() {
    const request = ++shelfRequest
    const user = state.user
    clearKoboShelves()
    shelfPanel.hidden = false
    shelfStatus.textContent = 'Loading shelves…'
    try {
      const data = await apiJson('/enve/kobo-shelves')
      if (!shelvesCurrent(request, user)) return
      showKoboShelves(data)
      shelfStatus.textContent = ''
    } catch {
      if (shelvesCurrent(request, user)) shelfStatus.textContent = 'Could not load Kobo shelves.'
    }
  }

  shelfForm.onchange = updateShelfCount
  shelfForm.onsubmit = async (event) => {
    event.preventDefault()
    if (shelfSave.disabled) return
    const request = shelfRequest
    const user = state.user
    const revision = shelfRevision
    const chosen = (name) =>
      [...shelfForm.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => Number(input.value))
    const body = { revision, collections: chosen('collections'), smartScopes: chosen('smartScopes') }
    setShelvesBusy(true)
    shelfStatus.textContent = 'Saving…'
    try {
      const data = await apiJson('/enve/kobo-shelves', { method: 'PUT', ...jsonBody(body) })
      if (!shelvesCurrent(request, user)) return
      showKoboShelves(data)
      shelfStatus.textContent = 'Saved for the next Kobo sync.'
    } catch {
      if (!shelvesCurrent(request, user)) return
      try {
        const latest = await apiJson('/enve/kobo-shelves')
        if (!shelvesCurrent(request, user)) return
        if (latest.revision !== revision) {
          showKoboShelves(latest)
          shelfStatus.textContent = 'These shelves changed elsewhere. Review the latest selection and save again.'
          return
        }
      } catch {}
      if (shelvesCurrent(request, user)) shelfStatus.textContent = 'Could not save Kobo shelves.'
    } finally {
      if (shelvesCurrent(request, user)) setShelvesBusy(false)
    }
  }

  const marksPanel = $('#kobo-marks')
  const marksForm = $('#kobo-marks-form')
  const marksToggle = $('#kobo-send-marks')
  const marksStatus = $('#kobo-marks-status')
  const marksSave = $('#kobo-marks-save')
  let marksRequest = 0
  let marksSaved = null
  let marksAbort = null

  const marksCurrent = (request, user) =>
    request === marksRequest && feedEditor.open && state.user === user && deviceKind.value === 'kobo'

  function setMarksBusy(busy) {
    marksToggle.disabled = busy || marksSaved === null
    marksSave.disabled = busy || marksSaved === null || marksToggle.checked === marksSaved.sendMarks
  }

  function showMarkSettings(settings) {
    marksSaved = settings
    marksToggle.checked = settings.sendMarks
    const outbound = $('#kobo-marks-outbound')
    outbound.textContent = settings.sendMarks ? 'On' : 'Off'
    outbound.classList.toggle('on', settings.sendMarks)
    $('#kobo-marks-mode').textContent = settings.sendMarks ? '· Both ways' : '· Import only'
    setMarksBusy(false)
  }

  function resetKoboMarks() {
    marksRequest++
    marksAbort?.abort()
    marksAbort = null
    marksSaved = null
    marksToggle.checked = false
    $('#kobo-marks-outbound').textContent = 'Off'
    $('#kobo-marks-outbound').classList.remove('on')
    $('#kobo-marks-mode').textContent = ''
    marksStatus.textContent = ''
    setMarksBusy(false)
    marksPanel.open = false
    marksPanel.hidden = true
  }

  async function loadKoboMarks() {
    resetKoboMarks()
    const request = marksRequest
    const user = state.user
    marksAbort = new AbortController()
    const { signal } = marksAbort
    marksPanel.hidden = false
    marksStatus.textContent = 'Loading…'
    try {
      const settings = await apiJson('/enve/kobo-mark-settings', { signal })
      if (!marksCurrent(request, user)) return
      showMarkSettings(settings)
      marksStatus.textContent = ''
    } catch {
      if (marksCurrent(request, user)) marksStatus.textContent = 'Could not load mark sharing.'
    }
  }

  marksToggle.onchange = () => {
    setMarksBusy(false)
    marksStatus.textContent = marksSave.disabled ? ''
      : marksToggle.checked ? 'Not saved. Saving shares your existing private marks with paired Kobos.'
        : 'Not saved. Saving stops sharing new marks.'
  }
  marksForm.onsubmit = async (event) => {
    event.preventDefault()
    if (marksSave.disabled) return
    const request = marksRequest
    const user = state.user
    const { signal } = marksAbort
    const { revision } = marksSaved
    const body = { sendMarks: marksToggle.checked, revision }
    setMarksBusy(true)
    marksStatus.textContent = 'Saving…'
    try {
      const settings = await apiJson('/enve/kobo-mark-settings', { method: 'PUT', signal, ...jsonBody(body) })
      if (!marksCurrent(request, user)) return
      showMarkSettings(settings)
      marksStatus.textContent = settings.sendMarks
        ? 'Saved. Your marks go to paired Kobos on their next sync.'
        : 'Saved. New marks stay in Enve. Linked marks keep syncing edits and deletions.'
    } catch {
      if (!marksCurrent(request, user)) return
      try {
        const latest = await apiJson('/enve/kobo-mark-settings', { signal })
        if (!marksCurrent(request, user)) return
        if (latest.revision !== revision) {
          showMarkSettings(latest)
          marksStatus.textContent = 'This setting changed elsewhere. Review it and save again.'
          return
        }
      } catch {}
      if (marksCurrent(request, user)) marksStatus.textContent = 'Could not save mark sharing.'
    } finally {
      if (marksCurrent(request, user)) setMarksBusy(false)
    }
  }

  const progressPanel = $('#kobo-progress')
  const progressForm = $('#kobo-progress-form')
  const progressStatus = $('#kobo-progress-status')
  const progressSave = $('#kobo-progress-save')
  const twoWay = $('#kobo-two-way')
  const autoStatus = $('#kobo-auto-status')
  const thresholds = $('#kobo-progress-thresholds')
  const readingAt = $('#kobo-reading-threshold')
  const finishedAt = $('#kobo-finished-threshold')
  let progressRequest = 0
  let progressSaved = null
  let progressAbort = null

  const progressCurrent = (request, user) =>
    request === progressRequest && feedEditor.open && state.user === user && deviceKind.value === 'kobo'
  const tenths = (input) => Math.round(Number(input.value) * 10) / 10

  function progressDraft() {
    const auto = autoStatus.checked
    return {
      twoWayProgressSync: twoWay.checked,
      automaticStatus: auto,
      readingThreshold: auto ? tenths(readingAt) : progressSaved.readingThreshold,
      finishedThreshold: auto ? tenths(finishedAt) : progressSaved.finishedThreshold,
    }
  }

  function progressChanged() {
    const draft = progressDraft()
    return Object.keys(draft).some((key) => draft[key] !== progressSaved[key])
  }

  function setProgressBusy(busy) {
    const ready = !busy && progressSaved !== null
    twoWay.disabled = autoStatus.disabled = !ready
    thresholds.disabled = !ready || !autoStatus.checked
    progressSave.disabled = !ready || !progressChanged()
  }

  function checkThresholds() {
    finishedAt.setCustomValidity(
      readingAt.validity.valid && finishedAt.value && tenths(readingAt) >= tenths(finishedAt)
        ? 'Choose a higher percentage for Read than for Reading.' : '',
    )
  }

  function showProgressSettings(settings) {
    progressSaved = settings
    twoWay.checked = settings.twoWayProgressSync
    autoStatus.checked = settings.automaticStatus
    readingAt.value = settings.readingThreshold
    finishedAt.value = settings.finishedThreshold
    checkThresholds()
    $('#kobo-progress-mode').textContent =
      (settings.twoWayProgressSync ? '· Position shared' : '· Position separate') +
      (settings.automaticStatus ? ' · Auto status' : '')
    setProgressBusy(false)
  }

  function resetKoboProgress() {
    progressRequest++
    progressAbort?.abort()
    progressAbort = null
    progressSaved = null
    progressForm.reset()
    finishedAt.setCustomValidity('')
    $('#kobo-progress-mode').textContent = ''
    progressStatus.textContent = ''
    setProgressBusy(false)
    progressPanel.open = false
    progressPanel.hidden = true
  }

  async function loadKoboProgress() {
    resetKoboProgress()
    const request = progressRequest
    const user = state.user
    progressAbort = new AbortController()
    const { signal } = progressAbort
    progressPanel.hidden = false
    progressStatus.textContent = 'Loading…'
    try {
      const settings = await apiJson('/enve/kobo-progress-settings', { signal })
      if (!progressCurrent(request, user)) return
      showProgressSettings(settings)
      progressStatus.textContent = ''
    } catch {
      if (progressCurrent(request, user)) progressStatus.textContent = 'Could not load progress settings.'
    }
  }

  progressForm.oninput = () => {
    if (progressSaved === null) return
    checkThresholds()
    setProgressBusy(false)
    progressStatus.textContent = progressSave.disabled ? ''
      : progressSaved.twoWayProgressSync && !twoWay.checked
        ? 'Not saved. Saving keeps Enve and Kobo places separate.'
        : 'Not saved.'
  }
  progressForm.onsubmit = async (event) => {
    event.preventDefault()
    if (progressSave.disabled) return
    const request = progressRequest
    const user = state.user
    const { signal } = progressAbort
    const { revision } = progressSaved
    const body = { revision, ...progressDraft() }
    setProgressBusy(true)
    progressStatus.textContent = 'Saving…'
    try {
      const settings = await apiJson('/enve/kobo-progress-settings', { method: 'PUT', signal, ...jsonBody(body) })
      if (!progressCurrent(request, user)) return
      showProgressSettings(settings)
      progressStatus.textContent = 'Saved. Applies from the next Kobo sync.'
    } catch (error) {
      if (!progressCurrent(request, user)) return
      try {
        const latest = await apiJson('/enve/kobo-progress-settings', { signal })
        if (!progressCurrent(request, user)) return
        if (latest.revision !== revision || error.message.endsWith('(409)')) {
          showProgressSettings(latest)
          progressStatus.textContent = 'These settings changed elsewhere. Review them and save again.'
          return
        }
      } catch {}
      if (progressCurrent(request, user)) progressStatus.textContent = 'Could not save progress settings.'
    } finally {
      if (progressCurrent(request, user)) setProgressBusy(false)
    }
  }

  const deliverySettings = koboDelivery({ $, apiJson, jsonBody, state })
  const activityPanel = $('#kobo-activity')
  const activityDevice = $('#kobo-activity-device')
  const activityFailures = $('#kobo-activity-failures')
  const activityList = $('#kobo-activity-list')
  const activityStatus = $('#kobo-activity-status')
  const activityLatest = $('#kobo-activity-latest')
  const activityRefresh = $('#kobo-activity-refresh')
  const activityActions = {
    sync: 'Library sync',
    download: 'Book download',
    read: 'Reading state fetched',
    write: 'Reading state sent',
    marksRead: 'Marks fetched',
    marksWrite: 'Marks sent',
    marksCheck: 'Marks checked',
    rating: 'Book rating sent',
    event: 'Activity received',
  }
  const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' })
  const activityStamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  let activityRequest = 0

  const activityCurrent = (request, user) =>
    request === activityRequest && feedEditor.open && activityPanel.open && state.user === user && deviceKind.value === 'kobo'

  function ago(at) {
    const minutes = Math.round((Date.now() - at) / 60000)
    if (minutes < 1) return 'just now'
    if (minutes < 60) return relativeTime.format(-minutes, 'minute')
    if (minutes < 1440) return relativeTime.format(-Math.round(minutes / 60), 'hour')
    return activityStamp.format(at)
  }

  function activityResult(status) {
    if (status < 400) return 'OK'
    if (status === 401 || status === 403) return 'Access denied · ' + status
    if (status === 499) return 'Interrupted'
    if (status === 404) return 'Not found · ' + status
    if (status >= 500) return 'Server error · ' + status
    return 'Failed · ' + status
  }

  function activityHint(status) {
    if (status === 400 || status === 422) return 'Enve could not read this update. Sync again and check whether it repeats.'
    if (status === 401 || status === 403) return 'Check the device key and the account’s Kobo and library permissions.'
    if (status === 404) return 'Check that the book is still in the library and available to this reader.'
    if (status === 409) return 'Check Replaced books and the latest position before trying again.'
    if (status === 413) return 'The request exceeded the size limit.'
    if (status === 429) return 'Wait before starting another sync.'
    if (status === 499) return 'The connection closed early. Check Wi-Fi and sync again.'
    if (status >= 500) return 'Retry the sync. If it fails again, check the library server and catalog connection.'
    return 'Retry the sync and check whether the same request fails again.'
  }

  function clearKoboActivity() {
    activityRequest++
    activityList.replaceChildren()
    activityStatus.textContent = ''
    activityLatest.textContent = ''
    activityRefresh.disabled = false
  }

  function resetKoboActivity() {
    clearKoboActivity()
    activityDevice.replaceChildren(new Option('All Kobos', ''))
    activityFailures.checked = false
    activityPanel.open = false
    activityPanel.hidden = true
  }

  function showKoboActivity(entries) {
    activityList.replaceChildren(...entries.map((entry) => {
      const row = document.createElement('li')
      const what = document.createElement('span')
      const result = document.createElement('span')
      const meta = document.createElement('span')
      const time = document.createElement('time')
      row.classList.toggle('failed', entry.status >= 400)
      let summary = activityActions[entry.action] ?? entry.action
      if (entry.count) summary += ' · ' + entry.count + (entry.count === 1 ? ' book' : ' books')
      if (entry.more) summary += ' · more pending'
      else if (entry.action === 'sync' && entry.status === 200 && entry.count === 0) summary += ' · no book changes'
      what.textContent = summary
      result.textContent = activityResult(entry.status)
      time.dateTime = new Date(entry.at).toISOString()
      time.title = activityStamp.format(entry.at)
      time.textContent = ago(entry.at)
      meta.append(entry.device + ' · ', time)
      if (entry.status >= 400) {
        const hint = document.createElement('small')
        hint.textContent = activityHint(entry.status)
        meta.append(hint)
      }
      row.append(what, result, meta)
      return row
    }))
    const [latest] = entries
    activityLatest.textContent = latest ? '· ' + (latest.status < 400 ? '' : 'failed ') + ago(latest.at) : ''
    if (entries.length) activityStatus.textContent = entries.length === 1 ? 'One request.' : entries.length + ' requests, newest first.'
    else activityStatus.textContent = activityFailures.checked
      ? 'No failures in saved history.'
      : 'No Kobo requests yet. Sync a paired device to see its activity.'
  }

  async function loadKoboActivity() {
    clearKoboActivity()
    const request = activityRequest
    const user = state.user
    activityRefresh.disabled = true
    activityStatus.textContent = 'Loading history…'
    try {
      const filters = new URLSearchParams()
      if (activityDevice.value) filters.set('deviceId', activityDevice.value)
      if (activityFailures.checked) filters.set('failures', 'true')
      const entries = await apiJson('/enve/kobo-activity' + (filters.size ? '?' + filters : ''))
      if (activityCurrent(request, user)) showKoboActivity(entries)
    } catch {
      if (activityCurrent(request, user)) activityStatus.textContent = 'Could not load Kobo sync history.'
    } finally {
      if (activityCurrent(request, user)) activityRefresh.disabled = false
    }
  }

  activityPanel.ontoggle = () => {
    if (activityPanel.open) loadKoboActivity()
    else clearKoboActivity()
  }
  activityDevice.onchange = activityFailures.onchange = activityRefresh.onclick = loadKoboActivity

  const replacementsPanel = $('#kobo-replacements')
  const replacementsList = $('#kobo-replacements-list')
  const replacementsStatus = $('#kobo-replacements-status')
  const replacementsCount = $('#kobo-replacements-count')
  const replacementsRefresh = $('#kobo-replacements-refresh')
  const replacementsMore = $('#kobo-replacements-more')
  let replacementsRequest = 0
  let replacementsAbort = null
  let replacementsCursor = null

  const replacementsCurrent = (request, user) =>
    request === replacementsRequest && feedEditor.open && state.user === user && deviceKind.value === 'kobo'
  const replacementsPath = (cursor) =>
    '/enve/kobo-replacements' + (cursor === null ? '' : '?cursor=' + encodeURIComponent(cursor))
  const replacementKey = (item) => item.deviceId + '\n' + item.bookId

  function clearKoboReplacements() {
    replacementsRequest++
    replacementsAbort?.abort()
    replacementsAbort = null
    replacementsCursor = null
    replacementsList.replaceChildren()
    replacementsStatus.textContent = ''
    replacementsCount.textContent = ''
    replacementsCount.classList.remove('pending')
    replacementsRefresh.disabled = false
    replacementsMore.hidden = true
    replacementsMore.disabled = false
  }

  function resetKoboReplacements() {
    clearKoboReplacements()
    replacementsPanel.open = false
    replacementsPanel.hidden = true
  }

  function setReplacementsBusy(busy) {
    replacementsRefresh.disabled = replacementsMore.disabled = busy
    for (const row of replacementsList.children) {
      const check = $('input', row)
      check.disabled = busy
      $('.kobo-replacement-confirm', row).disabled = busy || !check.checked
    }
  }

  function updateReplacementCount() {
    const count = replacementsList.children.length
    const more = replacementsCursor !== null
    replacementsCount.textContent = count ? `· ${count}${more ? '+' : ''} to check` : more ? '· show more' : '· none waiting'
    replacementsCount.classList.toggle('pending', count > 0 || more)
    replacementsMore.hidden = !more
  }

  function replacementRow(item) {
    const row = $('#tpl-kobo-replacement').content.firstElementChild.cloneNode(true)
    const downloaded = Date.parse(item.downloadedAt)
    const time = $('time', row)
    const check = $('input', row)
    const confirm = $('.kobo-replacement-confirm', row)
    row.dataset.key = replacementKey(item)
    $('.kobo-replacement-title', row).textContent = item.title
    $('.kobo-replacement-device', row).textContent = item.device + ' · ' + item.format
    time.dateTime = item.downloadedAt
    time.title = activityStamp.format(downloaded)
    time.textContent = ago(downloaded)
    $('.kobo-replacement-check span', row).textContent =
      `On ${item.device}, I removed the old copy and the new ${item.format} opens.`
    confirm.setAttribute('aria-label', `Confirm replacement of ${item.title} on ${item.device}`)
    check.onchange = () => { confirm.disabled = !check.checked }
    confirm.onclick = () => confirmReplacement(item, check)
    return row
  }

  function showReplacements(page, append) {
    const known = new Set([...replacementsList.children].map((row) => row.dataset.key))
    const rows = page.items.filter((item) => !known.has(replacementKey(item))).map(replacementRow)
    if (append) replacementsList.append(...rows)
    else replacementsList.replaceChildren(...rows)
    replacementsCursor = page.nextCursor ?? null
    updateReplacementCount()
  }

  async function loadKoboReplacements(message = '') {
    clearKoboReplacements()
    const request = replacementsRequest
    const user = state.user
    replacementsAbort = new AbortController()
    const { signal } = replacementsAbort
    replacementsPanel.hidden = false
    replacementsRefresh.disabled = true
    replacementsStatus.textContent = 'Checking for replaced books…'
    try {
      const page = await apiJson(replacementsPath(null), { signal })
      if (!replacementsCurrent(request, user)) return null
      showReplacements(page, false)
      replacementsStatus.textContent = message || (replacementsList.children.length || replacementsCursor ? ''
        : 'Nothing to check. Books appear here after a Kobo downloads a newer copy of a book it already has.')
      return page
    } catch {
      if (replacementsCurrent(request, user))
        replacementsStatus.textContent = (message ? message + ' ' : '') + 'Could not load replaced books.'
      return null
    } finally {
      if (replacementsCurrent(request, user)) replacementsRefresh.disabled = false
    }
  }

  async function confirmReplacement(item, check) {
    if (!check.checked) return
    const request = replacementsRequest
    const user = state.user
    const { deviceId, bookId, revision } = item
    const refocus = replacementsPanel.contains(document.activeElement)
    setReplacementsBusy(true)
    replacementsStatus.textContent = 'Confirming…'
    let confirmed = false
    try {
      await mutate('/enve/kobo-replacements/confirm', 'POST', { deviceId, bookId, revision })
      confirmed = true
    } catch {}
    if (!replacementsCurrent(request, user)) return
    if (confirmed) {
      await loadKoboReplacements(`Confirmed ${item.title} on ${item.device}.`)
    } else {
      const page = await loadKoboReplacements(`Could not confirm ${item.title}.`)
      if (page) {
        const latest = page.items.find((other) => other.deviceId === deviceId && other.bookId === bookId)
        replacementsStatus.textContent = latest && latest.revision !== revision
          ? `${item.device} downloaded a newer copy of ${item.title}. Check the e-reader again, then confirm.`
          : !latest && page.nextCursor === null
            ? `${item.title} is no longer waiting on ${item.device}. It may have been confirmed elsewhere.`
            : `Could not confirm ${item.title}. Check that you can still sync ${item.device}, then try again.`
      }
    }
    if (refocus && replacementsPanel.open && !replacementsPanel.contains(document.activeElement)) replacementsStatus.focus()
  }

  replacementsRefresh.onclick = () => loadKoboReplacements()
  replacementsMore.onclick = async () => {
    const request = replacementsRequest
    const user = state.user
    const cursor = replacementsCursor
    if (cursor === null) return
    const { signal } = replacementsAbort
    setReplacementsBusy(true)
    replacementsStatus.textContent = 'Loading more…'
    try {
      const page = await apiJson(replacementsPath(cursor), { signal })
      if (!replacementsCurrent(request, user)) return
      showReplacements(page, true)
      replacementsStatus.textContent = ''
    } catch {
      if (replacementsCurrent(request, user)) replacementsStatus.textContent = 'Could not load more replaced books.'
    } finally {
      if (replacementsCurrent(request, user)) setReplacementsBusy(false)
    }
  }

  function openDeviceList() {
    pairing.clear()
    feedForm.reset()
    $('#kobo-help').hidden = deviceKind.value !== 'kobo'
    deliverySettings.reset()
    resetKoboActivity()
    resetKoboReplacements()
    if (deviceKind.value === 'kobo') {
      deliverySettings.open()
      loadKoboShelves()
      loadKoboMarks()
      loadKoboProgress()
      loadKoboReplacements()
      activityPanel.hidden = false
    } else {
      resetKoboShelves()
      resetKoboMarks()
      resetKoboProgress()
    }
    const path = deviceKind.value === 'koreader' ? 'api/koreader/' : 'api/v1/opds'
    const href = new URL(path, document.baseURI).href
    $('#opds-url').href = href
    $('#opds-url').textContent = href
    $('#opds-url').hidden = deviceKind.value === 'kobo'
    $('#ko-catalog-option').hidden = $('#ko-download').hidden = deviceKind.value !== 'koreader'
    $('#ko-catalog').checked = false
    $('#opds-new').hidden = true
    $('#opds-new-password').textContent = ''
    $('#opds-keys').replaceChildren()
    feedStatus.textContent = ''
    resetKoboStore()
    const opening = ++feedOpening
    showFeedKeys(opening).then((loaded) => {
      if (loaded === false) feedStatus.textContent = 'Could not load feed keys.'
    })
  }
  $('#opds-open').onclick = () => {
    deviceKind.replaceChildren()
    if (state.user.canCreateFeed) deviceKind.append(new Option('OPDS catalog', 'opds'))
    if (state.user.canSyncKoReader) deviceKind.append(new Option('KOReader sync', 'koreader'))
    if (state.user.canSyncKobo) deviceKind.append(new Option('Kobo sync', 'kobo'))
    $('#drawer').close()
    feedEditor.showModal()
    openDeviceList()
  }
  deviceKind.onchange = openDeviceList
  $('#opds-close').onclick = () => feedEditor.close()
  feedEditor.addEventListener('close', () => {
    if (feedEditor.open) return
    feedOpening++
    pairing.clear()
    resetKoboShelves()
    resetKoboMarks()
    resetKoboProgress()
    deliverySettings.reset()
    resetKoboActivity()
    resetKoboReplacements()
    resetKoboStore()
    $('#opds-new-password').textContent = ''
    $('#opds-keys').replaceChildren()
    feedForm.reset()
  })
  feedForm.onsubmit = async (event) => {
    event.preventDefault()
    const opening = feedOpening
    const kind = deviceKind.value
    const button = feedForm.querySelector('button[type="submit"]')
    if (button.disabled) return
    button.disabled = true
    pairing.clear()
    $('#opds-new-password').textContent = ''
    $('#opds-new').hidden = true
    feedStatus.textContent = ''
    const data = jsonBody({
      label: $('#opds-label').value, password: $('#opds-password').value,
      catalog: kind === 'koreader' && $('#ko-catalog').checked ? true : undefined,
    })
    $('#opds-password').value = ''
    try {
      const key = await apiJson(devicePath(), { method: 'POST', ...data })
      if (!feedEditor.open || opening !== feedOpening) return
      feedForm.reset()
      const loaded = await showFeedKeys(opening)
      if (!feedEditor.open || opening !== feedOpening) return
      if (kind === 'kobo') pairing.show(key)
      else {
        $('#opds-new-password').textContent = key.password
        $('#opds-new').hidden = false
        $('#opds-new').scrollIntoView({ block: 'nearest' })
      }
      if (loaded === false) feedStatus.textContent = 'Could not load feed keys.'
    } catch {
      if (opening === feedOpening) feedStatus.textContent = 'Could not create a key. Check your password and feed permissions.'
    } finally {
      button.disabled = false
    }
  }

  const koDialog = $('#link-koreader')
  let koOpening = 0
  $('#link-koreader-close').onclick = () => koDialog.close()

  function linkKOReader(bookId, file) {
    const opening = ++koOpening
    const user = state.user
    const active = () => koDialog.open && state.user === user && koOpening === opening
    const path = '/books/' + bookId + '/files/' + file.id + '/koreader'
    const form = $('#link-koreader-form')
    const status = $('#link-koreader-status')
    const links = $('#koreader-links')
    const button = form.querySelector('button[type="submit"]')
    const method = $('#link-koreader-method')
    method.value = 'binary'
    $('#koreader-plugin').hidden = file.kind !== 'EPUB'
    $('#koreader-plugin').open = false
    $('#koreader-precision').textContent = file.format === 'pdf'
      ? 'Sync page numbers with Enve. Other positions share a percentage.'
      : ['epub', 'kepub'].includes(file.format)
        ? 'Sync passages with Enve. If a passage can’t be matched, Enve uses the percentage.'
        : 'KOReader shares the percentage with Enve for this format.'
    $('#link-koreader-file').textContent = file.filename
    status.textContent = ''
    links.replaceChildren()
    koDialog.showModal()
    async function refresh() {
      button.disabled = true
      try {
        const items = await apiJson(path)
        if (!active()) return
        links.replaceChildren(...items.map(({ id, method, stale, lastUpload, highlights }) => {
          const row = document.createElement('div')
          const label = document.createElement('p')
          const detail = document.createElement('small')
          const remove = document.createElement('button')
          const name = method === 'binary' ? 'Binary' : 'Filename'
          label.textContent = name + (stale ? ' · Edition changed' : ' · Linked')
          detail.textContent = stale ? 'Link the new edition to resume sync.'
            : lastUpload ? lastUpload.device + ' sent ' + Math.round(lastUpload.percentage) + '% · ' +
              new Date(lastUpload.editedAt).toLocaleString() : 'Waiting for the first upload'
          label.append(detail)
          if (file.kind === 'EPUB' && !stale) {
            const toggle = document.createElement('input')
            const option = document.createElement('label')
            toggle.type = 'checkbox'
            toggle.checked = highlights
            toggle.setAttribute('aria-label', name + ' highlights and notes')
            toggle.onchange = async () => {
              const enabled = toggle.checked
              if (enabled && !confirm('Share private highlights and notes for this edition with paired KOReader devices? Changes and deletions will sync both ways.')) {
                toggle.checked = false
                return
              }
              toggle.disabled = true
              try {
                await mutate(path + '/' + id, 'PATCH', { highlights: enabled })
                if (active()) status.textContent = enabled
                  ? 'Run Sync highlights and notes in the Enve Library plugin.'
                  : 'Sync stopped. Existing copies remain on the reader.'
              } catch {
                toggle.checked = !enabled
                if (active()) status.textContent = 'Could not change highlight sync. Reopen this book and try again.'
              } finally {
                toggle.disabled = false
              }
            }
            option.append(toggle, ' Highlights and notes')
            label.append(option)
          }
          remove.className = 'btn btn-ghost btn-small'
          remove.type = 'button'
          remove.textContent = 'Unlink'
          remove.setAttribute('aria-label', 'Unlink ' + name + ' matching')
          remove.onclick = async () => {
            if (!active() || !confirm('Unlink ' + name + ' matching for this edition? Your Enve reading position will stay.')) return
            remove.disabled = true
            try {
              await mutate(path + '/' + id, 'DELETE')
              if (!active()) return
              row.remove()
              status.textContent = 'Unlinked. Your Enve reading position is unchanged.'
            } catch {
              if (active()) status.textContent = 'Could not unlink this edition. Reopen the book and try again.'
              remove.disabled = false
            }
          }
          row.append(label, remove)
          return row
        }))
      } catch {
        if (active()) status.textContent = 'Could not load current links.'
      } finally {
        if (active()) button.disabled = false
      }
    }
    refresh()
    form.onsubmit = async (event) => {
      event.preventDefault()
      if (button.disabled) return
      button.disabled = true
      try {
        await apiJson(path, { method: 'POST', ...jsonBody({ method: method.value }) })
        if (!active()) return
        status.textContent = 'Linked. Run progress sync in KOReader.'
        await refresh()
      } catch {
        if (active()) {
          status.textContent = 'Could not link this file. Check access and the matching method.'
          button.disabled = false
        }
      }
    }
  }

  function applyPermissions(user) {
    $('#opds-open').hidden = !user.canCreateFeed && !user.canSyncKoReader && !user.canSyncKobo
    $('#scan-open').hidden = !user.canScanLibrary
    $('#bookdrop-open').hidden = !user.canAccessBookdrop
    $('#library-tasks-open').hidden = !user.canManageTasks
  }

  function close() {
    pluginSearch.close()
    review.close()
    for (const dialog of [feedEditor, koDialog, scan, bookdrop, metadataEditor, tasks]) dialog.close()
  }

  return { applyPermissions, close, openMetadataEditor, linkKOReader }
}
