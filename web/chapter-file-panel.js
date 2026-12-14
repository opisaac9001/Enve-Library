import { parseChapterFile } from './chapter-files.js'

const MAX_BYTES = 2 * 1024 * 1024
const RUNTIME_TOLERANCE_MS = 2000
const PAGE_SIZE = 50
const FORMATS = { json: 'JSON chapter list', abs: 'Audiobookshelf metadata', cue: 'CUE sheet' }

export function chapterFilePanel({ el, id, draftCount, totalMs, formatTime, onApply }) {
  let token = 0
  let result = null
  let page = 0

  const toggle = el('button', {
    type: 'button', className: 'btn btn-ghost btn-small', 'aria-expanded': 'false', 'aria-controls': `${id}-file`,
  }, 'Import chapters')
  const input = el('input', {
    id: `${id}-file-input`, type: 'file', accept: '.json,.cue,application/json', 'aria-describedby': `${id}-file-note`,
  })
  const status = el('p', { className: 'chapter-lookup-status', role: 'status' })
  const results = el('div', { className: 'chapter-lookup-results', hidden: true })

  const root = el('section', { id: `${id}-file`, className: 'chapter-lookup chapter-file', hidden: true, 'aria-labelledby': `${id}-file-title` },
    el('h3', { id: `${id}-file-title` }, 'Import chapters'),
    el('p', { id: `${id}-file-note`, className: 'chapter-lookup-note' },
      'Choose a .json or .cue file up to 2 MiB. It is read on this device and nothing is saved until you choose Save chapters.'),
    el('label', { className: 'chapter-file-pick', htmlFor: input.id }, 'Chapter file', input),
    status, results)

  function clearResults() {
    result = null
    page = 0
    results.hidden = true
    results.replaceChildren()
  }

  function reset() {
    token++
    input.value = ''
    root.removeAttribute('aria-busy')
    clearResults()
    status.textContent = ''
  }

  function setOpen(open) {
    if (!open) reset()
    root.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    if (open) input.focus()
    else if (root.contains(document.activeElement)) toggle.focus()
  }

  async function read(file) {
    root.removeAttribute('aria-busy')
    const mine = ++token
    clearResults()
    if (!/\.(json|cue)$/i.test(file.name)) {
      status.textContent = 'Choose a .json or .cue chapter file.'
      return
    }
    if (file.size > MAX_BYTES) {
      status.textContent = 'Choose a chapter file of 2 MiB or less.'
      return
    }
    root.setAttribute('aria-busy', 'true')
    status.textContent = 'Reading chapter file…'
    let bytes
    try {
      bytes = await file.arrayBuffer()
    } catch {
      if (mine !== token) return
      root.removeAttribute('aria-busy')
      status.textContent = 'Could not read that file. Choose it again.'
      return
    }
    if (mine !== token) return
    root.removeAttribute('aria-busy')
    if (bytes.byteLength > MAX_BYTES) {
      status.textContent = 'Choose a chapter file of 2 MiB or less.'
      return
    }
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      status.textContent = 'Save the chapter file as UTF-8, then choose it again.'
      return
    }
    try {
      result = { ...parseChapterFile(text, totalMs()), name: file.name }
    } catch (error) {
      status.textContent = error.message || 'This chapter file could not be read.'
      return
    }
    status.textContent = `${result.name} · ${FORMATS[result.format] ?? result.format}`
    renderResults()
  }

  function renderResults() {
    const { chapters, runtimeMs } = result
    const count = chapters.length
    const drafted = draftCount()
    const diff = runtimeMs == null ? null : runtimeMs - totalMs()
    const timingsFit = diff == null || Math.abs(diff) <= RUNTIME_TOLERANCE_MS
    const recording = runtimeMs == null ? 'recording length not in file'
      : `recording ${formatTime(runtimeMs)} · ${diff === 0 ? 'same length' : formatTime(Math.abs(diff)) + (diff > 0 ? ' longer' : ' shorter')}`
    const children = [el('p', { className: 'chapter-lookup-meta' }, `${count} ${count === 1 ? 'chapter' : 'chapters'} · ${recording}`)]

    if (!timingsFit) {
      children.push(el('p', { className: 'chapter-lookup-warning' },
        'This file was made for a recording that differs by more than two seconds, so its start times can’t be used. Check the edition before using any chapter names.'))
    }

    const start = page * PAGE_SIZE
    const shown = chapters.slice(start, start + PAGE_SIZE)
    if (count > PAGE_SIZE) {
      children.push(el('div', { className: 'chapter-lookup-pages' },
        el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'data-page': -1, disabled: !page }, 'Previous'),
        el('span', { role: 'status' }, `${start + 1}–${start + shown.length} of ${count}`),
        el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'data-page': 1, disabled: start + shown.length >= count }, 'Next')))
    }
    children.push(el('ol', { className: 'chapter-lookup-preview', tabIndex: 0, 'aria-label': 'Imported chapter preview' },
      ...shown.map((c, index) => el('li', {},
        el('span', { className: 'chapter-lookup-title' }, (start + index + 1) + '. ' + c.title),
        el('span', { className: 'chapter-lookup-time' }, formatTime(c.startMs))))))

    const namesFit = count === drafted
    const useAll = el('button', { type: 'button', className: 'btn btn-primary btn-small', 'data-use': 'all', disabled: !timingsFit }, 'Use names & times')
    const useNames = el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'data-use': 'names', disabled: !namesFit }, 'Use names only')
    if (!namesFit) {
      const reasonId = `${id}-file-reason`
      useNames.setAttribute('aria-describedby', reasonId)
      children.push(el('p', { id: reasonId, className: 'chapter-lookup-note' },
        `To use names only, the chapter count must match your draft (${drafted}).`))
    }
    children.push(el('div', { className: 'chapter-lookup-actions' }, useNames, useAll))

    results.replaceChildren(...children)
    results.hidden = false
  }

  results.addEventListener('click', (event) => {
    const step = event.target.closest('button[data-page]')?.dataset.page
    if (step) {
      page += Number(step)
      renderResults()
      results.querySelector('.chapter-lookup-preview').focus()
      return
    }
    const mode = event.target.closest('button[data-use]')?.dataset.use
    if (mode) onApply(mode, result.chapters)
  })

  input.addEventListener('change', () => {
    const file = input.files[0]
    if (file) read(file)
    else reset()
  })
  toggle.addEventListener('click', () => setOpen(root.hidden))

  return {
    toggle,
    root,
    close: () => { if (!root.hidden) setOpen(false) },
    reset,
    applied: (message) => {
      reset()
      status.textContent = message
    },
    refresh: () => { if (result) renderResults() },
  }
}
