const FORMATS = {
  epub: 'EPUB', cbz: 'CBZ', mp3: 'MP3', m4a: 'M4A', m4b: 'M4B', flac: 'FLAC', ogg: 'Ogg', opus: 'Opus', wav: 'WAV',
}
const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
const JPEG_PREVIEW = /^data:image\/jpeg;base64,[a-z0-9+/]+={0,2}$/i
const CHAPTER_PAGE = 20
const fieldList = new Intl.ListFormat('en', { type: 'conjunction' })

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function show(value) {
  if (value === null || value === '' || (Array.isArray(value) && !value.length)) {
    return el('span', { className: 'em-unset', textContent: 'Not set' })
  }
  if (Array.isArray(value)) return el('ul', { className: 'em-list' }, ...value.map((item) => el('li', { textContent: item })))
  return String(value)
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

function size(bytes) {
  const step = Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log10(Math.max(bytes, 1)) / 3))
  return new Intl.NumberFormat('en', {
    style: 'unit', unit: BYTE_UNITS[step], unitDisplay: 'short', maximumFractionDigits: step > 1 ? 1 : 0,
  }).format(bytes / 1000 ** step)
}

function cover(src, alt) {
  return JPEG_PREVIEW.test(src ?? '') ? [el('img', { className: 'em-cover', src, alt, decoding: 'async' })] : []
}

function clock(ms) {
  const t = Math.round(ms)
  const two = (n) => String(n).padStart(2, '0')
  return `${Math.floor(t / 3600000)}:${two(Math.floor(t / 60000) % 60)}:${two(Math.floor(t / 1000) % 60)}.${String(t % 1000).padStart(3, '0')}`
}

function shift(ms) {
  const sign = ms < 0 ? '−' : '+'
  const size = Math.abs(ms)
  return size < 1000 ? `${sign}${Math.round(size)} ms` : `${sign}${(size / 1000).toFixed(3)} s`
}

function amount(keys, audio) {
  if (audio || !keys.includes('cover')) return plural(keys.length, 'field')
  return keys.length === 1 ? 'cover art' : plural(keys.length - 1, 'field') + ' and cover art'
}

function differs(a, b) {
  return !a || !b || a.title !== b.title || a.startMs !== b.startMs
}

function chapterCell(chapter, other, after) {
  if (!chapter) return el('td', {}, el('span', { className: 'em-unset', textContent: 'None' }))
  const moved = after && other && other.startMs !== chapter.startMs
  const renamed = after && other && other.title !== chapter.title
  const time = el(moved ? 'mark' : 'span', { className: 'em-time', textContent: clock(chapter.startMs) })
  if (moved) time.append(el('span', { className: 'em-delta', textContent: ` ${shift(chapter.startMs - other.startMs)}` }))
  const name = el(renamed ? 'mark' : 'span', { className: 'em-name', textContent: chapter.title || 'Untitled' })
  if (renamed) name.append(el('span', { className: 'em-sr', textContent: ' (renamed)' }))
  return el('td', { className: after && !other ? 'em-added' : '' }, time, name)
}

export function embeddedMetadata({ $, api, jsonBody, updated }) {
  const dialog = $('#embedded-metadata')
  const closeButton = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Close' })
  const file = el('p', { className: 'em-file' })
  const notes = el('ul', { className: 'em-notes' })
  const callout = el('p', { className: 'em-chapter-notice', hidden: true })
  const empty = el('p', { className: 'em-empty' })
  const all = el('input', { type: 'checkbox' })
  const allText = el('span')
  const allLabel = el('label', { className: 'em-all' }, all, allText)
  const list = el('ul', { className: 'em-changes' })
  const fieldset = el('fieldset', { className: 'em-fieldset' },
    el('legend', { textContent: 'Changes to write' }), allLabel, list)
  const status = el('p', { id: 'embedded-metadata-status', className: 'em-status', tabIndex: -1 })
  const confirmText = el('p', { id: 'embedded-metadata-confirm-text' })
  const cancelConfirm = el('button', { type: 'button', className: 'btn btn-ghost', textContent: 'Cancel' })
  const confirmButton = el('button', { type: 'button' })
  const confirmBox = el('div', { id: 'embedded-metadata-confirm', className: 'em-confirm', hidden: true },
    confirmText, el('div', { className: 'dialog-actions' }, cancelConfirm, confirmButton))
  const restoreButton = el('button', { type: 'button', className: 'btn btn-ghost em-restore', textContent: 'Restore original…' })
  const writeButton = el('button', { type: 'button', className: 'btn btn-primary' })

  status.setAttribute('role', 'status')
  confirmBox.setAttribute('role', 'group')
  confirmBox.setAttribute('aria-labelledby', confirmText.id)
  for (const trigger of [restoreButton, writeButton]) {
    trigger.setAttribute('aria-controls', confirmBox.id)
    trigger.setAttribute('aria-expanded', 'false')
  }

  dialog.replaceChildren(
    el('div', { className: 'admin-heading' }, el('h2', { textContent: 'Write metadata to file' }), closeButton),
    file, notes, callout, empty, fieldset,
    el('div', { className: 'em-footer' }, status, confirmBox,
      el('div', { className: 'dialog-actions' }, restoreButton, writeButton)))

  let book
  let preview
  let current
  let writing
  let notice
  let confirming
  let epoch = 0

  const path = (target) => '/books/' + target.id + '/embedded-metadata'
  const busy = () => !preview || Boolean(writing)
  const tracks = () => preview?.audio?.trackCount ?? 0
  const boxes = () => [...list.querySelectorAll('.em-field input')]
  const textBoxes = () => boxes().filter((input) => !('art' in input.dataset))
  const chapterChange = () => preview?.changes.find(({ key }) => key === 'chapters')
  const artChange = () => preview?.audio ? undefined : preview?.changes.find(({ key }) => key === 'cover')
  const selected = () => boxes().filter((input) => input.checked).map((input) => input.value)

  async function read(response, fallback) {
    const result = await response.json().catch(() => ({}))
    if (response.ok) return result
    const message = {
      403: 'Only administrators can write metadata to files.',
      404: 'This book has no managed EPUB, CBZ or audio file to write.',
    }[response.status]
    throw new Error(result.message || message || fallback)
  }

  function say(text, focus) {
    status.textContent = text
    if (focus) status.focus()
  }

  function artNote({ page, fallback, added }) {
    if (preview.format === 'cbz') {
      const warning = fallback ? 'No front cover is marked. ' : ''
      return warning + `The catalog image will replace page ${page} in the comic. Restore the original file to bring the page back.`
    }
    return added
      ? 'Adds a cover to the EPUB package without inserting a reading page.'
      : 'Replaces this image wherever it appears in the EPUB.'
  }

  function sync() {
    const total = preview?.changes.length ?? 0
    const selection = selected()
    const text = textBoxes()
    const ticked = text.filter((input) => input.checked).length
    all.checked = text.length > 0 && ticked === text.length
    all.indeterminate = ticked > 0 && ticked < text.length
    allLabel.hidden = !text.length || (Boolean(artChange()) && text.length === 1)
    allText.textContent = artChange() ? `Select all ${plural(text.length, 'text field')}` : `Select all ${plural(total, 'change')}`
    for (const input of [all, ...boxes()]) input.disabled = busy()
    writeButton.hidden = !total
    writeButton.disabled = busy() || !selection.length
    writeButton.textContent = `Write ${amount(selection, preview?.audio)}…`
    restoreButton.hidden = !preview?.canRestore
    restoreButton.disabled = busy()
    list.setAttribute('aria-busy', String(busy()))
  }

  function row(change, keep) {
    const prior = keep?.get(change.key)
    const same = prior?.json === JSON.stringify(change)
    const artwork = !preview.audio && change.key === 'cover'
    const box = el('input', {
      type: 'checkbox', value: change.key, checked: keep ? same && prior.checked : !artwork && change.key !== 'chapters',
    })
    const label = el('label', { className: 'em-field' }, box, el('span', { textContent: change.label }))
    if (artwork) {
      box.dataset.art = ''
      label.append(el('span', { className: 'em-scope', textContent: 'Optional' }))
    }
    if (tracks() > 1) {
      const scope = change.affected !== tracks() ? `${change.affected} of ${tracks()} tracks`
        : tracks() === 2 ? 'Both tracks' : `All ${tracks()} tracks`
      label.append(el('span', { className: 'em-scope', textContent: scope }))
    }
    if (keep && !same) label.append(el('span', { className: 'em-updated', textContent: prior ? 'Updated' : 'New' }))
    if (change.key === 'chapters') return el('li', { className: 'em-change' }, label, chapterView(change))
    const before = el('dt', { textContent: change.page ? `Page ${change.page} now` : 'In file now' })
    if (change.mixed) before.append(el('span', { className: 'em-mixed', textContent: ' · varies by track, e.g.' }))
    const extra = []
    if (artwork) {
      const note = el('p', {
        id: 'embedded-metadata-cover-note',
        className: `em-cover-note${preview.format === 'cbz' ? ' em-cover-warn' : ''}`,
        textContent: artNote(change),
      })
      box.setAttribute('aria-describedby', note.id)
      extra.push(note)
    }
    return el('li', { className: 'em-change' }, label,
      el('dl', { className: 'em-values' },
        el('div', { className: 'em-before' }, before, el('dd', {},
          ...cover(change.beforeImage, change.page ? `Page ${change.page} preview` : 'Embedded cover preview'), show(change.before))),
        el('div', { className: 'em-after' }, el('dt', { textContent: 'Will write' }),
          el('dd', {}, ...cover(change.afterImage, 'Catalog cover preview'), show(change.after)))),
      ...extra)
  }

  function chapterView({ before, after }) {
    let track = 0
    let page = 0
    const only = el('input', { type: 'checkbox' })
    const summary = el('p', { className: 'em-chapter-summary' })
    const range = el('span', { className: 'em-range' })
    const prev = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Previous' })
    const next = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Next' })
    const caption = el('caption', { className: 'em-sr' })
    const body = el('tbody')
    const picker = before.length > 1
      ? el('select', { className: 'em-track' }, ...before.map((item, index) =>
        el('option', { value: String(index), textContent: `Track ${item.trackNumber} · ${item.filename}` })))
      : undefined
    const heading = picker ? el('label', { className: 'em-track-label' }, el('span', { textContent: 'Track' }), picker)
      : el('span', { className: 'em-track-label', textContent: tracks() > 1 ? `Track ${before[0].trackNumber} · ${before[0].filename}` : '' })

    range.setAttribute('aria-live', 'polite')

    function draw() {
      const was = before[track].chapters
      const will = after[track].chapters
      const indices = Array.from({ length: Math.max(was.length, will.length) }, (_, index) => index)
      const changed = indices.filter((index) => differs(was[index], will[index]))
      const shown = only.checked ? changed : indices
      const pages = Math.max(1, Math.ceil(shown.length / CHAPTER_PAGE))
      page = Math.min(page, pages - 1)
      const start = page * CHAPTER_PAGE
      const slice = shown.slice(start, start + CHAPTER_PAGE)
      summary.textContent = `${plural(was.length, 'chapter')} in file now · ${plural(will.length, 'chapter')} after writing · `
        + plural(changed.length, 'difference')
      range.textContent = slice.length
        ? `${only.checked ? 'Differences' : 'Chapters'} ${start + 1}–${start + slice.length} of ${shown.length}` : 'No differences'
      caption.textContent = `Chapters${tracks() > 1 ? ` in track ${before[track].trackNumber}` : ''} in file now and after writing`
      prev.disabled = page === 0
      next.disabled = page >= pages - 1
      prev.hidden = next.hidden = pages === 1
      const marked = new Set(changed)
      body.replaceChildren(...slice.map((index) => el('tr', { className: marked.has(index) ? 'em-row-diff' : '' },
        el('th', { scope: 'row', textContent: String(index + 1) }),
        chapterCell(was[index], will[index], false), chapterCell(will[index], was[index], true))))
    }

    function turn(step, other) {
      page += step
      draw()
      if (document.activeElement?.disabled) other.focus()
    }

    prev.onclick = () => turn(-1, next)
    next.onclick = () => turn(1, prev)
    only.onchange = () => { page = 0; draw() }
    if (picker) picker.onchange = () => { track = Number(picker.value); page = 0; draw() }
    const view = el('div', { className: 'em-chapters' },
      el('p', { className: 'em-chapter-hint', textContent: tracks() > 1
        ? 'Times are per file. Continuing chapters start at zero in the next track.'
        : 'Check the names and start times before replacing the chapters in this file.' }),
      el('div', { className: 'em-chapter-bar' }, heading,
        el('label', { className: 'em-only' }, only, el('span', { textContent: 'Only differences' }))),
      summary,
      el('div', { className: 'em-pager' }, prev, range, next),
      el('div', { className: 'em-table-wrap' }, el('table', { className: 'em-chapter-table' }, caption,
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', textContent: '#' }),
          el('th', { scope: 'col', textContent: 'In file now' }), el('th', { scope: 'col', textContent: 'Will write' }))),
        body)))
    view.addEventListener('change', (event) => event.stopPropagation())
    draw()
    return view
  }

  function describe() {
    const { audio, filename, format } = preview
    if (!audio) return `${filename} · ${FORMATS[format] ?? 'book'}`
    const formats = audio.formats.map((name) => FORMATS[name] ?? name.toUpperCase()).join(', ')
    return [filename, plural(audio.trackCount, 'track'), formats, size(audio.bytes)].filter(Boolean).join(' · ')
  }

  function guidance() {
    if (!preview.audio) return [
      'New downloads and emails use this edition’s updated file.',
      preview.canRestore
        ? 'The original file is kept. Restoring it leaves the catalog metadata as it is.'
        : 'Enve keeps the original so you can restore it later.',
      'Reading positions, bookmarks, scanned folders and other copies stay unchanged.',
    ]
    const many = tracks() > 1
    return [
      many ? 'Each track keeps its own title.'
        : 'Tags are updated without re-encoding. New downloads use the updated file.',
      preview.canRestore
        ? `The original is kept. Restoring brings back ${many ? 'every track' : 'the file'} and leaves the catalog as it is.`
        : `Enve keeps the original so you can restore ${many ? 'every track' : 'it'} later.`,
      chapterChange()
        ? 'Library chapters, playback positions and other copies stay unchanged.'
        : 'Chapters, listening positions, scanned folders and other copies stay unchanged.',
    ]
  }

  function render(keep) {
    const changes = preview?.changes ?? []
    file.textContent = preview ? describe() : ''
    notes.hidden = !preview
    notes.replaceChildren(...(preview ? guidance() : []).map((text) => el('li', { textContent: text })))
    callout.textContent = (preview?.audio ? preview.audio.chapterNotice : preview?.coverNotice) ?? ''
    callout.hidden = !callout.textContent
    empty.textContent = preview?.audio ? 'No new tags, artwork or chapters to write.'
      : 'The file already matches the catalog. There is nothing to write.'
    empty.hidden = !preview || changes.length > 0 || !callout.hidden
    fieldset.hidden = !changes.length
    list.replaceChildren(...changes.map((change) => row(change, keep)))
    closeConfirm()
    sync()
  }

  async function load(keep, message) {
    current?.abort()
    const request = current = new AbortController()
    const target = book
    preview = undefined
    render()
    say(message ?? 'Loading changes…')
    try {
      const data = await read(await api(path(target), { signal: request.signal }), 'Could not read the file metadata.')
      if (request.signal.aborted) return
      preview = data
      render(keep)
      say(message ?? '')
    } catch (error) {
      if (!request.signal.aborted) say(error.message, true)
    }
  }

  function closeConfirm(focus) {
    if (focus) (confirming === 'restore' ? restoreButton : writeButton).focus()
    confirming = undefined
    confirmBox.hidden = true
    for (const trigger of [restoreButton, writeButton]) trigger.setAttribute('aria-expanded', 'false')
  }

  function openConfirm(mode) {
    confirming = mode
    say('')
    const keys = selected()
    const art = keys.includes('cover') ? artChange() : undefined
    confirmBox.classList.toggle('em-confirm-danger', mode === 'restore' || (Boolean(art) && preview.format === 'cbz'))
    if (mode === 'write') {
      const labels = preview.changes.filter(({ key }) => keys.includes(key)).map(({ label }) => label)
      confirmText.textContent = preview.audio
        ? `Write ${fieldList.format(labels)} to ${preview.filename}${tracks() > 1 ? ` (${plural(tracks(), 'track')})` : ''}? `
          + `Audio is not re-encoded. New downloads get the updated ${tracks() > 1 ? 'files' : 'file'}.`
          + (keys.includes('chapters') ? ` Embedded chapters are replaced in ${plural(chapterChange().affected, 'track')}. `
            + 'The library chapter list, playback and listening positions stay unchanged.' : '')
        : `Write ${fieldList.format(labels)} to ${preview.filename}? New downloads will get the updated file.`
          + (art ? ` ${artNote(art)}` : '')
      confirmButton.className = 'btn btn-primary'
      confirmButton.textContent = preview.audio ? 'Write tags' : 'Write to file'
    } else {
      const original = tracks() > 1 ? `all ${tracks()} original tracks` : 'the original file'
      confirmText.textContent = `Replace ${preview.filename} with ${original}? Catalog metadata stays as it is, `
        + `so the ${preview.audio ? 'tags' : 'file'} will differ from the catalog until you write again.`
        + (preview.audio ? ' The library chapter list, playback and listening positions stay unchanged.'
          : ` Any cover art written to the file is undone${preview.format === 'cbz' ? ' and replaced pages return' : ''}.`)
      confirmButton.className = 'btn admin-source-danger'
      confirmButton.textContent = 'Restore original'
    }
    confirmBox.hidden = false
    restoreButton.setAttribute('aria-expanded', String(mode === 'restore'))
    writeButton.setAttribute('aria-expanded', String(mode === 'write'))
    cancelConfirm.focus()
  }

  async function submit(mode) {
    if (busy()) return
    const target = book
    const { filename, revision, changes, audio } = preview
    const fields = selected()
    const copy = audio?.trackCount > 1 ? 'files' : 'file'
    const done = amount(fields, audio)
    const keep = new Map(changes.map((change) => [change.key, { json: JSON.stringify(change), checked: fields.includes(change.key) }]))
    const job = writing = { bookId: target.id, epoch }
    closeConfirm()
    sync()
    say(mode === 'write' ? `Writing ${done} to ${filename}…` : `Restoring the original ${filename}…`, true)
    let text
    let failed = false
    try {
      const body = mode === 'write' ? { action: 'write', revision, fields } : { action: 'restore', revision }
      const result = await read(await api(path(target), { method: 'POST', ...jsonBody(body) }), 'Could not update the file.')
      text = result.status === 'restored'
        ? `Restored the original ${filename}${audio?.trackCount > 1 ? `, all ${audio.trackCount} tracks` : ''}. Catalog metadata is unchanged.`
        : `Wrote ${done} to ${filename}. New downloads use the updated ${copy}.`
    } catch (error) {
      failed = true
      text = error.name === 'TypeError' ? 'The connection dropped. Check the changes below before trying again.'
        : error.message
    }
    if (job.epoch !== epoch) return
    writing = undefined
    updated(target.id)
    if (dialog.open && book?.id === target.id) await load(failed ? keep : undefined, text)
    else {
      notice = { bookId: target.id, text }
      if (dialog.open) sync()
    }
  }

  closeButton.onclick = () => dialog.close()
  all.onchange = () => {
    for (const input of textBoxes()) input.checked = all.checked
    closeConfirm()
    sync()
  }
  list.onchange = () => {
    closeConfirm()
    say('')
    sync()
  }
  writeButton.onclick = () => confirming === 'write' ? closeConfirm(true) : openConfirm('write')
  restoreButton.onclick = () => confirming === 'restore' ? closeConfirm(true) : openConfirm('restore')
  cancelConfirm.onclick = () => closeConfirm(true)
  confirmButton.onclick = () => submit(confirming)
  confirmBox.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    closeConfirm(true)
  })
  dialog.addEventListener('close', () => {
    current?.abort()
    closeConfirm()
    book = preview = undefined
  })

  return {
    open(target) {
      book = target
      const message = writing?.bookId === target.id ? 'Still writing to the file…'
        : notice?.bookId === target.id ? notice.text : undefined
      if (notice?.bookId === target.id) notice = undefined
      if (!dialog.open) dialog.showModal()
      load(undefined, message)
    },
    close() {
      epoch++
      writing = notice = undefined
      current?.abort()
      dialog.close()
      book = preview = undefined
      render()
      status.textContent = ''
    },
  }
}
