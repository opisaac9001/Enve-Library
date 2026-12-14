const PAGE_SIZE = 24
const LABEL_MAX = 60
const formatNames = { AUDIOBOOK: 'Audiobook', EPUB: 'EPUB', PDF: 'PDF', CBX: 'Comic' }

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function field(text, control, className = 'people-field') {
  return element('label', { className }, element('span', { textContent: text }), control)
}

function count(n, one, many) {
  return n.toLocaleString() + ' ' + (n === 1 ? one : many)
}

function initial(name) {
  return (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase()
}

function monogram(name, className) {
  const node = element('span', { className, textContent: initial(name) })
  node.setAttribute('aria-hidden', 'true')
  return node
}

function displayName(name, label) {
  return label ? name + ' · ' + label : name
}

export function contributorBrowser({ apiJson, jsonBody, state, mountCover, saveShelf, onChanged }) {
  let ui
  let owner
  let timer
  let origin
  let profile
  let bookId = ''
  let listPage = 0
  let roleNames = {}
  let selecting = false
  let confirming = false
  let saving = null
  const selected = new Map()

  const roleText = (key) => roleNames[key]?.replace(/s$/, '') ?? key

  function cover(book) {
    const fallback = element('span', { className: 'cover-fallback' })
    fallback.setAttribute('aria-hidden', 'true')
    const node = element('span', { className: 'cover' }, element('img', { alt: '', loading: 'lazy' }), fallback)
    mountCover(node, book.id, book.title, book.format === 'AUDIOBOOK', book.hasCover)
    return node
  }

  function roleChips(keys) {
    return element('span', { className: 'people-roles' },
      ...keys.map((key) => element('span', { className: 'people-role', textContent: roleText(key) })))
  }

  function pane(tag, className, failure, label) {
    const list = element(tag, { className })
    const message = element('p', { className: 'people-message' })
    message.setAttribute('role', 'status')
    const retry = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Try again', hidden: true })
    const prev = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Previous' })
    const next = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Next' })
    const page = element('span')
    const pager = element('nav', { className: 'people-pager', hidden: true }, prev, page, next)
    pager.setAttribute('aria-label', label)
    const node = element('div', { className: 'people-feed' }, list, element('div', { className: 'people-state' }, message, retry), pager)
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
        const pages = Math.max(1, data.pages)
        view.prev.disabled = data.page <= 0
        view.next.disabled = data.page >= pages - 1
        view.page.textContent = 'Page ' + (data.page + 1) + ' of ' + pages
        view.pager.hidden = pages <= 1
        render(data)
      },
      (error) => {
        if (!current()) return
        view.list.removeAttribute('aria-busy')
        view.list.replaceChildren()
        view.pager.hidden = true
        view.message.textContent = error.status === 404 ? 'This selection is no longer available.' : view.failure
        view.retry.hidden = false
        view.retry.onclick = () => feed(view, path, render)
      },
    )
  }

  function fillSelect(select, all, rows) {
    const key = JSON.stringify(rows)
    if (select.dataset.rows === key) return
    const value = select.value
    const options = rows.map(([id, text]) => new Option(text, id))
    if (value && !rows.some(([id]) => id === value)) options.unshift(new Option(select.selectedOptions[0]?.text ?? value, value))
    select.replaceChildren(new Option(all, ''), ...options)
    select.value = value
    select.dataset.rows = key
  }

  function scopeText() {
    const library = ui.library.value ? ui.library.selectedOptions[0].text : 'All libraries'
    const role = ui.role.value ? ui.role.selectedOptions[0].text : 'All roles'
    return library + ' · ' + role
  }

  function scoped(page) {
    const query = new URLSearchParams({ page, size: PAGE_SIZE })
    if (ui.library.value) query.set('libraryId', ui.library.value)
    if (ui.role.value) query.set('role', ui.role.value)
    return query
  }

  function personItem(person) {
    const example = person.example
    const art = element('span', { className: 'people-art' }, cover(example), monogram(person.name, 'people-initial'))
    const text = element('span', { className: 'people-item-text' },
      element('strong', { className: 'people-name', textContent: person.name }),
      person.label ? element('span', { className: 'people-label', textContent: person.label }) : '',
      roleChips(person.roles),
      element('span', { className: 'people-count', textContent: count(person.count, 'work', 'works') }),
      element('span', { className: 'people-example', textContent: 'Includes ' + example.title }))
    const button = element('button', { type: 'button', className: 'people-item' }, art, text)
    button.onclick = () => openProfile(person, button)
    return element('li', {}, button)
  }

  function loadList(page) {
    clearTimeout(timer)
    listPage = page
    const search = ui.search.value.trim()
    const query = scoped(page)
    if (search) query.set('q', search)
    if (bookId) query.set('bookId', bookId)
    ui.bookScope.hidden = !bookId
    ui.results.prev.onclick = () => { ui.body.scrollTop = 0; loadList(listPage - 1) }
    ui.results.next.onclick = () => { ui.body.scrollTop = 0; loadList(listPage + 1) }
    feed(ui.results, '/enve/contributors?' + query, (data) => {
      listPage = data.page
      roleNames = data.roles
      fillSelect(ui.role, 'All roles', Object.entries(data.roles))
      fillSelect(ui.library, 'All libraries', data.libraries.map((row) => [String(row.id), row.name]))
      ui.total.textContent = count(data.total, 'person', 'people')
      ui.scope.textContent = scopeText() + (search ? ' · matching “' + search + '”' : '')
      ui.results.list.replaceChildren(...data.items.map(personItem))
      if (!data.items.length) ui.results.message.textContent = bookId ? 'No matching credits on this book.'
        : search ? 'No people match “' + search + '”.' : 'No matching credits. Try a different library or role.'
    })
  }

  function refilter() {
    hideNotice()
    loadList(0)
  }

  function showNotice(result) {
    const name = displayName(result.name, result.label)
    const credits = count(result.updated, 'credit', 'credits')
    ui.noticeText.textContent = result.label ? 'Separated ' + credits + ' to “' + name + '”.' : 'Returned ' + credits + ' to “' + name + '”.'
    ui.noticeOpen.onclick = () => openProfile(result, ui.noticeOpen)
    ui.noticeOpen.setAttribute('aria-label', 'View ' + name)
    ui.notice.hidden = false
  }

  function hideNotice() {
    ui.notice.hidden = true
    ui.noticeText.textContent = ''
  }

  function renderHead() {
    const name = profile.name
    ui.headInitial.textContent = initial(name)
    ui.headName.textContent = name
    ui.headLabel.textContent = profile.label
    ui.headLabel.hidden = !profile.label
    ui.headCount.textContent = profile.total == null ? scopeText() : count(profile.total, 'work', 'works') + ' · ' + scopeText()
    ui.save.hidden = selecting || !profile.items.length
    ui.separate.hidden = !profile.canAssign || selecting || !profile.items.length
  }

  function workText(book, ...extra) {
    const detail = [formatNames[book.format] ?? book.format, book.libraryName].filter(Boolean).join(' · ')
    return element('span', { className: 'people-work-text' },
      element('strong', { textContent: book.title }),
      element('small', { textContent: detail }), ...extra)
  }

  function work(book) {
    const link = element('a', { className: 'people-work', href: '#/book/' + encodeURIComponent(book.id) },
      cover(book), workText(book, roleChips(book.roles)))
    link.onclick = () => ui.dialog.close()
    return element('li', {}, link)
  }

  function pickable(book) {
    const boxes = book.roles.map((role) => {
      const key = book.id + '\u0000' + role
      const box = element('input', { type: 'checkbox', checked: selected.has(key) })
      box.onchange = () => {
        if (box.checked) selected.set(key, { bookId: book.id, role })
        else selected.delete(key)
        updateTray()
      }
      return element('label', { className: 'people-pick' }, box, element('span', { textContent: roleText(role) }))
    })
    const group = element('span', { className: 'people-picks' }, ...boxes)
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', 'Credits on ' + book.title)
    return element('li', { className: 'people-work is-picking' }, cover(book), workText(book, group))
  }

  function renderWorks() {
    ui.works.list.classList.toggle('is-picking', selecting)
    ui.works.list.replaceChildren(...profile.items.map(selecting ? pickable : work))
  }

  function loadWorks(page, after) {
    const id = profile.id
    ui.save.hidden = ui.separate.hidden = true
    selected.clear()
    updateTray()
    ui.works.prev.onclick = () => { ui.body.scrollTop = 0; loadWorks(profile.page - 1) }
    ui.works.next.onclick = () => { ui.body.scrollTop = 0; loadWorks(profile.page + 1) }
    feed(ui.works, '/enve/contributors/' + encodeURIComponent(id) + '?' + scoped(page), (data) => {
      roleNames = { ...roleNames, ...data.roles }
      profile = {
        id: data.id, name: data.name, label: data.label ?? '', page: data.page, total: data.total,
        revision: data.revision, canAssign: data.canAssign, items: data.items,
      }
      if (!profile.canAssign && selecting) stopSelecting()
      renderHead()
      renderWorks()
      if (!data.items.length) ui.works.message.textContent = 'No works in this scope.'
      after?.()
    })
  }

  function openProfile(person, button) {
    clearTimeout(timer)
    if (ui.detailPane.hidden) origin = { button, scroll: ui.body.scrollTop }
    else origin.button = button
    profile = { id: person.id, name: person.name, label: person.label ?? '', page: 0, total: null, revision: null, canAssign: false, items: [] }
    stopSelecting()
    ui.listPane.hidden = true
    ui.detailPane.hidden = false
    ui.works.list.replaceChildren()
    ui.works.pager.hidden = true
    renderHead()
    ui.body.scrollTop = 0
    ui.back.focus()
    loadWorks(0)
  }

  function showList() {
    ui.works.controller?.abort()
    stopSelecting()
    profile = null
    ui.detailPane.hidden = true
    ui.listPane.hidden = false
    ui.body.scrollTop = origin.scroll
    if (origin.button.isConnected && !origin.button.closest('[hidden]')) origin.button.focus()
    else ui.search.focus()
  }

  function labelValue() {
    return ui.label.value.normalize('NFKC').trim().replace(/\s+/gu, ' ').slice(0, LABEL_MAX)
  }

  function updateTray() {
    if (!ui) return
    const label = labelValue()
    const same = label.toLowerCase() === (profile?.label ?? '').toLowerCase()
    ui.trayCount.textContent = selected.size ? count(selected.size, 'credit', 'credits') + ' selected' : 'Choose credits on this page'
    ui.sameHint.hidden = !selected.size || !same
    ui.review.disabled = !selected.size || same
  }

  function startSelecting() {
    selecting = true
    confirming = false
    selected.clear()
    ui.label.value = ''
    ui.trayMessage.textContent = ''
    ui.trayEdit.hidden = false
    ui.trayConfirm.hidden = true
    ui.tray.hidden = false
    renderHead()
    renderWorks()
    updateTray()
    const first = ui.works.list.querySelector('input')
    if (first) first.focus()
    else ui.label.focus()
  }

  function stopSelecting() {
    const was = selecting
    selecting = confirming = false
    saving = null
    selected.clear()
    if (!ui) return
    ui.tray.hidden = true
    ui.trayConfirm.hidden = true
    ui.trayEdit.hidden = false
    ui.confirm.disabled = ui.confirmBack.disabled = ui.back.disabled = false
    ui.works.node.inert = false
    if (was && profile) {
      renderHead()
      renderWorks()
      if (!ui.separate.hidden) ui.separate.focus()
    }
  }

  function review() {
    const label = labelValue()
    const credits = count(selected.size, 'credit', 'credits')
    confirming = true
    ui.works.node.inert = true
    ui.trayMessage.textContent = ''
    ui.confirmText.textContent = label
      ? 'Move ' + credits + ' to “' + displayName(profile.name, label) + '”.'
      : 'Return ' + credits + ' to the unlabeled “' + profile.name + '” profile.'
    ui.confirm.textContent = label ? 'Separate ' + credits : 'Return ' + credits
    ui.trayEdit.hidden = true
    ui.trayConfirm.hidden = false
    ui.confirm.focus()
  }

  function unreview() {
    confirming = false
    ui.works.node.inert = false
    ui.trayConfirm.hidden = true
    ui.trayEdit.hidden = false
    ui.review.focus()
  }

  function assign() {
    const account = state.user
    const token = (saving = {})
    const body = {
      page: profile.page, size: PAGE_SIZE, revision: profile.revision,
      credits: [...selected.values()], label: labelValue(),
    }
    if (ui.library.value) body.libraryId = Number(ui.library.value)
    if (ui.role.value) body.role = ui.role.value
    const current = () => ui?.dialog.open && saving === token && state.user === account
    ui.confirm.disabled = ui.confirmBack.disabled = ui.back.disabled = true
    ui.trayMessage.textContent = 'Saving…'
    apiJson('/enve/contributors/' + encodeURIComponent(profile.id) + '/assign', { method: 'POST', ...jsonBody(body) }).then(
      (result) => {
        if (state.user !== account) return
        onChanged()
        if (!current()) return
        showList()
        showNotice(result)
        ui.noticeOpen.focus()
        loadList(listPage)
      },
      (error) => {
        if (!current()) return
        saving = null
        ui.confirm.disabled = ui.confirmBack.disabled = ui.back.disabled = false
        if (error.status === 403 || error.status === 404) {
          showList()
          hideNotice()
          loadList(listPage)
          return
        }
        if (error.status !== 409) {
          ui.trayMessage.textContent = 'Could not separate these credits. Try again.'
          return
        }
        confirming = false
        ui.works.node.inert = false
        ui.trayConfirm.hidden = true
        ui.trayEdit.hidden = false
        ui.trayMessage.textContent = ''
        loadWorks(profile.page, () => {
          ui.trayMessage.textContent = 'This profile changed. Review the credits again.'
          ui.works.list.querySelector('input')?.focus()
        })
      },
    )
  }

  function build() {
    const search = element('input', { type: 'search', maxLength: 100, placeholder: 'Name or label', autocomplete: 'off' })
    const library = element('select', {}, new Option('All libraries', ''))
    const role = element('select', {}, new Option('All roles', ''))
    const form = element('form', { className: 'people-controls' },
      field('Search people', search, 'people-field people-search'), field('Library', library), field('Role', role))
    form.setAttribute('role', 'search')

    const clearBook = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Show everyone' })
    const bookScope = element('div', { className: 'people-book-scope', hidden: true },
      element('span', { textContent: 'Credited on one book' }), clearBook)

    const total = element('strong', { className: 'people-total' })
    const scope = element('span', { className: 'people-scope' })
    const summary = element('p', { className: 'people-summary' }, total, scope)
    summary.setAttribute('aria-live', 'polite')

    const noticeText = element('span')
    const noticeOpen = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'View profile' })
    const noticeDismiss = element('button', { type: 'button', className: 'btn-icon people-notice-dismiss', textContent: '×' })
    noticeDismiss.setAttribute('aria-label', 'Dismiss')
    const notice = element('div', { className: 'people-notice', hidden: true }, noticeText, noticeOpen, noticeDismiss)
    notice.setAttribute('role', 'status')

    const results = pane('ul', 'people-results', 'Could not load people.', 'People pages')
    const listPane = element('section', { className: 'people-pane' }, form, bookScope, notice, summary, results.node)
    listPane.setAttribute('aria-label', 'People directory')

    const arrow = element('span', { textContent: '←' })
    arrow.setAttribute('aria-hidden', 'true')
    const back = element('button', { type: 'button', className: 'btn btn-small btn-ghost people-back' }, arrow, 'All people')
    const headInitial = element('span', { className: 'people-head-initial' })
    headInitial.setAttribute('aria-hidden', 'true')
    const headName = element('h3', { id: 'people-profile-title' })
    const headLabel = element('p', { className: 'people-label' })
    const headCount = element('p', { className: 'people-count' })
    const save = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Save smart shelf', hidden: true })
    save.onclick = () => {
      const contributor = { id: profile.id }
      if (ui.library.value) contributor.libraryId = Number(ui.library.value)
      if (ui.role.value) contributor.role = ui.role.value
      saveShelf(contributor, displayName(profile.name, profile.label), scopeText())
    }
    const separate = element('button', { type: 'button', className: 'btn btn-small btn-ghost people-separate', textContent: 'Separate credits', hidden: true })
    const head = element('div', { className: 'people-head' }, headInitial,
      element('div', { className: 'people-head-text' }, headName, headLabel, headCount),
      element('div', { className: 'people-actions' }, save, separate))

    const works = pane('ul', 'people-works', 'Could not load works.', 'Work pages')

    const trayCount = element('p', { className: 'people-tray-count' })
    trayCount.setAttribute('aria-live', 'polite')
    const label = element('input', { type: 'text', maxLength: LABEL_MAX, placeholder: 'Historian', autocomplete: 'off' })
    const hint = element('p', { className: 'people-tray-hint', id: 'people-label-hint',
      textContent: 'Credits with the same name and label share one profile. Leave blank to return them to the unlabeled profile.' })
    label.setAttribute('aria-describedby', 'people-label-hint')
    const sameHint = element('p', { className: 'people-tray-hint is-warn', textContent: 'Choose a label different from this profile.', hidden: true })
    const cancel = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Cancel' })
    const reviewButton = element('button', { type: 'submit', className: 'btn btn-small btn-primary', textContent: 'Review' })
    const trayEdit = element('form', { className: 'people-tray-edit' },
      trayCount, field('Public label', label, 'people-field people-label-field'), hint, sameHint,
      element('div', { className: 'people-tray-actions' }, cancel, reviewButton))
    const confirmText = element('p', { className: 'people-confirm-text' })
    const confirmBack = element('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Back' })
    const confirm = element('button', { type: 'button', className: 'btn btn-small btn-primary' })
    const trayConfirm = element('div', { className: 'people-tray-confirm', hidden: true },
      confirmText,
      element('p', { className: 'people-tray-hint', textContent: 'Only these credits move. Book details stay unchanged.' }),
      element('div', { className: 'people-tray-actions' }, confirmBack, confirm))
    const trayMessage = element('p', { className: 'people-tray-message' })
    trayMessage.setAttribute('role', 'status')
    const tray = element('section', { className: 'people-tray', hidden: true }, trayEdit, trayConfirm, trayMessage)
    tray.setAttribute('aria-label', 'Separate credits')

    const detailPane = element('section', { className: 'people-pane', hidden: true }, back, head, works.node, tray)
    detailPane.setAttribute('aria-labelledby', 'people-profile-title')

    const close = element('button', { type: 'button', className: 'btn-icon people-close', textContent: '×' })
    close.setAttribute('aria-label', 'Close people')
    const body = element('div', { className: 'people-body' }, listPane, detailPane)
    const dialog = element('dialog', { className: 'people-dialog' },
      element('header', { className: 'people-top' }, element('h2', { id: 'people-title', textContent: 'People' }), close), body)
    dialog.setAttribute('aria-labelledby', 'people-title')
    document.body.append(dialog)

    form.onsubmit = (event) => {
      event.preventDefault()
      clearTimeout(timer)
      refilter()
    }
    search.oninput = () => {
      clearTimeout(timer)
      timer = setTimeout(refilter, 300)
    }
    library.onchange = role.onchange = refilter
    clearBook.onclick = () => {
      bookId = ''
      search.focus()
      refilter()
    }
    noticeDismiss.onclick = () => {
      hideNotice()
      search.focus()
    }
    close.onclick = () => dialog.close()
    back.onclick = showList
    separate.onclick = startSelecting
    cancel.onclick = stopSelecting
    label.oninput = () => {
      ui.trayMessage.textContent = ''
      updateTray()
    }
    trayEdit.onsubmit = (event) => {
      event.preventDefault()
      if (!reviewButton.disabled) review()
    }
    confirmBack.onclick = unreview
    confirm.onclick = assign
    dialog.addEventListener('cancel', (event) => {
      if (detailPane.hidden) return
      event.preventDefault()
      if (saving) return
      if (confirming) unreview()
      else if (selecting) stopSelecting()
      else showList()
    })
    dialog.addEventListener('close', () => {
      if (dialog.open || ui?.dialog !== dialog) return
      clearTimeout(timer)
      results.controller?.abort()
      works.controller?.abort()
      saving = null
    })
    return {
      dialog, body, form, search, library, role, bookScope, total, scope, notice, noticeText, noticeOpen, results,
      listPane, detailPane, back, headInitial, headName, headLabel, headCount, save, separate, works,
      tray, trayEdit, trayCount, label, sameHint, review: reviewButton, trayConfirm, confirmText, confirmBack, confirm, trayMessage,
    }
  }

  function presetLibrary(libraryId) {
    const value = libraryId == null || libraryId === '' ? '' : String(libraryId)
    if (value && ![...ui.library.options].some((option) => option.value === value)) {
      ui.library.append(new Option('Selected library', value))
      delete ui.library.dataset.rows
    }
    ui.library.value = value
  }

  return {
    open({ libraryId, bookId: book } = {}) {
      ui ??= build()
      if (owner !== state.user) {
        ui.library.replaceChildren(new Option('All libraries', ''))
        ui.role.replaceChildren(new Option('All roles', ''))
        delete ui.library.dataset.rows
        delete ui.role.dataset.rows
        roleNames = {}
        owner = state.user
      }
      ui.results.list.replaceChildren()
      ui.results.pager.hidden = true
      ui.form.reset()
      presetLibrary(libraryId)
      bookId = book == null || book === '' ? '' : String(book)
      ui.total.textContent = ui.scope.textContent = ''
      hideNotice()
      if (!ui.detailPane.hidden) showList()
      if (!ui.dialog.open) ui.dialog.showModal()
      ui.body.scrollTop = 0
      ui.search.focus()
      loadList(0)
    },
    close() {
      clearTimeout(timer)
      ui?.results.controller?.abort()
      ui?.works.controller?.abort()
      saving = null
      ui?.dialog.close()
      if (ui && !state.user) {
        ui.dialog.remove()
        ui = owner = origin = profile = null
        roleNames = {}
        selecting = confirming = false
        selected.clear()
      }
    },
  }
}
