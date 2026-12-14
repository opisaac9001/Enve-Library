import { TRUNCATED_NOTE, editionLabels, editionSummary } from './import-edition.js'

const PAGE_SIZE = 40
const MAX_BYTES = 2 * 1024 * 1024
const SCHEMA = 'enve-club-list-v1'
const STATUSES = [['matched', 'Matched'], ['review', 'Review'], ['unmatched', 'Unmatched']]
const STAGES = { reading: 'Current read', ballot: 'On the ballot', past: 'Archive' }
const OMITTED = 'Omitted books are unavailable to you or fall beyond the 200 most recent archive reads.'
const DUPLICATE = 'Each book can appear only once among the current read and ballot. Skip one of the repeated picks.'
const RECOVERY = '/enve/admin/migration/closed-lists'
const CHANGED = 'This list changed or can no longer be recovered. The list was refreshed.'

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((child) => child != null))
  return node
}

const button = (text, className, props = {}) =>
  el('button', { type: 'button', className: 'btn ' + className, textContent: text, ...props })
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
const dateText = (value) => new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' })
const timeText = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const fileName = (name) =>
  (String(name).normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'club') +
  '.enve-club-list.json'

class Notice extends Error {}

function describe(error, fallback) {
  if (error instanceof Notice) return error.message
  if (error.status === 400) return 'This file is not a valid Enve club reading list.'
  if (error.status === 403 || error.status === 404) return 'You no longer have access to this club, library or book.'
  if (error.status === 409) return 'The library changed or this list was already imported. Preview it again.'
  if (error.status === 413) return 'This reading list is too large to import.'
  if (error.status === 422) return 'This club name is unavailable on this server.'
  if (error.status === 429) return 'Too many requests. Wait a moment and try again.'
  return fallback
}

export function clubLists({ apiJson, jsonBody, state }) {
  const status = el('p', { className: 'club-lists-status', role: 'status' })
  const cancel = button('Cancel', 'btn-ghost btn-small', { hidden: true })
  const closeButton = button('Close', 'btn-ghost btn-small')

  const library = el('select', { required: true })
  const file = el('input', { type: 'file', accept: '.json,application/json', required: true })
  const preview = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Preview' })
  const setup = el('form', { className: 'club-lists-setup' },
    el('p', { className: 'club-lists-note' },
      'Start a new private club hosted by you from an exported reading list. Finish-by dates, archive dates and an upcoming meeting carry over where available. Invite members again when you’re ready. Posts, votes and attendance stay in the original club.'),
    el('label', { className: 'club-lists-field' }, el('span', { textContent: 'Reading list file (JSON, up to 2 MiB)' }), file),
    el('label', { className: 'club-lists-field' }, el('span', { textContent: 'Find books in' }), library),
    el('div', { className: 'dialog-actions' }, preview))

  const summary = el('h3', { className: 'club-lists-summary', tabIndex: -1 })
  const detail = el('p', { className: 'club-lists-note' })
  const tabs = el('div', { className: 'admin-tabs', role: 'group', 'aria-label': 'Books by match status' })
  const rows = el('ul', { className: 'admin-list club-lists-rows' })
  const previous = button('Previous', 'btn-ghost btn-small')
  const next = button('Next', 'btn-ghost btn-small')
  const pageLabel = el('span', { 'aria-live': 'polite' })
  const pager = el('nav', { className: 'club-lists-pager', 'aria-label': 'Preview pages' }, previous, pageLabel, next)
  const back = button('Back', 'btn-ghost')
  const apply = button('Create club', 'btn-primary')
  const review = el('section', { className: 'club-lists-review', hidden: true, 'aria-label': 'Reading list preview' },
    summary, detail, tabs, rows, pager, el('div', { className: 'club-lists-bar' }, back, apply))

  const body = el('fieldset', { className: 'club-lists-body' }, setup, review)
  const dialog = el('dialog', { className: 'admin-dialog club-lists', 'aria-labelledby': 'club-lists-title' },
    el('div', { className: 'admin-heading' },
      el('h2', { id: 'club-lists-title', textContent: 'Import a reading list' }),
      el('div', { className: 'club-lists-actions' }, cancel, closeButton)),
    status, body)
  document.body.append(dialog)

  let scope, request, owner, isStale
  let busy = false
  let libraries = []
  let draft = null
  let groups = {}
  let choices = new Map()
  let current = 'matched'
  let page = 0

  function say(message, tone) {
    status.textContent = message
    status.dataset.tone = tone ?? ''
  }

  function setBusy(on) {
    busy = on
    body.disabled = on
    dialog.setAttribute('aria-busy', String(on))
    cancel.hidden = !on
  }

  const lost = () => state.user !== owner || isStale?.()

  async function run(action, fallback) {
    if (busy || lost()) return
    const session = scope
    const controller = new AbortController()
    const stop = () => controller.abort()
    session.signal.addEventListener('abort', stop, { once: true })
    request = controller
    setBusy(true)
    say('Working…')
    try {
      const message = await action(controller.signal)
      if (lost()) return close()
      if (!session.signal.aborted) say(message ?? '')
    } catch (error) {
      if (lost()) return close()
      if (!session.signal.aborted) say(controller.signal.aborted ? 'Cancelled.' : describe(error, fallback), 'error')
    } finally {
      session.signal.removeEventListener('abort', stop)
      if (!session.signal.aborted) setBusy(false)
    }
  }

  function showSetup() {
    draft = null
    choices = new Map()
    review.hidden = true
    setup.hidden = false
    rows.replaceChildren()
  }

  const active = (item) => item.stage !== 'past'

  function duplicated() {
    const seen = new Set()
    for (const item of draft.items) {
      const id = choices.get(item.row)
      if (id == null || !active(item)) continue
      if (seen.has(id)) return true
      seen.add(id)
    }
    return false
  }

  function renderSelection() {
    const count = choices.size
    const duplicate = duplicated()
    apply.textContent = count ? `Create club with ${plural(count, 'book', 'books')}` : 'Create club'
    apply.disabled = !count || duplicate
    if (duplicate) say(DUPLICATE, 'error')
    else if (status.textContent === DUPLICATE) say('')
  }

  function showPreview(result, list, libraryId) {
    draft = { list, libraryId, revision: result.revision, items: result.items }
    groups = Object.fromEntries(STATUSES.map(([key]) => [key, []]))
    choices = new Map()
    const picked = new Set()
    for (const item of result.items) {
      groups[item.status]?.push(item)
      if (item.status !== 'matched') continue
      if (active(item) && picked.has(item.target.id)) continue
      if (active(item)) picked.add(item.target.id)
      choices.set(item.row, item.target.id)
    }
    current = STATUSES.find(([key]) => groups[key].length)?.[0] ?? 'matched'
    page = 0
    summary.textContent = `${result.name} · ${result.library.name}`
    detail.textContent = [
      `${plural(result.items.length, 'book', 'books')} in this list. Matched books are selected. Choose an edition for books in review.`,
      result.omitted ? `${plural(result.omitted, 'book was', 'books were')} omitted from the export. ${OMITTED}` : '',
    ].filter(Boolean).join(' ')
    tabs.replaceChildren(...STATUSES.filter(([key]) => groups[key].length).map(([key, label]) => {
      const tab = button(`${label} ${groups[key].length}`, 'btn-ghost btn-small', { 'aria-pressed': String(key === current) })
      tab.onclick = () => {
        current = key
        page = 0
        for (const other of tabs.children) other.setAttribute('aria-pressed', String(other === tab))
        renderRows()
      }
      return tab
    }))
    setup.hidden = true
    review.hidden = false
    renderRows()
    renderSelection()
    summary.focus()
  }

  function renderRows() {
    const visible = groups[current] ?? []
    const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
    page = Math.min(page, pages - 1)
    rows.replaceChildren(...visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(itemRow))
    if (!visible.length) rows.append(el('li', { className: 'club-lists-empty', textContent: 'No books.' }))
    pageLabel.textContent = `Page ${page + 1} of ${pages}`
    previous.disabled = page === 0
    next.disabled = page >= pages - 1
    pager.hidden = pages < 2
  }

  function schedule(item) {
    const parts = [STAGES[item.stage]]
    if (item.finishBy) parts.push('Finish by ' + dateText(item.finishBy))
    if (item.closedAt) parts.push('Closed ' + dateText(item.closedAt))
    if (item.meeting) parts.push(`Meeting ${timeText(item.meeting.startsAt)} at ${item.meeting.checkpoint}%`)
    return parts.join(' · ')
  }

  function itemRow(item) {
    const title = item.title || `Row ${item.row}`
    const lines = [el('strong', { textContent: title })]
    if (item.authors?.length) lines.push(el('small', { textContent: item.authors.join(', ') }))
    lines.push(el('small', { className: 'club-lists-stage', textContent: schedule(item) }))
    if (item.target) {
      lines.push(el('small', { className: 'club-lists-target', textContent: `${item.target.title} · ${(item.target.formats ?? []).join(', ')}` }))
    }
    if (item.reason) lines.push(el('small', { textContent: item.reason }))
    const note = item.status === 'review' ? el('small', { className: 'club-lists-target', id: `club-lists-edition-${item.row}` }) : null
    if (note) {
      if (item.truncated) lines.push(el('small', { textContent: TRUNCATED_NOTE }))
      lines.push(note)
    }
    const row = el('li', {}, el('div', { className: 'club-lists-meta' }, ...lines))

    if (item.status === 'matched') {
      const box = el('input', { type: 'checkbox', checked: choices.has(item.row), 'aria-label': `Include ${title}` })
      box.onchange = () => {
        if (box.checked) choices.set(item.row, item.target.id)
        else choices.delete(item.row)
        renderSelection()
      }
      row.append(el('label', { className: 'club-lists-toggle' }, box, el('span', { textContent: 'Include', 'aria-hidden': 'true' })))
    } else if (item.status === 'review') {
      const select = el('select', { 'aria-label': `Edition for ${title}`, 'aria-describedby': note.id },
        new Option('Skip', ''),
        ...editionLabels(item).map((label, index) => new Option(label, String(index))))
      const chosen = item.candidates.findIndex(({ id }) => id === choices.get(item.row))
      select.value = chosen >= 0 ? String(chosen) : ''
      const summarize = () => { note.textContent = editionSummary(item, item.candidates[select.value]) }
      summarize()
      select.onchange = () => {
        const candidate = item.candidates[select.value]
        if (candidate) choices.set(item.row, candidate.id)
        else choices.delete(item.row)
        summarize()
        renderSelection()
      }
      row.append(select)
    }
    return row
  }

  setup.onsubmit = (event) => {
    event.preventDefault()
    const picked = file.files[0]
    const destination = libraries[library.selectedIndex]
    if (!picked || !destination) return
    if (picked.size > MAX_BYTES) return say('Choose a reading list of 2 MiB or less.', 'error')
    run(async (signal) => {
      let list
      try {
        list = JSON.parse(await picked.text())
      } catch {
        throw new Notice('This file is not valid JSON.')
      }
      if (signal.aborted || lost()) return
      if (list?.schema === SCHEMA && list.items?.length === 0) throw new Notice('This list has no available books.')
      if (list?.schema !== SCHEMA) throw new Notice('This file is not an Enve club reading list.')
      const result = await apiJson('/enve/club-import/preview', {
        method: 'POST', signal, ...jsonBody({ libraryId: destination.id, document: list }),
      })
      if (signal.aborted || lost()) return
      showPreview(result, list, destination.id)
      return result.items.length ? '' : 'This reading list has no books to import.'
    }, 'Could not preview this reading list.')
  }

  apply.onclick = () => {
    if (!draft || !choices.size || duplicated()) return
    const { list, libraryId, revision } = draft
    const payload = { libraryId, document: list, revision, choices: [...choices].map(([row, bookId]) => ({ row, bookId })) }
    run(async (signal) => {
      let created
      try {
        created = await apiJson('/enve/club-import/apply', { method: 'POST', signal, ...jsonBody(payload) })
      } catch (error) {
        if (!signal.aborted && !lost() && error.status === 409) showSetup()
        throw error
      }
      if (signal.aborted || lost()) return
      close()
      location.hash = '#/club/' + created.id
    }, 'Could not create the club.')
  }

  back.onclick = () => {
    showSetup()
    say('')
  }
  previous.onclick = () => turn(-1)
  next.onclick = () => turn(1)
  cancel.onclick = () => request?.abort()
  closeButton.onclick = () => close()
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    scope?.abort()
    setup.reset()
    showSetup()
    groups = {}
    libraries = []
    library.replaceChildren()
    tabs.replaceChildren()
    summary.textContent = detail.textContent = ''
    owner = isStale = undefined
  })
  window.addEventListener('hashchange', () => {
    if (dialog.open && lost()) close()
  })

  function turn(delta) {
    page += delta
    renderRows()
    tabs.scrollIntoView({ block: 'nearest' })
  }

  function open(stale) {
    if (dialog.open) return
    scope?.abort()
    scope = new AbortController()
    owner = state.user
    isStale = stale
    setBusy(false)
    setup.reset()
    showSetup()
    say('')
    dialog.showModal()
    run(async (signal) => {
      const available = await apiJson('/libraries', { signal })
      if (signal.aborted || lost()) return
      libraries = available
      library.replaceChildren(...libraries.map(({ name }, index) => new Option(name, String(index))))
      preview.disabled = !libraries.length
      if (!libraries.length) throw new Notice('No libraries are available.')
    }, 'Could not load your libraries.')
  }

  function close() {
    scope?.abort()
    draft = null
    if (dialog.open) dialog.close()
  }

  function panel(clubs, stale) {
    const hosted = clubs.filter((club) => club.host)
    const standalone = Boolean(state.user?.standalone)
    if (!hosted.length && !standalone) return null
    const note = el('p', { className: 'club-lists-status', role: 'status' })
    const tools = el('details', { className: 'club-lists-panel' },
      el('summary', { textContent: 'Reading lists' }))
    if (hosted.length) {
      const select = el('select', { 'aria-label': 'Club to export' },
        ...hosted.map(({ name }, index) => new Option(name, String(index))))
      const exporter = button('Export', 'btn-ghost btn-small')
      exporter.onclick = async () => {
        const club = hosted[select.selectedIndex]
        if (!club) return
        exporter.disabled = true
        note.dataset.tone = ''
        note.textContent = 'Exporting…'
        try {
          const list = await apiJson('/clubs/' + encodeURIComponent(club.id) + '/reading-list')
          if (stale()) return
          const url = URL.createObjectURL(new Blob([JSON.stringify(list)], { type: 'application/json' }))
          const anchor = el('a', { href: url, download: fileName(list.name ?? club.name) })
          document.body.append(anchor)
          anchor.click()
          anchor.remove()
          setTimeout(() => URL.revokeObjectURL(url), 0)
          note.textContent = `Saved ${plural(list.items.length, 'book', 'books')} from ${club.name}.` +
            (list.omitted ? ` ${plural(list.omitted, 'book was', 'books were')} omitted. ${OMITTED}` : '')
        } catch (error) {
          if (stale()) return
          note.dataset.tone = 'error'
          note.textContent = describe(error, 'Could not export this reading list.')
        } finally {
          exporter.disabled = false
        }
      }
      tools.append(el('div', { className: 'club-lists-row' },
        el('span', { className: 'club-lists-label', textContent: 'Export a club you host' }), select, exporter))
    }
    if (standalone) {
      const importer = button('Import reading list…', 'btn-ghost btn-small')
      importer.onclick = () => open(stale)
      tools.append(el('div', { className: 'club-lists-row' },
        el('span', { className: 'club-lists-label', textContent: 'Start a new club from a list' }), importer))
    }
    if (standalone && state.user.canAdminister) tools.append(recovery(stale))
    tools.append(note)
    return tools
  }

  function recovery(stale) {
    const owner = state.user
    const gone = () => stale() || state.user !== owner
    const toggle = button('Review closed lists', 'btn-ghost btn-small', { 'aria-expanded': 'false', 'aria-controls': 'club-lists-closed' })
    const refresh = button('Refresh', 'btn-ghost btn-small')
    const note = el('p', { className: 'club-lists-status', role: 'status' })
    const rows = el('ul', { className: 'admin-list club-lists-rows', 'aria-label': 'Closed reading lists' })
    const previous = button('Previous', 'btn-ghost btn-small')
    const next = button('Next', 'btn-ghost btn-small')
    const pageLabel = el('span', { 'aria-live': 'polite' })
    const pager = el('nav', { className: 'club-lists-pager', 'aria-label': 'Closed list pages', hidden: true }, previous, pageLabel, next)
    const region = el('div', { className: 'club-lists-recovery', id: 'club-lists-closed', hidden: true },
      el('div', { className: 'club-lists-row' },
        el('p', { className: 'club-lists-note club-lists-label',
          textContent: 'Lists from clubs closed by a migration rollback are kept privately for 90 days. If picks are unavailable, unhide those copies from the transfer review, then refresh.' }),
        refresh),
      rows, pager, note)

    let controller, data, asking
    let page = 0
    let mutating = false

    function say(message, tone) {
      note.textContent = message
      note.dataset.tone = tone ?? ''
    }

    function failure(error, fallback) {
      if (error.status === 403) return 'Only library administrators can recover closed lists.'
      if (error.status === 429) return 'Too many requests. Wait a moment and try again.'
      return fallback
    }

    function setBusy(on) {
      region.setAttribute('aria-busy', String(on))
      for (const control of region.querySelectorAll('button')) control.disabled = on || control.dataset.blocked === 'true'
      if (!on) {
        previous.disabled = page === 0
        next.disabled = page >= (data?.pages ?? 1) - 1
      }
      toggle.disabled = on && mutating
    }

    async function load(target, message = '') {
      controller?.abort()
      const ctl = controller = new AbortController()
      setBusy(true)
      say('Loading closed lists…')
      try {
        const result = await apiJson(`${RECOVERY}?page=${target}`, { signal: ctl.signal })
        if (ctl.signal.aborted || gone()) return
        data = result
        page = result.page
        asking = null
        render()
        say(message || (result.total ? '' : 'No closed lists can be recovered.'))
      } catch (error) {
        if (ctl.signal.aborted || gone()) return
        data = asking = null
        render()
        say(failure(error, 'Could not load closed lists.'), 'error')
      } finally {
        if (controller === ctl) {
          controller = null
          setBusy(false)
        }
      }
    }

    function render() {
      const items = data?.items ?? []
      const pages = Math.max(1, data?.pages ?? 1)
      rows.replaceChildren(...items.map(closedRow))
      if (data && !items.length) rows.append(el('li', { className: 'club-lists-empty', textContent: 'No closed lists.' }))
      pageLabel.textContent = `Page ${page + 1} of ${pages}`
      pager.hidden = pages < 2
      setBusy(Boolean(controller))
    }

    function closedRow(item) {
      const key = `club-lists-closed-${item.id}`
      const blocked = item.unavailable > 0
      const counts = plural(item.picks, 'pick', 'picks') + (blocked ? ` · ${item.unavailable} unavailable` : '')
      const lines = [
        el('strong', { textContent: item.name }),
        el('small', { className: 'club-lists-stage', textContent: `Closed ${dateText(item.closedAt)} · Recoverable until ${dateText(item.expiresAt)}` }),
        el('small', { textContent: counts }),
      ]
      if (blocked) {
        lines.push(el('small', { className: 'club-lists-blocked', id: key + '-blocked',
          textContent: `${plural(item.unavailable, 'pick is', 'picks are')} hidden, missing or changed. Check ${item.unavailable === 1 ? 'it' : 'them'} from the transfer review, then refresh to restore.` }))
      }
      const restore = button('Restore', 'btn-ghost btn-small', { 'aria-label': `Restore ${item.name}` })
      const discard = button('Discard', 'btn-ghost btn-small club-lists-danger', { 'aria-label': `Discard ${item.name}` })
      if (blocked) {
        restore.disabled = true
        restore.dataset.blocked = 'true'
        restore.setAttribute('aria-describedby', key + '-blocked')
      }
      restore.onclick = () => ask(item, 'restore')
      discard.onclick = () => ask(item, 'discard')
      const row = el('li', {}, el('div', { className: 'club-lists-meta' }, ...lines),
        el('div', { className: 'club-lists-actions' }, restore, discard))
      if (asking?.id === item.id) row.append(confirmBox(item, asking.kind, key, asking.kind === 'restore' ? restore : discard))
      return row
    }

    function confirmBox(item, kind, key, origin) {
      const text = kind === 'restore'
        ? `Start a new private club hosted by you from “${item.name}” with ${plural(item.picks, 'pick', 'picks')}? Every pick uses its exact original copy. Access and files stay unchanged, and only upcoming meetings carry over. Invite members again when you’re ready.`
        : `Permanently forget the saved copy of “${item.name}”? It can no longer be recovered. No clubs, books, files or access change.`
      const yes = button(kind === 'restore' ? 'Restore club' : 'Discard permanently', kind === 'restore' ? 'btn-primary btn-small' : 'btn-ghost btn-small club-lists-danger')
      const no = button(kind === 'restore' ? 'Cancel' : 'Keep', 'btn-ghost btn-small')
      yes.onclick = () => act(item, kind)
      no.onclick = () => {
        asking = null
        box.remove()
        origin.focus()
      }
      const box = el('div', { className: 'club-lists-confirm', role: 'group', 'aria-labelledby': key + '-confirm' },
        el('p', { id: key + '-confirm', textContent: text }),
        el('div', { className: 'club-lists-actions' }, no, yes))
      queueMicrotask(() => no.focus())
      return box
    }

    function ask(item, kind) {
      if (controller || gone()) return
      asking = { id: item.id, kind }
      say('')
      render()
    }

    async function act(item, kind) {
      if (controller || gone()) return
      const ctl = controller = new AbortController()
      mutating = true
      setBusy(true)
      say(kind === 'restore' ? 'Restoring…' : 'Discarding…')
      let reload
      try {
        const result = await apiJson(`${RECOVERY}/${kind}`, {
          method: 'POST', signal: ctl.signal, ...jsonBody({ id: item.id, revision: item.revision, confirm: true }),
        })
        if (gone()) return
        if (kind === 'restore') {
          location.hash = '#/club/' + result.id
          return
        }
        reload = `Discarded “${item.name}”. It can no longer be recovered.`
      } catch (error) {
        if (gone()) return
        if (error.status === 404 || error.status === 409) reload = CHANGED
        else if (error.status == null || error.status >= 500) {
          reload = `Enve Library did not confirm this. The list was refreshed. ${kind === 'restore' ? 'Check My clubs before restoring again.' : 'Check whether the list is still here.'}`
        } else say(failure(error, kind === 'restore' ? 'Could not restore this list.' : 'Could not discard this list.'), 'error')
      } finally {
        mutating = false
        if (controller === ctl) {
          controller = null
          setBusy(false)
        }
      }
      if (reload) {
        await load(page, reload)
        if (!gone()) (rows.querySelector('button:not(:disabled)') ?? refresh).focus()
      }
    }

    toggle.onclick = () => {
      const opening = region.hidden
      if (!opening && mutating) return
      region.hidden = !opening
      toggle.setAttribute('aria-expanded', String(opening))
      toggle.textContent = opening ? 'Hide closed lists' : 'Review closed lists'
      if (opening) return load(page)
      controller?.abort()
      data = asking = null
      render()
      say('')
    }
    refresh.onclick = () => load(page)
    previous.onclick = () => load(page - 1)
    next.onclick = () => load(page + 1)

    return el('div', { className: 'club-lists-recover' },
      el('div', { className: 'club-lists-row' },
        el('span', { className: 'club-lists-label', textContent: 'Recover closed lists' }), toggle),
      region)
  }

  return { panel }
}
