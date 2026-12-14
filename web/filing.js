const PATH = '/enve/admin/filing'
const MAX_BOOKS = 20
let instances = 0

const REVIEW_GROUPS = [
  ['ready', 'Ready to copy', 'These files will be copied. The originals and library records stay as they are.'],
  ['present', 'Already copied', 'Skipped. Matching copies are already in the destination.'],
  ['conflict', 'Name conflicts', 'Skipped. A different file already uses one of these names. Nothing is replaced.'],
  ['unavailable', 'Unavailable', 'Skipped.'],
]
const RESULT_GROUPS = [
  ['failed', 'Needs review', 'Some or all files did not copy. Preview again before retrying.'],
  ['copied', 'Copied', 'Copies written. The originals and library records are unchanged.'],
  ['present', 'Already copied', 'Skipped. Nothing changed.'],
  ['conflict', 'Name conflicts', 'Skipped. Nothing was replaced.'],
  ['unavailable', 'Unavailable', 'Skipped.'],
]
const SOURCE_REVIEW_GROUPS = {
  organized: [
    ['ready', 'Ready to switch', 'Enve will serve the verified files below.'],
    ['unchanged', 'Already using organized copies', 'Skipped. Nothing changes.'],
    ['unavailable', 'Unavailable', 'Skipped. To create a copy, choose Copy to folder.'],
  ],
  managed: [
    ['ready', 'Ready to switch', 'Enve will serve the originals and keep the organized files.'],
    ['unchanged', 'Already using originals', 'Skipped. Nothing changes.'],
    ['unavailable', 'Unavailable', 'Skipped.'],
  ],
}
const SOURCE_RESULT_GROUPS = [
  ['switched', 'Switched', 'Enve is using the selected files.'],
  ['unchanged', 'Unchanged', 'Skipped. Nothing changed.'],
  ['unavailable', 'Unavailable', 'Skipped.'],
]
const OTHER = ['other', 'Needs a look', 'Unexpected result. Preview again to check.']
const MODES = {
  copy: { title: 'Copy to folder', act: 'Copy', none: 'Nothing to copy' },
  organized: { title: 'Use organized copies', act: 'Use organized copies for', none: 'Nothing to switch' },
  managed: { title: 'Use managed originals', act: 'Use originals for', none: 'Nothing to switch' },
}
const MODE_NOTES = {
  copy: 'Copies books into the filing folder. Originals and library records stay as they are.',
  organized: 'Enve checks each copy and uses the original if the copy changes or goes missing. Both files stay on disk.',
  managed: 'Delivery goes back to the managed originals. Organized copies stay in the folder.',
}
const CURRENT = {
  scanned: 'Read-only source folder',
  managed: 'Current source · Managed original',
  organized: 'Current source · Organized copy',
  fallback: 'Using the original where a copy changed or went missing',
}
const FILE_STATUS = {
  ready: 'will copy',
  present: 'already there',
  conflict: 'name taken, not replaced',
  copied: 'copied',
  failed: 'failed',
  skipped: 'skipped',
}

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

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`
const list = (items) => (Array.isArray(items) ? items : [])
const count = (items, status) => items.filter((item) => item.status === status).length
const known = (n) => Number.isSafeInteger(n) && n >= 0

function size(n) {
  if (!known(n)) return 'unknown size'
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return unit ? `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}` : plural(n, 'byte')
}

function problem(status, mode) {
  switch (status) {
    case 401:
    case 403:
      return 'Your account can’t file books. Sign in as an administrator with filing enabled.'
    case 404:
      return 'A selected book is no longer available. Refresh your library and try again.'
    case 400:
    case 422:
      return 'Choose up to 20 books with at most 500 files in total.'
    case 409:
      return mode === 'copy' ? 'A copy may be running. Wait a moment and try again.' : 'Filing is busy. Wait a moment and try again.'
    case 503:
      return mode === 'copy'
        ? 'Check the server’s filing folder and write permissions.'
        : 'The filing folder is unavailable. Check it on the server, or choose another operation.'
    default:
      return 'Could not reach the library.'
  }
}

export function filingDialog({ apiJson, jsonBody, state }) {
  const uid = `filing-${++instances}`
  let ui = null
  let session = null
  let opener = null

  const allowed = (user) => user?.standalone === true && user.canFileBooks === true
  const current = (s) => s === session && state.user === s.account && allowed(state.user)
  const live = (s) => current(s) && ui.dialog.open

  function guard(s) {
    if (current(s)) return true
    if (ui.dialog.open) ui.dialog.close()
    return false
  }

  function build() {
    const heading = el('h2', { id: `${uid}-title`, tabIndex: -1 }, 'Copy to folder')
    const intro = el('p', { id: `${uid}-intro`, className: 'relocate-intro' })
    const shut = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Close')
    const status = el('p', { className: 'relocate-status', role: 'status', tabIndex: -1 })

    const mode = el('select', { id: `${uid}-mode`, 'aria-describedby': `${uid}-mode-note` },
      el('option', { value: 'copy' }, MODES.copy.title),
      el('option', { value: 'organized' }, MODES.organized.title),
      el('option', { value: 'managed' }, MODES.managed.title))
    const modeNote = el('p', { id: `${uid}-mode-note`, className: 'relocate-note' })
    const naming = el('select', { id: `${uid}-naming` },
      el('option', { value: 'title' }, 'Author – Title'),
      el('option', { value: 'numbered' }, 'Author – Title [book ID]'))
    const namingLabel = el('label', { htmlFor: naming.id }, 'File names')
    const namingNote = el('p', { className: 'relocate-note' }, 'Include the book ID to keep same-titled books from colliding.')
    const fields = el('fieldset', { className: 'relocate-fields' },
      el('legend', { className: 'visually-hidden' }, 'Filing options'),
      el('label', { htmlFor: mode.id }, 'Operation'), mode, modeNote,
      namingLabel, naming, namingNote)

    const reviewHeading = el('h3', { id: `${uid}-review`, className: 'relocate-step-title', tabIndex: -1 }, 'Preview')
    const target = el('p', { className: 'relocate-target' })
    const space = el('p', { className: 'relocate-note' })
    const reviewGroups = el('div', { className: 'relocate-groups' })
    const terms = el('p', { className: 'relocate-note' }, 'Anyone with access to the destination can read the copies.')
    const consent = el('input', { type: 'checkbox', id: `${uid}-consent` })
    const consentLabel = el('label', { htmlFor: consent.id, className: 'relocate-note' }, consent,
      ' I understand these copies are outside Enve’s access controls.')
    const retry = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Preview again')
    const cancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const confirm = el('button', { type: 'button', className: 'btn btn-primary btn-small' })
    const review = el('section', { className: 'relocate-step filing-review', 'aria-labelledby': `${uid}-review` },
      fields, reviewHeading, target, space, reviewGroups, terms, consentLabel,
      el('div', { className: 'relocate-actions' }, cancel, retry, confirm))

    const resultHeading = el('h3', { className: 'relocate-step-title', tabIndex: -1 }, 'Result')
    const resultTarget = el('p', { className: 'relocate-target' })
    const resultGroups = el('div', { className: 'relocate-groups' })
    const again = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Preview again')
    const done = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Done')
    const result = el('section', { className: 'relocate-step', hidden: true },
      resultHeading, resultTarget, resultGroups, el('div', { className: 'relocate-actions' }, again, done))

    const dialog = el('dialog', { className: 'relocate-dialog', 'aria-labelledby': heading.id, 'aria-describedby': intro.id },
      el('header', { className: 'relocate-head' }, el('div', {}, heading, intro), shut),
      el('div', { className: 'relocate-body' }, status, review, result))
    document.body.append(dialog)

    shut.onclick = cancel.onclick = done.onclick = () => dialog.close()
    mode.onchange = naming.onchange = retry.onclick = again.onclick = () => {
      const s = session
      if (s && !s.applying && guard(s)) preview(s)
    }
    consent.onchange = () => session && sync(session)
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
    return { dialog, heading, intro, shut, status, fields, mode, modeNote, naming, namingLabel, namingNote, review, reviewHeading, target, space, reviewGroups,
      terms, consent, consentLabel, retry, cancel, confirm, result, resultHeading, resultTarget, resultGroups, again, done }
  }

  function end() {
    session?.controller.abort()
    session?.request?.abort()
    session = null
  }

  function say(text, tone = '') {
    ui.status.textContent = text
    ui.status.dataset.tone = tone
  }

  function show(step) {
    ui.review.hidden = step !== 'review'
    ui.result.hidden = step !== 'result'
  }

  function readyCount(s) {
    return s.preview ? count(s.preview.items, 'ready') : 0
  }

  function fits(s) {
    if (s.mode !== 'copy') return true
    const { freeBytes, requiredBytes } = s.preview ?? {}
    return known(freeBytes) && known(requiredBytes) && requiredBytes <= freeBytes
  }

  const agreed = (s) => s.mode !== 'copy' || ui.consent.checked

  function showMode(mode) {
    ui.mode.value = mode
    ui.heading.textContent = 'File storage'
    ui.modeNote.textContent = MODE_NOTES[mode]
    ui.namingLabel.hidden = ui.naming.hidden = ui.namingNote.hidden = mode === 'managed'
  }

  function sync(s) {
    ui.dialog.setAttribute('aria-busy', String(s.busy))
    ui.shut.disabled = ui.cancel.disabled = s.applying
    ui.fields.disabled = s.applying || !s.ids.length
    ui.retry.disabled = ui.again.disabled = s.busy || !s.ids.length
    ui.retry.hidden = !!s.preview && fits(s) && !s.failed
    const ready = readyCount(s)
    ui.consent.disabled = s.busy || !ready || !fits(s)
    ui.consentLabel.hidden = ui.terms.hidden = !ready || s.mode !== 'copy'
    ui.confirm.hidden = !s.preview
    ui.confirm.textContent = ready ? `${MODES[s.mode].act} ${plural(ready, 'book')}` : MODES[s.mode].none
    ui.confirm.disabled = s.busy || !ready || !fits(s) || !agreed(s)
  }

  function clearPreview(s) {
    s.preview = null
    ui.consent.checked = false
    ui.target.textContent = ''
    ui.space.textContent = ''
    ui.reviewGroups.replaceChildren()
  }

  const body = (s) => (s.mode === 'copy'
    ? { bookIds: s.ids, naming: s.naming }
    : { bookIds: s.ids, naming: s.naming, source: s.mode })
  const endpoint = (s, step) => `${PATH}/${s.mode === 'copy' ? step : `source-${step}`}`
  const focusUnlessChoosing = (node) => {
    if (!ui.fields.contains(document.activeElement)) node.focus()
  }

  async function preview(s) {
    s.request?.abort()
    const request = new AbortController()
    s.request = request
    s.mode = Object.hasOwn(MODES, ui.mode.value) ? ui.mode.value : 'copy'
    s.naming = ui.naming.value === 'numbered' ? 'numbered' : 'title'
    s.failed = false
    s.busy = true
    showMode(s.mode)
    clearPreview(s)
    show('review')
    sync(s)
    say(s.mode === 'copy' ? 'Checking files and free space…' : 'Checking files…')
    try {
      const result = await apiJson(endpoint(s, 'preview'),
        { method: 'POST', signal: AbortSignal.any([s.controller.signal, request.signal]), ...jsonBody(body(s)) })
      if (!live(s) || s.request !== request) return
      s.preview = { ...result, items: list(result.items), naming: s.naming, mode: s.mode }
      renderReview(s)
      focusUnlessChoosing(ui.reviewHeading)
    } catch (error) {
      if (!live(s) || s.request !== request) return
      s.failed = true
      say(`${problem(error.status, s.mode)} Preview again when ready.`, 'error')
      focusUnlessChoosing(ui.status)
    } finally {
      if (live(s) && s.request === request) {
        s.request = null
        s.busy = false
        sync(s)
      }
    }
  }

  async function apply(s) {
    const ready = readyCount(s)
    if (s.applying || !ready || !fits(s) || !agreed(s) || s.preview.naming !== s.naming || s.preview.mode !== s.mode) return
    const copying = s.mode === 'copy'
    s.applying = s.busy = true
    sync(s)
    say(`${copying ? 'Copying' : 'Switching'} ${plural(ready, 'book')}… Keep this open until it finishes.`)
    let result
    let failure
    try {
      result = await apiJson(endpoint(s, 'apply'), { method: 'POST', signal: s.controller.signal, ...jsonBody({ ...body(s), revision: s.preview.revision }) })
    } catch (error) {
      failure = error
    }
    s.applying = s.busy = false
    if (!live(s)) return
    const destination = s.preview.destination
    clearPreview(s)
    if (result) {
      const items = list(result.items)
      const done = copying ? 'copied' : 'switched'
      const settled = copying ? ['present', 'conflict', 'unavailable'] : ['unchanged', 'unavailable']
      ui.resultTarget.textContent = copying
        ? `In ${result.destination || destination || 'the filing folder'}`
        : MODES[s.mode].title
      renderGroups(ui.resultGroups, items, copying ? RESULT_GROUPS : SOURCE_RESULT_GROUPS, !copying)
      show('result')
      sync(s)
      const changed = count(items, done)
      const failed = items.length - changed - settled.reduce((n, status) => n + count(items, status), 0)
      const verb = copying ? 'Copied' : 'Switched'
      say(failed
        ? `${verb} ${changed} of ${plural(items.length, 'book')}. ${plural(failed, 'book')} need${failed === 1 ? 's' : ''} review. Preview again before retrying.`
        : `${verb} ${plural(changed, 'book')}.`, failed ? 'notice' : '')
      ui.resultHeading.focus()
      return
    }
    s.failed = true
    sync(s)
    if (failure.status === 409) {
      say(copying
        ? 'The preview is out of date. Preview again to check which files still need copying.'
        : 'The preview is out of date. Preview again to check each book’s current source.', 'notice')
    } else if (!failure.status || failure.status >= 500) {
      say(copying
        ? 'Could not confirm whether copying finished. Some files may already be copied. Preview again to see where things stand before retrying.'
        : 'Could not confirm whether switching finished. Preview again to see each book’s current source before retrying.', 'error')
    } else {
      say(`${problem(failure.status, s.mode)} Preview again before retrying.`, 'error')
    }
    ui.status.focus()
  }

  function renderReview(s) {
    if (s.mode !== 'copy') {
      const ready = readyCount(s)
      ui.target.textContent = s.mode === 'managed' ? 'Return to managed originals' : 'Switch to organized copies'
      ui.space.textContent = ready ? `${plural(ready, 'book')} will switch.` : 'No books are ready to switch.'
      renderGroups(ui.reviewGroups, s.preview.items, SOURCE_REVIEW_GROUPS[s.mode], true)
      return say('')
    }
    const { items, destination, freeBytes, requiredBytes } = s.preview
    const ready = items.filter((item) => item.status === 'ready')
    const fileTotal = ready.reduce((n, item) => n + list(item.files).filter((f) => f.status === 'ready').length, 0)
    ui.target.textContent = `Copies go to ${destination || 'the filing folder'}`
    ui.space.textContent = `${plural(fileTotal, 'file')} to copy · needs ${size(requiredBytes)} · ${size(freeBytes)} free`
    renderGroups(ui.reviewGroups, items, REVIEW_GROUPS)
    if (fits(s)) say('')
    else if (known(freeBytes) && known(requiredBytes)) say('Not enough free space at the destination. Free up space, then preview again.', 'error')
    else say('Free space could not be checked. Preview again before copying.', 'error')
  }

  function renderGroups(target, items, groups, sourced = false) {
    const keys = new Set(groups.map(([key]) => key))
    const kind = target === ui.resultGroups ? 'result' : 'review'
    const sections = [...groups, OTHER].map(([key, title, note]) => {
      const members = items.filter((item) => (key === 'other' ? !keys.has(item.status) : item.status === key))
      if (!members.length) return null
      const id = `${uid}-${kind}-${key}`
      return el('section', { className: `relocate-group is-${key}`, 'aria-labelledby': id },
        el('h4', { id }, title, el('span', { className: 'relocate-count' }, String(members.length))),
        el('p', { className: 'relocate-group-note' }, note),
        el('ul', { className: 'relocate-items' }, ...members.map((item) => row(item, sourced))))
    })
    target.replaceChildren(...sections.filter(Boolean))
  }

  function row(item, sourced) {
    const files = list(item.files)
    return el('li', { className: 'relocate-item' },
      el('span', { className: 'relocate-title' }, item.title || 'Untitled book'),
      sourced && el('span', { className: 'relocate-meta' }, CURRENT[item.current] ?? 'Current source unknown'),
      item.reason && el('span', { className: 'relocate-reason' }, item.reason),
      ...files.map((file) => el('span', { className: 'relocate-meta' },
        el('code', { className: 'relocate-path' }, el('span', { className: 'visually-hidden' }, 'File '), file.name || 'unnamed file'),
        ` · ${size(file.bytes)}`, !sourced && ` · ${FILE_STATUS[file.status] ?? 'needs a look'}`)))
  }

  function open(bookIds) {
    if (!allowed(state.user)) return
    const ids = [...new Map(list(bookIds).map((id) => [String(id), id])).values()]
    ui ??= build()
    if (ui.dialog.open) ui.dialog.close()
    end()
    opener = document.activeElement
    session = { account: state.user, ids, controller: new AbortController(), request: null, mode: 'copy', naming: 'title',
      preview: null, busy: false, applying: false, failed: false }
    ui.naming.value = 'title'
    showMode('copy')
    ui.intro.textContent = ids.length
      ? `${plural(ids.length, 'book')} selected. Nothing changes until you review and confirm.`
      : 'No books selected.'
    clearPreview(session)
    ui.resultGroups.replaceChildren()
    show('review')
    ui.dialog.showModal()
    ui.heading.focus()
    if (!ids.length) {
      sync(session)
      return say('Select at least one book.', 'error')
    }
    if (ids.length > MAX_BOOKS) {
      session.ids = []
      sync(session)
      return say(`Choose up to ${MAX_BOOKS} books at a time.`, 'error')
    }
    preview(session)
  }

  function close() {
    if (ui?.dialog.open) ui.dialog.close()
    else end()
  }

  return { open, close }
}
