const AUTO_PAGES = 5

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : word.endsWith('h') ? 'es' : 's')
const percent = (value) => Math.round(Math.min(1, Math.max(0, value)) * 100) + '%'

export const canPlace = (item) =>
  item.positionStatus === 'approximate' &&
  ['epub', 'kepub'].includes(String(item.jumpFileFormat ?? '').toLowerCase()) &&
  Boolean(item.text?.trim())

export function readerHref(item) {
  return (
    '#/read/' +
    encodeURIComponent(item.bookId) +
    '/' +
    encodeURIComponent(item.jumpFileId ?? item.bookFileId) +
    '?annotation=' +
    encodeURIComponent(item.id)
  )
}

export function passagePlacement({ apiJson, jsonBody }) {
  let ui, session
  let serial = 0

  function build() {
    const dialog = el('dialog', 'hp-dialog')
    dialog.setAttribute('aria-labelledby', 'hp-title')
    const head = el('header', 'hp-head')
    const title = el('h2', null, 'Find passage')
    title.id = 'hp-title'
    const dismiss = el('button', 'hp-close', '×')
    dismiss.type = 'button'
    dismiss.setAttribute('aria-label', 'Close')
    dismiss.onclick = () => dialog.close()
    head.append(title, dismiss)

    const body = el('div', 'hp-body')
    const lead = el('p', 'hp-lead')
    const quote = el('blockquote', 'hp-quote')
    const saved = el('p', 'hp-saved')
    const status = el('p', 'hp-status')
    status.setAttribute('role', 'status')
    const notes = el('ul', 'hp-notes')
    const choices = el('fieldset', 'hp-choices')
    choices.append(el('legend', 'visually-hidden', 'Matching passages'))
    const options = el('ul', 'hp-options')
    choices.append(options)
    const pages = el('div', 'hp-pages')
    const previous = el('button', 'btn btn-ghost btn-small', 'Previous results')
    previous.type = 'button'
    const more = el('button', 'btn btn-ghost btn-small')
    pages.append(previous, more)
    more.type = 'button'
    const error = el('p', 'hl-error hp-error')
    error.setAttribute('role', 'alert')
    body.append(lead, quote, saved, status, notes, choices, pages, error)

    const foot = el('footer', 'hp-foot')
    const cancel = el('button', 'btn btn-ghost', 'Cancel')
    cancel.type = 'button'
    cancel.onclick = () => dialog.close()
    const attach = el('button', 'btn btn-primary', 'Attach highlight')
    attach.type = 'button'
    foot.append(cancel, attach)

    const done = el('section', 'hp-done')
    done.tabIndex = -1
    done.hidden = true

    dialog.append(head, body, foot, done)
    dialog.addEventListener('close', end)
    document.body.append(dialog)
    return { dialog, body, lead, quote, saved, status, notes, choices, options, pages, previous, more, error, foot, attach, done, dismiss, cancel }
  }

  function end() {
    const s = session
    if (!s) return
    session = null
    s.controller.abort()
    removeEventListener('hashchange', s.onHash)
    s.restoreFocus()
  }

  const open = (s) => session === s && ui.dialog.open
  function alive(s) {
    if (open(s) && s.stale()) close()
    return open(s)
  }

  function close() {
    if (ui?.dialog.open) ui.dialog.close()
  }

  function start(item, { stale, onAttached, onConflict, restoreFocus }) {
    if (session) return
    ui ??= build()
    const s = {
      id: ++serial,
      item,
      stale,
      onAttached,
      onConflict,
      restoreFocus,
      controller: new AbortController(),
      cursor: null,
      history: [],
      done: false,
      busy: false,
      attaching: false,
      candidates: [],
      choice: -1,
      scannedThrough: 0,
      chapterCount: 0,
      skipped: 0,
      ambiguous: 0,
      failed: false,
    }
    s.onHash = () => close()
    session = s

    ui.lead.textContent = item.bookTitle
    ui.quote.textContent = item.text
    const where = []
    if (item.chapterTitle) where.push('Saved in ' + item.chapterTitle)
    const progression = item.locator?.locations?.progression
    if (Number.isFinite(progression)) where.push((where.length ? 'about ' : 'Saved about ') + percent(progression) + ' through')
    ui.saved.textContent = where.join(' · ')
    ui.saved.hidden = !where.length
    ui.options.replaceChildren()
    ui.notes.replaceChildren()
    ui.error.textContent = ''
    ui.done.replaceChildren()
    ui.done.hidden = true
    ui.body.hidden = ui.foot.hidden = false
    ui.previous.onclick = () => search(s, true)
    ui.more.onclick = () => search(s)
    ui.attach.onclick = () => attach(s)
    paint(s)

    addEventListener('hashchange', s.onHash)
    ui.dialog.showModal()
    ui.dialog.scrollTop = 0
    search(s)
  }

  function paint(s) {
    const found = s.candidates.length
    const through = s.chapterCount ? 'chapter ' + s.scannedThrough + ' of ' + s.chapterCount : 'the first chapters'
    ui.dialog.setAttribute('aria-busy', String(s.busy))
    if (s.busy) ui.status.textContent = 'Searching the book…'
    else if (s.failed) ui.status.textContent = ''
    else if (found) ui.status.textContent = plural(found, 'matching passage') + '. Choose the one you highlighted.'
    else if (!s.done) ui.status.textContent = 'Searched through ' + through + '. Keep searching for more matches.'
    else ui.status.textContent = s.history.length > 1 ? 'No further matches.' : 'No exact match found.'

    const notes = []
    if (s.done && !found && !s.failed && s.history.length < 2)
      notes.push('Your quote and note stay in Notebook. The text or formatting may differ in this edition.')
    if (s.skipped) notes.push(plural(s.skipped, 'chapter') + ' could not be searched, so a match there would not appear.')
    if (s.ambiguous)
      notes.push(plural(s.ambiguous, 'match') + ' omitted because the surrounding text could not identify a unique passage.')
    ui.notes.replaceChildren(...notes.map((text) => el('li', null, text)))
    ui.notes.hidden = !notes.length

    ui.choices.hidden = !found
    ui.previous.hidden = s.history.length < 2
    ui.more.hidden = s.done || (s.busy && !found)
    ui.pages.hidden = ui.previous.hidden && ui.more.hidden
    ui.previous.disabled = ui.more.disabled = s.busy || s.attaching
    ui.more.textContent = found ? 'More matches' : 'Keep searching'
    ui.dismiss.disabled = ui.cancel.disabled = s.attaching
    ui.dialog.oncancel = event => { if (s.attaching) event.preventDefault() }
    ui.attach.disabled = s.choice < 0 || s.attaching || s.busy
    ui.attach.textContent = s.attaching ? 'Attaching…' : 'Attach highlight'
    for (const input of ui.options.querySelectorAll('input')) input.disabled = s.attaching || s.busy
  }

  function option(s, candidate, index) {
    const row = el('li', 'hp-option')
    const label = el('label')
    const input = el('input')
    input.type = 'radio'
    input.name = 'hp-pick-' + s.id
    input.value = String(index)
    input.onchange = () => {
      s.choice = index
      ui.error.textContent = ''
      paint(s)
    }
    const text = el('span', 'hp-option-body')
    text.append(el('span', 'hp-where', candidate.chapterTitle || 'Chapter ' + candidate.chapter))
    const position = []
    if (s.chapterCount) position.push('Chapter ' + candidate.chapter + ' of ' + s.chapterCount)
    if (Number.isFinite(candidate.progression)) position.push(percent(candidate.progression) + ' through')
    text.append(el('span', 'hp-position', position.join(' · ')))
    const passage = el('span', 'hp-passage')
    passage.append(
      (candidate.before ? '…' : '') + (candidate.before ?? ''),
      el('mark', null, candidate.highlight),
      (candidate.after ?? '') + (candidate.after ? '…' : ''),
    )
    text.append(passage)
    label.append(input, text)
    row.append(label)
    return row
  }

  async function search(s, previous = false) {
    if (s.busy || !alive(s)) return
    const first = previous ? s.history.at(-2) : s.cursor
    let cursor = first, skipped = 0, ambiguous = 0
    s.busy = true
    s.failed = false
    ui.error.textContent = ''
    paint(s)
    try {
      for (let page = 0; page < AUTO_PAGES; page++) {
        const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : ''
        const result = await apiJson('/annotations/' + encodeURIComponent(s.item.id) + '/passages' + query, {
          signal: s.controller.signal,
        })
        if (!alive(s)) return
        if (result.updatedAt !== s.item.updatedAt) return conflict(s, 'This highlight changed on another device.')
        cursor = result.nextCursor
        skipped += result.skipped
        ambiguous += result.ambiguous
        if (cursor && !result.items.length && page + 1 < AUTO_PAGES) continue
        if (previous) s.history.pop()
        else s.history.push(first)
        s.cursor = cursor
        s.done = !cursor
        s.scannedThrough = result.scannedThrough
        s.chapterCount = result.chapterCount
        s.skipped = skipped
        s.ambiguous = ambiguous
        s.candidates = result.items
        s.choice = -1
        ui.options.replaceChildren(...result.items.map((candidate, i) => option(s, candidate, i)))
        ui.dialog.scrollTop = 0
        break
      }
    } catch (error) {
      if (!alive(s) || error.name === 'AbortError') return
      if (error.status === 404 || error.status === 409) return conflict(s, 'This highlight is no longer available.')
      if (error.status === 403) return conflict(s, 'Access to this book has changed.')
      if (error.status === 422) {
        s.done = true
        s.candidates = []
        s.choice = -1
        ui.options.replaceChildren()
        ui.error.textContent = 'Find passage needs a reflowable EPUB and a quote of up to 4,096 characters.'
        s.failed = true
        return
      }
      s.failed = true
      ui.error.textContent = 'Could not search the book.'
    } finally {
      if (open(s)) {
        s.busy = false
        paint(s)
      }
    }
  }

  async function attach(s) {
    const candidate = s.candidates[s.choice]
    if (!candidate || s.attaching || !alive(s)) return
    s.attaching = true
    ui.error.textContent = ''
    paint(s)
    let updated
    try {
      updated = await apiJson('/annotations/' + encodeURIComponent(s.item.id) + '/reattach', {
        method: 'POST',
        ...jsonBody({
          expectedUpdatedAt: s.item.updatedAt,
          chapter: candidate.chapter,
          start: candidate.start,
          match: candidate.match,
        }),
      })
    } catch (error) {
      if (s.stale()) return
      if (error.status === 403) return conflict(s, 'Access to this book has changed.')
      if (error.status === 409 || error.status === 404)
        return conflict(s, 'This highlight changed, was removed or that passage is already highlighted.')
      if (!open(s)) return
      s.attaching = false
      ui.error.textContent = 'Could not attach the highlight. Your choice is still selected.'
      paint(s)
      return
    }
    if (s.stale()) return
    s.onAttached(updated)
    if (open(s)) success(s, updated, candidate)
  }

  function conflict(s, message) {
    if (open(s)) close()
    s.onConflict(message + ' Notebook reloaded your highlights.')
  }

  function success(s, updated, candidate) {
    s.attaching = false
    ui.dismiss.disabled = false
    ui.body.hidden = ui.foot.hidden = true
    ui.dialog.removeAttribute('aria-busy')
    const where = updated.chapterTitle || candidate.chapterTitle || 'Chapter ' + candidate.chapter
    const reader = el('a', 'btn btn-primary', 'Open in reader')
    reader.href = readerHref({ ...s.item, ...updated })
    reader.onclick = () => close()
    const finish = el('button', 'btn btn-ghost', 'Done')
    finish.type = 'button'
    finish.onclick = () => close()
    const actions = el('div', 'hp-done-actions')
    actions.append(finish, reader)
    ui.done.replaceChildren(
      el('p', 'hp-done-title', 'Highlight attached'),
      el('p', null, 'You can now open this passage in ' + where + '.'),
      actions,
    )
    ui.done.hidden = false
    ui.done.focus()
  }

  return { open: start }
}
