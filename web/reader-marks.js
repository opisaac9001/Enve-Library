const pageStyles = { highlight: 'Highlight', underline: 'Underline', strikethrough: 'Strikethrough', squiggly: 'Squiggly' }

export function mountReaderMarks(
  panel,
  { bookId, fileId, api, apiJson, jsonBody, signal, getLocator, getPage, jump, draw, clearSelection },
) {
  const tools = panel.querySelector('#reader-marks-tools')
  const selectionBar = panel.querySelector('#reader-marks-selection')
  const base = `/books/${bookId}`
  const path = (row) => (row.kind === 'bookmark' ? 'bookmarks' : 'annotations')
  let selection = null
  let rows = []
  let seq = 0
  let dialog = null
  let list = null
  let empty = null
  let dialogStatus = null
  let sayTimer

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text != null) node.textContent = text
    if (tag === 'button') node.type = 'button'
    return node
  }

  function say(message) {
    status.textContent = dialog?.open ? '' : message
    if (dialogStatus) dialogStatus.textContent = dialog.open ? message : ''
    clearTimeout(sayTimer)
    sayTimer = setTimeout(() => {
      status.textContent = ''
      if (dialogStatus) dialogStatus.textContent = ''
    }, 4000)
  }

  const guarded =
    (fn) =>
    async (...args) => {
      try {
        await fn(...args)
      } catch {
        if (!signal.aborted) say('Request failed')
      }
    }

  const bookmarkBtn = el('button', 'btn btn-ghost btn-small marks-btn', 'Bookmark')
  const openBtn = el('button', 'btn btn-ghost btn-small marks-btn', 'Saved marks')
  const status = el('span', 'marks-status')
  status.setAttribute('role', 'status')
  bookmarkBtn.disabled = openBtn.disabled = true
  tools.append(bookmarkBtn, openBtn, status)

  const highlightBtn = el('button', 'btn btn-primary btn-small marks-highlight', 'Save highlight')
  highlightBtn.addEventListener('pointerdown', (event) => event.preventDefault())
  selectionBar.append(highlightBtn)

  async function refresh() {
    const ticket = ++seq
    const [bookmarks, annotations] = await Promise.all([
      apiJson(`${base}/bookmarks?readerFileId=${fileId}`, { signal }),
      getPage && !draw ? [] : apiJson(`${base}/annotations?readerFileId=${fileId}`, { signal }),
    ])
    if (ticket !== seq) return
    rows = [
      ...bookmarks.map((row) => ({ ...row, kind: 'bookmark' })),
      ...annotations.map((row) => ({ ...row, kind: 'annotation' })),
    ].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    draw?.(annotations)
    if (dialog?.open) renderList()
  }

  bookmarkBtn.addEventListener(
    'click',
    guarded(async () => {
      const locator = getLocator?.()
      const page = getPage?.()
      if (!locator && page == null) return say('No reading position yet')
      const position = locator ? { locator } : { page }
      const pct = Math.round((locator?.locations?.totalProgression ?? 0) * 100)
      const title = getPage ? 'Page ' + (page + 1) : locator.title || `At ${pct}%`
      await apiJson(`${base}/bookmarks`, {
        method: 'POST',
        signal,
        ...jsonBody({ title, bookFileId: Number(fileId), ...position }),
      })
      say('Bookmark saved')
      await refresh()
    }),
  )

  highlightBtn.addEventListener(
    'click',
    guarded(async () => {
      const locator = selection
      if (!locator) return
      await apiJson(`${base}/annotations`, {
        method: 'POST',
        signal,
        ...jsonBody({
          text: locator.text.highlight,
          color: '#F5921A',
          style: 'highlight',
          chapterTitle: locator.title || undefined,
          bookFileId: Number(fileId),
          locator,
        }),
      })
      setSelection(null)
      clearSelection()
      say('Highlight saved')
      await refresh()
    }),
  )

  openBtn.addEventListener('click', () => {
    ensureDialog()
    renderList()
    dialog.showModal()
    guarded(refresh)()
  })

  function ensureDialog() {
    if (dialog) return
    dialog = el('dialog', 'reader-marks-dialog')
    dialog.setAttribute('aria-label', 'Saved marks')
    const head = el('div', 'marks-head')
    const close = el('button', 'marks-close', '×')
    close.setAttribute('aria-label', 'Close saved marks')
    close.addEventListener('click', () => dialog.close())
    head.append(el('h2', null, 'Saved marks'), close)
    empty = el(
      'p',
      'marks-empty',
      !getPage
        ? 'Bookmarks and highlights you save will appear here.'
        : draw
          ? 'Bookmarks you save and imported PDF annotations will appear here.'
          : 'Bookmarks you save will appear here.',
    )
    list = el('ul', 'marks-list')
    dialogStatus = el('p', 'marks-dialog-status')
    dialogStatus.setAttribute('role', 'status')
    dialog.append(head, empty, list, dialogStatus)
    panel.append(dialog)
  }

  function renderList() {
    empty.hidden = rows.length > 0
    list.replaceChildren(...rows.map(markItem))
  }

  function markItem(row) {
    const bookmark = row.kind === 'bookmark'
    const pageMark = !bookmark && Number.isInteger(row.page)
    const item = el('li', 'marks-item')
    const label = bookmark
      ? 'Bookmark'
      : pageMark && Array.isArray(row.geometry?.strokes)
        ? 'Ink'
        : (pageMark && pageStyles[row.style]) || 'Highlight'
    const source = { kobo: 'Kobo', koreader: 'KOReader' }[row.origin]
    const kind = el('span', `marks-kind marks-kind-${row.kind}`, source ? label + ' · ' + source : label)
    if (pageMark) {
      const swatch = el('span', 'marks-swatch')
      swatch.style.backgroundColor = row.color || ''
      kind.prepend(swatch)
    }
    item.append(kind)
    item.append(
      el(
        'p',
        bookmark || (pageMark && !row.text) ? 'marks-text' : 'marks-text marks-quote',
        bookmark ? row.title || 'Bookmark' : row.text || (pageMark ? label + ' on page ' + (row.page + 1) : ''),
      ),
    )
    const meta = [pageMark && !row.text?.endsWith('on page ' + (row.page + 1)) && 'Page ' + (row.page + 1), row.chapterTitle].filter(Boolean).join(' · ')
    if (meta) item.append(el('p', 'marks-meta', meta))
    if (row.note) item.append(el('p', 'marks-note', row.note))
    const go = el('button', 'btn btn-ghost btn-small', 'Go')
    go.addEventListener(
      'click',
      guarded(async () => {
        if (await jump(row)) dialog.close()
        else say('Could not open that location')
      }),
    )
    const noteBtn = el('button', 'btn btn-ghost btn-small', row.note ? 'Edit note' : 'Add note')
    noteBtn.addEventListener('click', () => toggleNoteEditor(item, row))
    const del = el('button', 'btn btn-ghost btn-small marks-delete', bookmark ? 'Delete' : 'Move to trash')
    del.addEventListener(
      'click',
      guarded(async () => {
        const message = bookmark
          ? 'Delete this bookmark?'
          : `Move this ${pageMark ? 'annotation' : 'highlight'} to Notebook trash?`
        if (!confirm(message)) return
        const res = await api(`${base}/${path(row)}/${row.id}`, { method: 'DELETE', signal })
        if (!res.ok) throw new Error(`delete failed (${res.status})`)
        await refresh()
      }),
    )
    const actions = el('div', 'marks-actions')
    if (row.locator?.href || row.page != null) actions.append(go)
    actions.append(noteBtn, del)
    item.append(actions)
    return item
  }

  function toggleNoteEditor(item, row) {
    const open = item.querySelector('.marks-note-form')
    if (open) return open.remove()
    const form = el('form', 'marks-note-form')
    const label = el('label', null, 'Private note')
    const area = document.createElement('textarea')
    area.maxLength = 4000
    area.rows = 3
    area.value = row.note || ''
    label.append(area)
    const save = el('button', 'btn btn-primary btn-small', 'Save note')
    save.type = 'submit'
    form.append(label, save)
    form.addEventListener(
      'submit',
      guarded(async (event) => {
        event.preventDefault()
        const response = await api(`${base}/${path(row)}/${row.id}`, {
          method: 'PATCH',
          signal,
          ...jsonBody({ note: area.value, expectedUpdatedAt: row.updatedAt }),
        })
        if (response.status === 409) return say('This mark changed elsewhere. Copy your draft and reopen Saved marks.')
        if (!response.ok) return say('Could not save the note.')
        await refresh()
      }),
    )
    item.append(form)
    area.focus()
  }

  function setSelection(locator) {
    selection = locator?.text?.highlight ? locator : null
    selectionBar.hidden = !selection
  }

  function clear() {
    seq++
    clearTimeout(sayTimer)
    dialog?.close()
    dialog?.remove()
    dialog = null
    dialogStatus = null
    selectionBar.hidden = true
    rows = []
    selection = null
    tools.replaceChildren()
    selectionBar.replaceChildren()
  }

  return {
    load: guarded(async () => {
      bookmarkBtn.disabled = openBtn.disabled = false
      await refresh()
    }),
    setSelection,
    refresh: guarded(refresh),
    clear,
    onNavigate: () => setSelection(null),
  }
}
