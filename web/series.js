const maxSelected = 50
const formats = [['', 'All formats'], ['EPUB', 'EPUB'], ['AUDIOBOOK', 'Audiobooks'], ['PDF', 'PDF'], ['CBX', 'Comics']]

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function field(text, control, className = 'series-field') {
  return element('label', { className }, element('span', { textContent: text }), control)
}

function named(tag, { name, label }, props) {
  const node = element(tag, props, name)
  if (label) node.append(' ', element('span', { className: 'series-label', textContent: label }))
  return node
}

function fullName({ name, label }) {
  return label ? name + ' · ' + label : name
}

function spans(numbers) {
  const parts = []
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i]
    while (numbers[i + 1] === numbers[i] + 1) i++
    parts.push(start === numbers[i] ? String(start) : start + '–' + numbers[i])
  }
  return parts
}

function coverage({ owned, total, bookCount }) {
  const books = bookCount + (bookCount === 1 ? ' book' : ' books')
  return (total == null ? owned + ' numbered · total unknown' : owned + ' of ' + total + ' volumes') + ' · ' + books
}

function meter({ owned, total }) {
  if (total == null) return ''
  const bar = element('span', { className: 'series-meter' }, element('span'))
  bar.style.setProperty('--fill', Math.min(100, (owned / total) * 100) + '%')
  bar.setAttribute('aria-hidden', 'true')
  return bar
}

function badges({ missing, total, uncertain }) {
  const list = element('span', { className: 'series-badges' })
  const badge = (kind, text) => list.append(element('span', { className: 'series-badge is-' + kind, textContent: text }))
  if (missing.length) badge('gaps', missing.length + ' missing')
  else if (uncertain) badge('uncertain', 'Numbering unclear')
  else if (total != null) badge('complete', 'Complete')
  else badge('open', 'No gaps · total unknown')
  if (uncertain && missing.length) badge('uncertain', 'Numbering unclear')
  return list
}

function editionCount(count) {
  return count + (count === 1 ? ' edition' : ' editions')
}

export function seriesBrowser({ $, apiJson, jsonBody, state, saveShelf, mountCover, requestBook, shareFeed }) {
  const trigger = $('#series-open')
  let ui
  let owner
  let libraries
  let timer
  let active
  let origin
  let listPage = 0
  let detail
  let assigning

  const canRequest = () => state.user?.canRequestBooks

  function cover(id, title) {
    const fallback = element('span', { className: 'cover-fallback' })
    fallback.setAttribute('aria-hidden', 'true')
    const node = element('span', { className: 'cover' }, element('img', { alt: '', loading: 'lazy' }), fallback)
    mountCover(node, id, title)
    return node
  }

  function pane(tag, className, failure, label) {
    const list = element(tag, { className })
    const message = element('p', { className: 'series-message' })
    message.setAttribute('role', 'status')
    const retry = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Try again', hidden: true })
    const prev = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Previous' })
    const next = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Next' })
    const page = element('span')
    const pager = element('nav', { className: 'series-pager', hidden: true }, prev, page, next)
    pager.setAttribute('aria-label', label)
    const node = element('div', { className: 'series-feed' }, list, element('div', { className: 'series-state' }, message, retry), pager)
    return { list, message, retry, prev, next, page, pager, node, failure, controller: null }
  }

  function feed(view, path, render) {
    view.controller?.abort()
    const controller = (view.controller = new AbortController())
    const account = state.user
    const current = () => ui?.dialog.open && view.controller === controller && !controller.signal.aborted && state.user === account
    view.retry.hidden = true
    view.list.inert = true
    view.prev.disabled = view.next.disabled = true
    view.list.setAttribute('aria-busy', 'true')
    view.message.textContent = 'Loading…'
    apiJson(path, { signal: controller.signal }).then(
      (data) => {
        if (!current()) return
        view.list.removeAttribute('aria-busy')
        view.message.textContent = ''
        view.list.inert = false
        render(data)
        view.prev.disabled = data.page === 0
        view.next.disabled = !data.hasMore
        view.page.textContent = 'Page ' + (data.page + 1)
        view.pager.hidden = data.page === 0 && !data.hasMore
      },
      (error) => {
        if (!current()) return
        view.list.removeAttribute('aria-busy')
        view.list.replaceChildren()
        view.pager.hidden = true
        view.message.textContent = error.status === 413 ? 'Narrow your search or choose a library or format.'
          : error.status === 409 ? 'The series changed while loading. Try again.' : view.failure
        view.retry.hidden = false
        view.retry.onclick = () => feed(view, path, render)
      },
    )
  }

  function scopeText() {
    const library = ui.library.value ? ui.library.selectedOptions[0].text : 'all accessible libraries'
    const format = ui.format.value ? ui.format.selectedOptions[0].text + ' only' : 'all formats'
    return library + ' · ' + format
  }

  function scoped(values) {
    const query = new URLSearchParams(values)
    if (ui.library.value) query.set('library', ui.library.value)
    if (ui.format.value) query.set('format', ui.format.value)
    return query
  }

  function seriesItem(summary) {
    const parts = spans(summary.missing)
    const missing = parts.length
      ? element('span', { className: 'series-missing', textContent: 'Missing ' + parts.slice(0, 5).join(', ') + (parts.length > 5 ? ', …' : '') })
      : ''
    const text = element('span', { className: 'series-item-text' },
      named('strong', summary),
      element('span', { className: 'series-coverage', textContent: coverage(summary) }),
      meter(summary), badges(summary), missing)
    const button = element('button', { type: 'button', className: 'series-item' }, cover(summary.coverId, fullName(summary)), text)
    button.onclick = () => openSeries(summary, button)
    return element('li', {}, button)
  }

  function loadList(page) {
    clearTimeout(timer)
    listPage = page
    const search = ui.search.value.trim()
    const query = scoped({ page })
    if (search) query.set('search', search)
    if (ui.gaps.checked) query.set('gaps', '1')
    ui.scope.textContent = (ui.gaps.checked ? 'Series with gaps' : 'All series') + ' in ' + scopeText()
      + (search ? ' · matching “' + search + '”' : '')
    ui.results.prev.onclick = () => { ui.body.scrollTop = 0; loadList(page - 1) }
    ui.results.next.onclick = () => { ui.body.scrollTop = 0; loadList(page + 1) }
    feed(ui.results, '/books/series?' + query, (data) => {
      ui.results.list.replaceChildren(...data.items.map(seriesItem))
      if (!data.items.length) ui.results.message.textContent = data.hasMore
        ? 'Nothing on this page matches. Choose Next to keep looking.'
        : data.page ? 'No matches on this page.' : ui.gaps.checked ? 'No series with gaps in this scope.' : 'No series found in this scope.'
    })
  }

  function renderHead(summary) {
    const parts = spans(summary.missing)
    const notes = []
    if (parts.length) notes.push(element('p', { className: 'series-missing', textContent: 'Missing ' + parts.slice(0, 15).join(', ') + (parts.length > 15 ? ', …' : '') }))
    if (summary.uncertain) notes.push(element('p', { className: 'series-note', textContent: 'Numbering is incomplete or conflicting, so missing numbers are a best guess.' }))
    else if (summary.total == null) notes.push(element('p', { className: 'series-note', textContent: 'No trusted series total, so only gaps between owned volumes are listed.' }))
    const libraryId = Number(ui.library.value)
    const save = element('button', {
      type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Save smart shelf',
      hidden: !state.user?.standalone || !detail.items,
    })
    save.onclick = () => saveShelf(fullName(summary), {
      facets: { series: summary.name },
      seriesGroup: { label: summary.label ?? '', ...(libraryId && { libraryId }) },
      ...(ui.format.value && { format: ui.format.value }),
    })
    const share = element('button', {
      type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Share series audio',
    })
    share.hidden = !state.user?.canHostFeeds || !libraryId
    share.onclick = () => shareFeed({ kind: 'series', series: summary.name, seriesLabel: summary.label, libraryId, title: fullName(summary) })
    ui.separate.hidden = !detail.canAssign || !detail.items.some(row => row.editions.length)
    ui.head.replaceChildren(
      cover(summary.coverId, fullName(summary)),
      element('div', { className: 'series-head-text' },
        named('h3', summary, { id: 'series-detail-title' }),
        element('p', { className: 'series-coverage', textContent: coverage(summary) }),
        meter(summary), badges(summary), ...notes,
        element('div', { className: 'series-actions' }, save, share, ui.separate)))
  }

  function edition(book) {
    const facts = [book.formats.join(' · ').toUpperCase(), book.libraryName].filter(Boolean).join(' · ')
    const text = element('span', { className: 'series-edition-text' },
      element('strong', { textContent: book.title }),
      element('small', { textContent: facts }),
      element('small', { textContent: book.authors.join(', ') }))
    if (assigning) {
      const box = element('input', { type: 'checkbox', checked: assigning.selected.has(book.id) })
      box.onchange = () => {
        if (box.checked) assigning.selected.add(book.id)
        else assigning.selected.delete(book.id)
        updateCount()
      }
      return element('label', { className: 'series-edition is-pick' }, box, cover(book.id, book.title), text)
    }
    const link = element('a', { className: 'series-edition', href: '#/book/' + book.id }, cover(book.id, book.title), text)
    link.onclick = () => ui.dialog.close()
    return link
  }

  function volume({ number, editions }) {
    const { name } = detail
    const extra = !Number.isInteger(number) || number < 1
    const row = element('li', { className: 'series-volume' + (editions.length ? '' : ' is-gap') + (extra ? ' is-extra' : '') })
    const tag = element('span', { className: 'series-number' }, number == null ? '—' : '#' + number)
    if (extra) tag.append(element('small', { textContent: number == null ? 'No number' : 'Extra' }))
    const body = element('div', { className: 'series-editions' })
    if (editions.length) body.append(...editions.map(edition))
    else {
      body.append(element('span', { className: 'series-gap', textContent: 'Missing' }))
      if (canRequest() && number != null && !assigning) {
        const ask = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Find in requests' })
        ask.setAttribute('aria-label', 'Find ' + name + ' ' + number + ' in book requests')
        ask.onclick = () => {
          ui.dialog.close()
          const suffix = ' ' + number
          const kind = ui.format.value === 'AUDIOBOOK' ? 'audiobook' : ui.format.value ? 'ebook' : ''
          requestBook(name.slice(0, 160 - suffix.length) + suffix, kind)
        }
        body.append(ask)
      }
    }
    row.append(tag, body)
    return row
  }

  function renderVolumes() {
    ui.volumes.list.replaceChildren(...detail.items.map(volume))
    if (assigning) updateCount()
  }

  function loadVolumes(page) {
    ui.head.querySelector('.series-actions')?.replaceChildren()
    const query = scoped({ series: active.name, page })
    if (active.label) query.set('label', active.label)
    ui.volumes.prev.onclick = () => { ui.body.scrollTop = 0; loadVolumes(page - 1) }
    ui.volumes.next.onclick = () => { ui.body.scrollTop = 0; loadVolumes(page + 1) }
    feed(ui.volumes, '/books/series/volumes?' + query, (data) => {
      detail = { ...active, page, query: String(query), items: data.items, canAssign: data.canAssign === true, revision: data.revision }
      renderHead(data.summary)
      renderVolumes()
      if (!data.items.length) ui.volumes.message.textContent = 'No volumes in this scope.'
    })
  }

  function updateCount() {
    const { selected, step } = assigning
    ui.assign.count.textContent = selected.size + ' selected · up to ' + maxSelected
    for (const box of ui.volumes.list.querySelectorAll('.is-pick input')) {
      box.disabled = step !== 'edit' || (!box.checked && selected.size >= maxSelected)
    }
  }

  function setStep(step) {
    const form = ui.assign
    assigning.step = step
    form.label.readOnly = step !== 'edit'
    form.back.hidden = step === 'edit'
    form.review.hidden = step === 'edit'
    form.submit.textContent = step === 'edit' ? 'Review' : step === 'busy' ? 'Applying…' : 'Apply'
    form.submit.disabled = form.back.disabled = form.cancel.disabled = step === 'busy'
    form.error.textContent = ''
    updateCount()
  }

  function startAssign() {
    ui.notice.textContent = ''
    assigning = { selected: new Set(), step: 'edit', controller: null }
    ui.assign.node.reset()
    ui.assign.node.hidden = false
    ui.separate.hidden = true
    ui.detailPane.classList.add('is-assigning')
    renderVolumes()
    setStep('edit')
    ui.assign.label.focus()
  }

  function stopAssign(focus) {
    if (!assigning) return
    assigning.controller?.abort()
    assigning = null
    ui.assign.node.hidden = true
    ui.detailPane.classList.remove('is-assigning')
    if (detail.items) renderVolumes()
    ui.separate.hidden = !detail.canAssign
    if (focus) ui.separate.focus()
  }

  function review() {
    const count = assigning.selected.size
    if (!count) {
      ui.assign.error.textContent = 'Select at least one edition.'
      return
    }
    const label = ui.assign.label.value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
    if (label.length > 60 || label.toLowerCase() === (detail.label ?? '').toLowerCase()) {
      ui.assign.error.textContent = 'Choose a different label of up to 60 characters.'
      ui.assign.label.focus()
      return
    }
    ui.assign.label.value = label
    setStep('review')
    ui.assign.review.textContent = 'Move ' + editionCount(count) + ' to '
      + (label ? '“' + fullName({ name: detail.name, label }) + '”.' : 'the original “' + detail.name + '” series.')
    ui.assign.submit.focus()
    ui.assign.node.scrollIntoView({ block: 'nearest' })
  }

  function apply() {
    const controller = (assigning.controller = new AbortController())
    const account = state.user
    const live = () => ui?.dialog.open && assigning?.controller === controller && !controller.signal.aborted && state.user === account
    const body = { revision: detail.revision, bookIds: [...assigning.selected], label: ui.assign.label.value.trim() }
    setStep('busy')
    apiJson('/books/series/assign?' + detail.query, { method: 'POST', ...jsonBody(body), signal: controller.signal }).then(
      (result) => {
        if (!live()) return
        showList()
        ui.body.scrollTop = 0
        ui.notice.textContent = 'Moved ' + editionCount(result.updated) + ' to “' + fullName(result) + '”.'
        loadList(listPage)
      },
      (error) => {
        if (!live()) return
        if (![403, 404, 409].includes(error.status)) {
          setStep('review')
          ui.assign.error.textContent = 'Could not separate these editions. Try again.'
          ui.assign.submit.focus()
          return
        }
        ui.body.scrollTop = 0
        ui.notice.textContent = 'This series changed. Showing the latest version.'
        if (error.status !== 409) {
          showList()
          loadList(listPage)
        } else {
          stopAssign(false)
          ui.back.focus()
          loadVolumes(detail.page)
        }
      },
    )
  }

  function openSeries(summary, button) {
    clearTimeout(timer)
    ui.notice.textContent = ''
    origin = { button, scroll: ui.body.scrollTop }
    active = { name: summary.name, label: summary.label }
    detail = { ...active, canAssign: false }
    ui.listPane.hidden = true
    ui.detailPane.hidden = false
    ui.volumes.list.replaceChildren()
    ui.volumes.pager.hidden = true
    ui.detailScope.textContent = 'Volumes in ' + scopeText()
    renderHead(summary)
    ui.body.scrollTop = 0
    ui.back.focus()
    loadVolumes(0)
  }

  function showList() {
    stopAssign(false)
    ui.volumes.controller?.abort()
    ui.detailPane.hidden = true
    ui.listPane.hidden = false
    ui.body.scrollTop = origin.scroll
    if (origin.button.isConnected) origin.button.focus()
    else ui.search.focus()
  }

  function buildAssign() {
    const label = element('input', { type: 'text', maxLength: 60, autocomplete: 'off', placeholder: 'e.g. Graphic novels' })
    const count = element('p', { className: 'series-assign-count' })
    count.setAttribute('aria-live', 'polite')
    const review = element('p', { className: 'series-assign-review', hidden: true })
    review.setAttribute('role', 'status')
    const error = element('p', { className: 'series-missing' })
    error.setAttribute('role', 'alert')
    const cancel = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Cancel' })
    const back = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Back', hidden: true })
    const submit = element('button', { type: 'submit', className: 'btn btn-small btn-primary', textContent: 'Review' })
    const node = element('form', { className: 'series-assign', hidden: true },
      element('h4', { id: 'series-assign-title', textContent: 'Separate series' }),
      element('p', { className: 'series-note', textContent: 'Select editions on this page and give them a label. Every reader who can see these books will see the label, and series audio feeds may gain or lose them. Leave the label empty to return editions to the original series.' }),
      field('Label', label), count, review, error,
      element('div', { className: 'series-actions' }, cancel, back, submit))
    node.setAttribute('aria-labelledby', 'series-assign-title')
    return { node, label, count, review, error, cancel, back, submit }
  }

  function build() {
    const search = element('input', { type: 'search', maxLength: 100, autocomplete: 'off' })
    const library = element('select')
    const format = element('select', {}, ...formats.map(([value, text]) => new Option(text, value)))
    const gaps = element('input', { type: 'checkbox' })
    const libraryField = field('Library', library)
    const form = element('form', { className: 'series-controls' },
      field('Search series', search, 'series-field series-search'), libraryField, field('Format', format),
      element('label', { className: 'series-toggle' }, gaps, element('span', { textContent: 'Only series with gaps' })))
    form.setAttribute('role', 'search')
    const scope = element('p', { className: 'series-scope' })
    const results = pane('ul', 'series-results', 'Could not load series.', 'Series pages')
    const volumes = pane('ol', 'series-volumes', 'Could not load volumes.', 'Volume pages')
    const listPane = element('section', { className: 'series-pane' }, form, scope, results.node)
    listPane.setAttribute('aria-label', 'Series results')
    const arrow = element('span', { textContent: '←' })
    arrow.setAttribute('aria-hidden', 'true')
    const back = element('button', { type: 'button', className: 'btn btn-small btn-ghost series-back' }, arrow, 'Series results')
    const head = element('div', { className: 'series-detail-head' })
    const detailScope = element('p', { className: 'series-scope' })
    const separate = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Separate series', hidden: true })
    const assign = buildAssign()
    const detailPane = element('section', { className: 'series-pane', hidden: true }, back, head, assign.node, detailScope, volumes.node)
    detailPane.setAttribute('aria-labelledby', 'series-detail-title')
    const close = element('button', { type: 'button', className: 'btn-icon series-close', textContent: '×' })
    close.setAttribute('aria-label', 'Close series')
    const notice = element('p', { className: 'series-notice' })
    notice.setAttribute('role', 'status')
    const body = element('div', { className: 'series-body' }, notice, listPane, detailPane)
    const dialog = element('dialog', { className: 'series-dialog' },
      element('header', { className: 'series-top' }, element('h2', { id: 'series-title', textContent: 'Series' }), close), body)
    dialog.setAttribute('aria-labelledby', 'series-title')
    document.body.append(dialog)

    form.onsubmit = (event) => {
      event.preventDefault()
      clearTimeout(timer)
      loadList(0)
    }
    search.oninput = () => {
      clearTimeout(timer)
      timer = setTimeout(() => loadList(0), 300)
    }
    library.onchange = format.onchange = gaps.onchange = () => loadList(0)
    close.onclick = () => dialog.close()
    back.onclick = () => { if (assigning?.step !== 'busy') showList() }
    separate.onclick = startAssign
    assign.cancel.onclick = () => stopAssign(true)
    assign.back.onclick = () => {
      setStep('edit')
      assign.label.focus()
    }
    assign.node.onsubmit = (event) => {
      event.preventDefault()
      if (assigning?.step === 'edit') review()
      else if (assigning?.step === 'review') apply()
    }
    dialog.addEventListener('cancel', (event) => {
      if (detailPane.hidden) return
      event.preventDefault()
      if (assigning?.step === 'busy') return
      if (assigning) stopAssign(true)
      else showList()
    })
    dialog.addEventListener('close', () => {
      if (dialog.open || ui?.dialog !== dialog) return
      stopAssign(false)
      clearTimeout(timer)
      libraries?.abort()
      results.controller?.abort()
      volumes.controller?.abort()
    })
    return { dialog, body, notice, form, search, library, format, gaps, scope, results, volumes, listPane, detailPane, back, head, detailScope, separate, assign }
  }

  trigger.onclick = () => {
    ui ??= build()
    if (owner !== state.user) {
      ui.form.reset()
      ui.results.list.replaceChildren()
      owner = state.user
    }
    const folder = /^\d+$/.test(String(state.library.folder ?? '')) ? String(state.library.folder) : ''
    ui.search.placeholder = state.user.standalone ? 'Series name or label' : 'Series name'
    const heading = $('#library-heading').textContent.trim()
    const all = new Option('All libraries', '')
    ui.library.replaceChildren(all)
    if (folder) ui.library.append(new Option(heading || 'Library ' + folder, folder))
    ui.library.value = folder
    libraries?.abort()
    const controller = (libraries = new AbortController())
    apiJson('/libraries', { signal: controller.signal }).then(rows => {
      if (!ui?.dialog.open || controller.signal.aborted || owner !== state.user) return
      const selected = ui.library.value
      if (selected && !rows.some(row => String(row.id) === selected)) return
      ui.library.replaceChildren(all, ...rows.map(row => new Option(row.name, row.id)))
      ui.library.value = selected
    }).catch(() => {})
    ui.notice.textContent = ''
    ui.detailPane.hidden = true
    ui.listPane.hidden = false
    ui.dialog.showModal()
    ui.body.scrollTop = 0
    ui.search.focus()
    loadList(0)
  }

  return {
    close() {
      clearTimeout(timer)
      libraries?.abort()
      ui?.results.controller?.abort()
      ui?.volumes.controller?.abort()
      ui?.dialog.close()
      if (ui && !state.user) {
        ui.dialog.remove()
        ui = owner = origin = active = detail = assigning = null
      }
    },
  }
}
