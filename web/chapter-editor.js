import { chapterLookupPanel } from './chapter-lookup.js'
import { chapterFilePanel } from './chapter-file-panel.js'
import { chapterFileJson } from './chapter-files.js'

const MAX_CHAPTERS = 2000
const MAX_TITLE = 300
let active = null
let sequence = 0

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children)
  return node
}

export function formatChapterTime(ms) {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor(ms / 60_000) % 60
  const s = Math.floor(ms / 1000) % 60
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${h}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`
}

export function parseChapterTime(text) {
  const match = /^(?:(?:(\d{1,4}):)?([0-5]?\d):)?([0-5]?\d)(?:\.(\d{1,3}))?$/.exec(text.trim())
  if (!match) return null
  const [, h = '0', m = '0', s, frac = ''] = match
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(frac.padEnd(3, '0'))
}

function describeFailure(status) {
  switch (status) {
    case 409:
      return 'The chapters or audio files changed. Loading the latest chapters will discard your draft.'
    case 400:
    case 422:
      return 'The server rejected these chapters. Check the titles and start times, then try again.'
    case 403:
      return 'You no longer have permission to edit chapters for this book.'
    case 404:
      return 'This audiobook is no longer available to your account.'
    default:
      return 'Could not save chapters. Your edits are still here — try again.'
  }
}

export function openChapterEditor({ bookId, title, manifest, apiJson, onManifest, chapterLookup }) {
  active?.close()
  const id = `chapter-editor-${++sequence}`
  const path = `/audiobooks/${encodeURIComponent(bookId)}`
  let current = manifest
  let draft = []
  let dirty = false
  let busy = false
  let pendingConfirm = null
  let returnFocus = null

  const heading = el('h2', { id: `${id}-title` }, 'Edit chapters')
  const summary = el('p', { id: `${id}-summary`, className: 'chapter-editor-summary' })
  const hint = el('p', { className: 'chapter-editor-hint' },
    'Times use h:mm:ss.mmm. Chapters are shared by everyone with access to this book. Editing them does not move anyone’s listening position or bookmarks.')
  const generate = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Generate from tracks')
  const restore = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Restore original')
  const exportFile = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Export chapters')
  const fileImport = chapterFilePanel({
    el, id,
    draftCount: () => draft.length,
    totalMs: total,
    formatTime: formatChapterTime,
    onApply: (mode, chapters) => applyChapters(fileImport, mode, chapters),
  })
  const tools = el('div', { className: 'chapter-editor-tools' }, fileImport.toggle, exportFile, generate, restore)
  const lookup = chapterLookup && chapterLookupPanel({
    el, id, path, apiJson,
    initial: chapterLookup,
    current: () => current,
    draftCount: () => draft.length,
    totalMs: total,
    formatTime: formatChapterTime,
    onApply: (mode, variant) => applyChapters(lookup, mode, variant.chapters),
    onConflict: () => {
      showError(describeFailure(409), true)
      reload.focus()
    },
  })
  if (lookup) {
    tools.prepend(lookup.toggle)
    lookup.toggle.addEventListener('click', fileImport.close)
    fileImport.toggle.addEventListener('click', lookup.close)
  }

  const confirmText = el('p', { id: `${id}-confirm` })
  const confirmKeep = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Keep editing')
  const confirmGo = el('button', { type: 'button', className: 'btn btn-primary btn-small' })
  const confirmBox = el('div', { className: 'chapter-editor-confirm', role: 'group', tabIndex: -1, hidden: true, 'aria-labelledby': `${id}-confirm` },
    confirmText, el('div', { className: 'dialog-actions' }, confirmKeep, confirmGo))

  const list = el('ol', { className: 'chapter-editor-list', 'aria-labelledby': `${id}-title` })
  const errorText = el('p')
  const reload = el('button', { type: 'button', className: 'btn btn-ghost btn-small', hidden: true }, 'Load latest chapters')
  const errorBox = el('div', { className: 'chapter-editor-error', role: 'alert' }, errorText, reload)
  const cancel = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Cancel')
  const save = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Save chapters')
  const fieldset = el('fieldset', { className: 'chapter-editor-body' },
    tools, ...(lookup ? [lookup.root] : []), fileImport.root, confirmBox, list, errorBox, el('div', { className: 'dialog-actions' }, cancel, save))
  const form = el('form', { noValidate: true }, el('header', {}, heading, summary), hint, fieldset)
  const dialog = el('dialog', { className: 'chapter-editor', 'aria-labelledby': heading.id, 'aria-describedby': summary.id }, form)

  function total() { return current.totalDurationMs }

  function load(next) {
    current = next
    draft = next.chapters.length
      ? next.chapters.map((c) => ({ title: c.title, start: formatChapterTime(c.startMs) }))
      : fromTracks()
    if (next.chapters[0]?.startMs > 0) draft.unshift({ title: 'Introduction', start: formatChapterTime(0) })
    draft[0].start = formatChapterTime(0)
    dirty = false
    restore.hidden = !next.chaptersEdited
    generate.disabled = !next.assets.length || next.assets.length > MAX_CHAPTERS
    lookup?.reset()
    fileImport.reset()
    render()
  }

  function applyChapters(panel, mode, chapters) {
    const replace = () => {
      if (mode === 'names') {
        if (chapters.length !== draft.length) {
          panel.reset()
          return showError('Your draft no longer has the same number of chapters, so these names were not used.')
        }
        draft = draft.map((c, i) => ({ title: chapters[i].title, start: c.start }))
      } else {
        draft = chapters.map((c) => ({ title: c.title, start: formatChapterTime(c.startMs) }))
      }
      dirty = true
      showError('')
      panel.applied(mode === 'names'
        ? 'Chapter names added to your draft. Start times were kept. Nothing is saved until you choose Save chapters.'
        : 'Chapter names and times added to your draft. Nothing is saved until you choose Save chapters.')
      render({ index: 0, selector: '.chapter-title' })
    }
    if (!dirty) return replace()
    ask(mode === 'names'
      ? 'Replace the titles in your unsaved draft with these names? Start times stay the same.'
      : 'Replace your unsaved draft with these chapters?', 'Replace chapters', replace)
  }

  function fromTracks() {
    const starts = [...new Set(current.assets.map((a) => a.startMs))]
      .filter((ms) => Number.isSafeInteger(ms) && ms > 0 && ms < total())
      .sort((a, b) => a - b)
    return [0, ...starts].slice(0, MAX_CHAPTERS).map((ms, i) => ({ title: `Track ${i + 1}`, start: formatChapterTime(ms) }))
  }

  function row(chapter, i) {
    const n = i + 1
    const errorId = `${id}-row-${i}-error`
    const titleInput = el('input', {
      id: `${id}-row-${i}-title`, className: 'chapter-title', type: 'text', value: chapter.title,
      maxLength: MAX_TITLE, autocomplete: 'off', 'aria-describedby': errorId,
    })
    const startInput = el('input', {
      id: `${id}-row-${i}-start`, className: 'chapter-start', type: 'text', value: chapter.start,
      spellcheck: false, autocomplete: 'off', readOnly: i === 0, 'aria-describedby': errorId,
    })
    return el('li', { className: 'chapter-row' },
      el('span', { className: 'chapter-number', 'aria-hidden': 'true' }, String(n)),
      el('label', { className: 'visually-hidden', htmlFor: titleInput.id }, `Chapter ${n} title`),
      titleInput,
      el('label', { className: 'visually-hidden', htmlFor: startInput.id }, i === 0 ? 'Chapter 1 start, fixed at zero' : `Chapter ${n} start`),
      startInput,
      el('button', { type: 'button', className: 'btn-icon', 'data-action': 'insert', disabled: draft.length >= MAX_CHAPTERS, 'aria-label': `Add chapter after chapter ${n}` }, '+'),
      el('button', { type: 'button', className: 'btn-icon', 'data-action': 'remove', disabled: i === 0, 'aria-label': `Delete chapter ${n}` }, '×'),
      el('p', { id: errorId, className: 'chapter-row-error' }))
  }

  function render(focus) {
    list.replaceChildren(...draft.map(row))
    const count = draft.length === 1 ? '1 chapter' : `${draft.length} chapters`
    summary.textContent = `${title} · ${count} · ${formatChapterTime(total())}`
    lookup?.refresh()
    fileImport.refresh()
    if (focus) list.children[focus.index]?.querySelector(focus.selector)?.focus()
  }

  function showError(message, conflict = false) {
    errorText.textContent = message
    reload.hidden = !conflict
  }

  function setBusy(value) {
    busy = value
    if (value) {
      lookup?.reset()
      fileImport.reset()
    }
    fieldset.disabled = value
    dialog.setAttribute('aria-busy', String(value))
  }

  function ask(message, label, action) {
    returnFocus = document.activeElement
    pendingConfirm = action
    confirmText.textContent = message
    confirmGo.textContent = label
    for (const child of fieldset.children) if (child !== confirmBox) child.inert = true
    confirmBox.hidden = false
    confirmBox.focus()
  }

  function dismissConfirm() {
    for (const child of fieldset.children) child.inert = false
    confirmBox.hidden = true
    pendingConfirm = null
    if (returnFocus?.isConnected) returnFocus.focus()
  }

  function validate() {
    const problems = new Map()
    const chapters = []
    let previous = -1
    const flag = (i, field, message) => {
      const entry = problems.get(i) ?? { fields: [], messages: [] }
      entry.fields.push(field)
      entry.messages.push(message)
      problems.set(i, entry)
    }
    draft.forEach((chapter, i) => {
      const name = chapter.title.trim()
      const start = parseChapterTime(chapter.start)
      if (!name) flag(i, 'title', 'Enter a title.')
      else if (name.length > MAX_TITLE) flag(i, 'title', `Use at most ${MAX_TITLE} characters.`)
      if (start == null) flag(i, 'start', 'Use h:mm:ss.mmm, for example 1:02:03.500.')
      else if (start >= total()) flag(i, 'start', `Start before the end of the book (${formatChapterTime(total())}).`)
      else if (start <= previous) flag(i, 'start', `Start later than ${formatChapterTime(previous)} so chapters stay in order.`)
      if (start != null) previous = Math.max(previous, start)
      chapters.push({ title: name, startMs: start })
    })
    return { problems, chapters }
  }

  function showProblems(problems) {
    let first = null
    ;[...list.children].forEach((li, i) => {
      const entry = problems.get(i)
      for (const input of li.querySelectorAll('input')) {
        const field = input.classList.contains('chapter-title') ? 'title' : 'start'
        const invalid = entry?.fields.includes(field) ?? false
        if (invalid) {
          input.setAttribute('aria-invalid', 'true')
          first ??= input
        } else input.removeAttribute('aria-invalid')
      }
      li.querySelector('.chapter-row-error').textContent = entry?.messages.join(' ') ?? ''
    })
    const n = problems.size
    showError(n ? `${n === 1 ? 'One chapter needs' : `${n} chapters need`} attention before saving.` : '')
    first?.focus()
  }

  async function send(chapters) {
    setBusy(true)
    showError('')
    try {
      const next = await apiJson(`${path}/chapters`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chapterRevision: current.chapterRevision, chapters }),
      })
      dirty = false
      dialog.close()
      onManifest(next, true)
    } catch (error) {
      if (!dialog.open) return
      const status = error.status
      showError(describeFailure(status), status === 409)
      setBusy(false)
      ;(status === 409 ? reload : save).focus()
    }
  }

  function requestClose() {
    if (busy) return
    if (!confirmBox.hidden) return dismissConfirm()
    if (!dirty) return dialog.close()
    ask('Discard your unsaved chapter changes?', 'Discard changes', () => dialog.close())
  }

  list.addEventListener('input', (event) => {
    const li = event.target.closest('li')
    const i = [...list.children].indexOf(li)
    draft[i][event.target.classList.contains('chapter-title') ? 'title' : 'start'] = event.target.value
    event.target.removeAttribute('aria-invalid')
    dirty = true
  })

  list.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]')
    if (!button) return
    const i = [...list.children].indexOf(button.closest('li'))
    if (button.dataset.action === 'remove') {
      draft.splice(i, 1)
      dirty = true
      showError('')
      render({ index: Math.min(i, draft.length - 1), selector: '.chapter-title' })
      return
    }
    const from = parseChapterTime(draft[i].start)
    const to = i + 1 < draft.length ? parseChapterTime(draft[i + 1].start) : total()
    if (from == null || to == null || to - from < 2) {
      showError(`There is no room after chapter ${i + 1}. Fix its start time or the next chapter’s first.`)
      return
    }
    draft.splice(i + 1, 0, { title: `Chapter ${i + 2}`, start: formatChapterTime(from + Math.floor((to - from) / 2)) })
    dirty = true
    showError('')
    render({ index: i + 1, selector: '.chapter-title' })
    list.children[i + 1].querySelector('.chapter-title').select()
  })

  exportFile.addEventListener('click', () => {
    if (draft.length > MAX_CHAPTERS) return showError('Use 2,000 chapters or fewer.')
    const { problems, chapters } = validate()
    showProblems(problems)
    if (problems.size) return
    let url
    try {
      url = URL.createObjectURL(new Blob([chapterFileJson(chapters, total())], { type: 'application/json' }))
    } catch (error) {
      return showError(error.message || 'Could not export these chapters.')
    }
    const link = el('a', { href: url, download: 'chapters.json', hidden: true })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

  generate.addEventListener('click', () => {
    ask('Replace the chapters below with one chapter per audio track? Nothing is saved until you choose Save chapters.', 'Replace chapters', () => {
      draft = fromTracks()
      dirty = true
      showError('')
      render({ index: 0, selector: '.chapter-title' })
    })
  })

  restore.addEventListener('click', () => {
    ask('Restore the chapters from the audio files? This removes the custom chapters for everyone who can open this book.', 'Restore original', () => send(null))
  })

  confirmKeep.addEventListener('click', dismissConfirm)
  confirmGo.addEventListener('click', () => {
    const action = pendingConfirm
    dismissConfirm()
    action()
  })

  reload.addEventListener('click', async () => {
    setBusy(true)
    try {
      const latest = await apiJson(`${path}/manifest`)
      if (!dialog.open) return
      load(latest)
      onManifest(latest, false)
      showError('Loaded the latest chapters.')
      setBusy(false)
      list.querySelector('.chapter-title')?.focus()
    } catch {
      if (dialog.open) showError('Could not load the latest chapters. Close the editor and reopen it from the book page.')
      if (dialog.open) setBusy(false)
    }
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy || pendingConfirm) return
    if (!dirty) return dialog.close()
    if (draft.length > MAX_CHAPTERS) return showError('Use 2,000 chapters or fewer.')
    const { problems, chapters } = validate()
    showProblems(problems)
    if (!problems.size) send(chapters)
  })

  cancel.addEventListener('click', requestClose)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    requestClose()
  })
  dialog.addEventListener('close', () => {
    lookup?.reset()
    fileImport.reset()
    dialog.remove()
    if (active === dialog) active = null
  })

  load(manifest)
  document.body.append(dialog)
  active = dialog
  dialog.showModal()
  list.querySelector('.chapter-title')?.focus()
}
