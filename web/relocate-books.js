const PATH = '/enve/file-moves'
const MAX_BOOKS = 20
let instances = 0

const REVIEW_GROUPS = [
  ['ready', 'Ready to move', 'Progress, highlights and file links stay with each book.'],
  ['conflict', 'Conflicts', 'Not queued. These files stay exactly where they are.'],
  ['unavailable', 'Unavailable', 'Not queued.'],
  ['already-there', 'Already at destination', 'Not queued. Nothing changes.'],
]
const RESULT_GROUPS = [
  ['moved-with-source', 'Moved · old folder needs a look',
    'The files are safely in the new folder, but the old folder could not be cleared. Check it before removing anything.'],
  ['failed', 'Needs review', 'Check the source and destination before trying again.'],
  ['conflict', 'Conflicts', 'Files were left untouched.'],
  ['unavailable', 'Unavailable', 'Not moved.'],
  ['moved', 'Moved', 'Same files, same names, still linked to the same book.'],
  ['already-there', 'Already at destination', 'Nothing changed.'],
]
const OTHER = ['other', 'Needs a look', 'Unexpected result. Check this book in the library.']

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.filter((child) => child != null && child !== false && child !== ''))
  return node
}

const same = (a, b) => String(a) === String(b)
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`
const list = (items) => (Array.isArray(items) ? items : [])
const count = (items, status) => items.filter((item) => item.status === status).length
const moved = (item) => item.status === 'moved' || item.status === 'moved-with-source'

function files(n) {
  if (!Number.isSafeInteger(n) || n < 1) return ''
  return plural(n, 'file')
}

function problem(status) {
  switch (status) {
    case 403:
      return 'Your account can’t move files into that library.'
    case 404:
      return 'The destination or a selected book is no longer available. Refresh your library.'
    case 409:
      return 'The available destinations changed. Choose a destination again.'
    case 400:
    case 422:
      return 'That destination can’t take these books. Choose another.'
    default:
      return 'Could not reach the library. Try again.'
  }
}

export function bookRelocation({ apiJson, jsonBody, state, toast, onMoved }) {
  const uid = `relocate-${++instances}`
  let ui = null
  let session = null
  let opener = null

  const live = (s) => s === session && state.user === s.account && ui.dialog.open

  function guard(s) {
    if (s === session && state.user === s.account) return true
    if (ui.dialog.open) ui.dialog.close()
    return false
  }

  function build() {
    const managed = state.user.standalone === true
    const heading = el('h2', { id: `${uid}-title`, tabIndex: -1 }, managed ? 'Move between libraries' : 'Move book files')
    const intro = el('p', { id: `${uid}-intro`, className: 'relocate-intro' })
    const shut = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Close')
    const status = el('p', { className: 'relocate-status', role: 'status', tabIndex: -1 })

    const library = el('select', { id: `${uid}-library`, required: true })
    const folder = el('select', { id: `${uid}-folder`, required: !managed, hidden: managed })
    const fields = el('fieldset', { className: 'relocate-fields' },
      el('legend', { className: 'visually-hidden' }, 'Destination'),
      el('label', { htmlFor: library.id }, 'Library'), library,
      el('label', { htmlFor: folder.id, hidden: managed }, 'Folder'), folder)
    const cancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const check = el('button', { type: 'submit', className: 'btn btn-primary btn-small' }, 'Review move')
    const picker = el('form', { className: 'relocate-step', noValidate: true }, fields,
      el('p', { className: 'relocate-note' },
        managed ? 'Books stay in managed storage. Access follows the new library. Enve skips books in read-only folders.' :
          'Each book gets its own folder. Files keep their names, progress and highlights. Existing files are never replaced.'),
      el('div', { className: 'relocate-actions' }, cancel, check))

    const reviewHeading = el('h3', { className: 'relocate-step-title', tabIndex: -1 }, 'Review')
    const target = el('p', { className: 'relocate-target' })
    const reviewGroups = el('div', { className: 'relocate-groups' })
    const reviewNote = el('p', { className: 'relocate-note' })
    const back = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, managed ? 'Change library' : 'Change folder')
    const confirm = el('button', { type: 'button', className: 'btn btn-primary btn-small' })
    const review = el('section', { className: 'relocate-step', hidden: true },
      reviewHeading, target, reviewGroups, reviewNote, el('div', { className: 'relocate-actions' }, back, confirm))

    const resultHeading = el('h3', { className: 'relocate-step-title', tabIndex: -1 }, 'Result')
    const resultGroups = el('div', { className: 'relocate-groups' })
    const done = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Done')
    const result = el('section', { className: 'relocate-step', hidden: true },
      resultHeading, resultGroups, el('div', { className: 'relocate-actions' }, done))

    const dialog = el('dialog', { className: 'relocate-dialog', 'aria-labelledby': heading.id, 'aria-describedby': intro.id },
      el('header', { className: 'relocate-head' }, el('div', {}, heading, intro), shut),
      el('div', { className: 'relocate-body' }, status, picker, review, result))
    document.body.append(dialog)

    shut.onclick = cancel.onclick = done.onclick = () => dialog.close()
    library.onchange = () => session && fillFolders(session)
    folder.onchange = () => session && sync(session)
    picker.onsubmit = (event) => {
      event.preventDefault()
      const s = session
      if (!s || s.busy || !guard(s)) return
      if (s.loadFailed) return loadDestinations(s)
      if (chosen(s)) preview(s)
    }
    back.onclick = () => {
      const s = session
      if (!s || s.busy || !guard(s)) return
      s.preview = null
      reviewGroups.replaceChildren()
      show('picker')
      say('')
      library.focus()
    }
    confirm.onclick = () => {
      const s = session
      if (s && !s.busy && guard(s)) apply(s)
    }
    dialog.addEventListener('cancel', (event) => {
      if (session?.applying) event.preventDefault()
    })
    dialog.addEventListener('close', () => {
      if (dialog.open) return
      end()
      reviewGroups.replaceChildren()
      resultGroups.replaceChildren()
      say('')
      const returnTo = opener?.isConnected ? opener : null
      opener = null
      returnTo?.focus()
    })
    return { dialog, heading, intro, shut, status, fields, library, folder, cancel, check, picker,
      review, reviewHeading, target, reviewGroups, reviewNote, back, confirm, result, resultHeading, resultGroups }
  }

  function end() {
    session?.controller.abort()
    session = null
  }

  function say(text, tone = '') {
    ui.status.textContent = text
    ui.status.dataset.tone = tone
  }

  function show(step) {
    ui.picker.hidden = step !== 'picker'
    ui.review.hidden = step !== 'review'
    ui.result.hidden = step !== 'result'
  }

  function setBusy(s, busy) {
    s.busy = busy
    ui.dialog.setAttribute('aria-busy', String(busy))
    ui.shut.disabled = s.applying
    ui.back.disabled = busy
    sync(s)
  }

  function chosen(s) {
    const library = s.destinations.find((lib) => same(lib.id, ui.library.value))
    const folder = library?.folders.find((f) => same(f.id, ui.folder.value))
    return folder ? { library, folder } : null
  }

  function sync(s) {
    ui.fields.disabled = s.busy || !s.destinations.length
    ui.folder.disabled = ui.fields.disabled || !ui.library.value
    ui.check.textContent = s.loadFailed ? 'Try again' : 'Review move'
    ui.check.disabled = s.busy || (!s.loadFailed && !chosen(s))
    const ready = s.preview ? count(s.preview.items, 'ready') : 0
    ui.confirm.textContent = ready ? `Move ${plural(ready, 'book')}` : 'Nothing to move'
    ui.confirm.disabled = s.busy || !ready
  }

  function fillLibraries(s, keep) {
    ui.library.replaceChildren(el('option', { value: '' }, 'Choose a library'),
      ...s.destinations.map((lib) => el('option', { value: String(lib.id) }, lib.name)))
    const lib = s.destinations.find((l) => same(l.id, keep?.libraryId)) ?? (s.destinations.length === 1 ? s.destinations[0] : null)
    ui.library.value = lib ? String(lib.id) : ''
    fillFolders(s, keep?.folderId)
  }

  function fillFolders(s, keepFolder) {
    const lib = s.destinations.find((l) => same(l.id, ui.library.value))
    const folders = lib?.folders ?? []
    ui.folder.replaceChildren(el('option', { value: '' }, lib ? 'Choose a folder' : 'Choose a library first'),
      ...folders.map((f) => el('option', { value: String(f.id) }, f.label)))
    const folder = folders.find((f) => same(f.id, keepFolder)) ?? (folders.length === 1 ? folders[0] : null)
    ui.folder.value = folder ? String(folder.id) : ''
    sync(s)
  }

  async function loadDestinations(s, keep) {
    s.loadFailed = false
    setBusy(s, true)
    say('Loading destinations…')
    try {
      const { items } = await apiJson(`${PATH}/destinations`, { signal: s.controller.signal })
      if (!live(s)) return
      s.destinations = list(items)
        .filter((lib) => lib && Array.isArray(lib.folders) && lib.folders.length)
        .map((lib) => ({ ...lib, folders: lib.folders.filter(Boolean) }))
      fillLibraries(s, keep)
      say(s.destinations.length ? '' : 'No destinations are available to your account.')
    } catch {
      if (!live(s)) return
      s.loadFailed = true
      say('Could not load destinations.', 'error')
    } finally {
      if (live(s)) setBusy(s, false)
    }
  }

  const body = (s) => ({ bookIds: s.ids, libraryId: s.target.library.id, folderId: s.target.folder.id })

  async function preview(s, notice) {
    if (!notice) s.target = chosen(s)
    setBusy(s, true)
    say('Checking files…')
    try {
      const result = await apiJson(`${PATH}/preview`, { method: 'POST', signal: s.controller.signal, ...jsonBody(body(s)) })
      if (!live(s)) return
      s.preview = { revision: result.revision, items: list(result.items) }
      renderReview(s)
      show('review')
      say(notice ?? '', notice ? 'notice' : '')
      ui.reviewHeading.focus()
    } catch (error) {
      if (!live(s)) return
      s.preview = null
      ui.reviewGroups.replaceChildren()
      show('picker')
      const keep = { libraryId: s.target.library.id, folderId: s.target.folder.id }
      if ([404, 409].includes(error.status)) await loadDestinations(s, keep)
      if (!live(s) || s.loadFailed) return
      say(problem(error.status), 'error')
      ui.status.focus()
    } finally {
      if (live(s)) setBusy(s, false)
    }
  }

  async function apply(s) {
    if (s.applying || !count(s.preview.items, 'ready')) return
    s.applying = true
    setBusy(s, true)
    say(`Moving ${plural(count(s.preview.items, 'ready'), 'book')}… Keep this open until it finishes.`)
    let result
    let failure
    try {
      result = await apiJson(`${PATH}/apply`, { method: 'POST', ...jsonBody({ ...body(s), revision: s.preview.revision }) })
    } catch (error) {
      failure = error
    }
    s.applying = false
    if (result) {
      const items = list(result.items)
      if (state.user === s.account && items.some(moved)) onMoved(items)
      if (!live(s)) return
      setBusy(s, false)
      renderGroups(ui.resultGroups, items, RESULT_GROUPS)
      show('result')
      say(summary(items), items.some((i) => i.status === 'failed' || i.status === 'moved-with-source') ? 'notice' : '')
      ui.resultHeading.focus()
      return
    }
    if (!live(s)) return
    setBusy(s, false)
    if (failure.status === 409) {
      return preview(s, 'The library or disk changed. Review this updated list before moving files.')
    }
    if (!failure.status || failure.status >= 500) {
      return preview(s, 'Could not confirm the move finished. Some files may already have moved. This updated review shows where things stand.')
    }
    say(s.account.standalone && failure.status === 422
      ? 'A file failed verification. No books moved. Check your managed storage before retrying.'
      : problem(failure.status), 'error')
    ui.status.focus()
  }

  function summary(items) {
    const total = items.filter(moved).length
    const source = count(items, 'moved-with-source')
    const parts = [total ? `Moved ${total} of ${plural(items.length, 'book')}.` : 'No books were moved.']
    if (source) parts.push(`${plural(source, 'old folder')} ${source === 1 ? 'needs' : 'need'} a look.`)
    return parts.join(' ')
  }

  function renderReview(s) {
    const { items } = s.preview
    ui.target.textContent = s.account.standalone
      ? `To ${s.target.library.name}. Only readers with access to this library will be able to open the moved books.`
      : `To ${s.target.library.name} › ${s.target.folder.label}`
    renderGroups(ui.reviewGroups, items, REVIEW_GROUPS)
    const skipped = items.length - count(items, 'ready')
    ui.reviewNote.textContent = skipped
      ? `Only books marked Ready move. ${plural(skipped, 'other book')} ${skipped === 1 ? 'stays' : 'stay'} as ${skipped === 1 ? 'it is' : 'they are'}.`
      : 'Nothing moves until you confirm.'
    sync(s)
  }

  function renderGroups(target, items, groups) {
    const known = new Set(groups.map(([key]) => key))
    const sections = [...groups, OTHER].map(([key, title, note]) => {
      const members = items.filter((item) => (key === 'other' ? !known.has(item.status) : item.status === key))
      if (!members.length) return null
      const id = `${uid}-${target === ui.resultGroups ? 'result' : 'review'}-${key}`
      return el('section', { className: `relocate-group is-${key}`, 'aria-labelledby': id },
        el('h4', { id }, title, el('span', { className: 'relocate-count' }, String(members.length))),
        el('p', { className: 'relocate-group-note' }, note),
        el('ul', { className: 'relocate-items' }, ...members.map(row)))
    })
    target.replaceChildren(...sections.filter(Boolean))
  }

  function row(item) {
    return el('li', { className: 'relocate-item' },
      el('span', { className: 'relocate-title' }, item.title || 'Untitled book'),
      files(item.fileCount) && el('span', { className: 'relocate-meta' }, files(item.fileCount)),
      item.destination && el('code', { className: 'relocate-path' },
        el('span', { className: 'visually-hidden' }, state.user.standalone ? 'File: ' : 'Folder: '), item.destination),
      item.reason && el('span', { className: 'relocate-reason' }, item.reason))
  }

  function open(bookIds) {
    if (!state.user) return
    const ids = [...new Map(list(bookIds).map((id) => [String(id), id])).values()]
    if (!ids.length) return toast('Select a book to move.')
    if (ids.length > MAX_BOOKS) return toast(`Move up to ${MAX_BOOKS} books at a time.`)
    ui ??= build()
    if (ui.dialog.open) ui.dialog.close()
    end()
    opener = document.activeElement
    session = { account: state.user, ids, controller: new AbortController(), destinations: [],
      target: null, preview: null, busy: false, applying: false, loadFailed: false }
    ui.intro.textContent = `${plural(ids.length, 'book')} selected. Nothing moves until you review and confirm.`
    ui.library.replaceChildren()
    ui.folder.replaceChildren()
    ui.reviewGroups.replaceChildren()
    ui.resultGroups.replaceChildren()
    show('picker')
    ui.dialog.showModal()
    ui.heading.focus()
    loadDestinations(session)
  }

  function close() {
    if (ui?.dialog.open) ui.dialog.close()
    else end()
  }

  return { open, close }
}
