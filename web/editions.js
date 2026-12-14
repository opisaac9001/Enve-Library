const MAX_EDITIONS = 10
const LOST = 'This book is no longer available to your account.'
export const STATUS_LABELS = {
  unread: 'Unread',
  want_to_read: 'Want to read',
  reading: 'Reading',
  on_hold: 'On hold',
  rereading: 'Rereading',
  read: 'Finished',
  skimmed: 'Skimmed',
  abandoned: 'Abandoned',
}
const languageNames = new Intl.DisplayNames(undefined, { type: 'language' })
let instances = 0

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
const names = (values) => (values ?? []).filter(Boolean).join(', ')
const formatsOf = (edition) => (edition.formats ?? []).map((f) => String(f).toUpperCase()).join(', ')
const groupSize = (item) => (Number.isSafeInteger(item.groupSize) && item.groupSize > 0 ? item.groupSize : 1)

function percent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.round(Math.min(100, Math.max(0, value))) + '%'
}

function languageName(code) {
  if (!code) return ''
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}

const FACTS = [
  ['Edition', (e) => e.editionName ?? ''],
  ['Formats', formatsOf],
  ['Authors', (e) => names(e.authors)],
  ['Narrators', (e) => names(e.narrators)],
  ['Publisher', (e) => e.publisher ?? ''],
  ['Published', (e) => (e.publishedYear ? String(e.publishedYear) : '')],
  ['First issued', (e) => e.firstPublished ? String(e.firstPublished) : ''],
  ['Language', (e) => languageName(e.language)],
  ['Library', (e) => e.libraryName ?? ''],
]

function problem(status) {
  switch (status) {
    case 409:
      return 'Editions changed in another session. The latest list is shown. Review it and try again.'
    case 403:
      return 'Your account can no longer change editions for this book.'
    case 404:
      return 'One of these books is no longer available to your account.'
    case 400:
    case 422:
      return 'Could not save that change. Check the edition details and group size.'
    default:
      return 'Could not reach the library. Try again.'
  }
}

export function editionPanel({ apiJson, jsonBody, state, toast, mountCover }) {
  const section = document.getElementById('book-editions')
  const uid = `editions-${++instances}`
  let session = null
  let opener = null
  let ui = null

  const live = (s) => s === session && state.user === s.account && !s.controller.signal.aborted
  const base = (s) => `/books/${encodeURIComponent(s.bookId)}/editions`
  const room = (s) => MAX_EDITIONS - s.group.items.length
  const selected = (s) => [...s.picks.values()].reduce((sum, pick) => sum + pick.groupSize, 0)

  async function refresh(s, lostMessage) {
    try {
      const group = await apiJson(base(s), { signal: s.controller.signal })
      if (live(s)) applyGroup(s, group)
    } catch (error) {
      if (!live(s)) return
      if (error.status === 403 || error.status === 404) lose(s, lostMessage)
      else if (!s.group) showRetry(s)
    }
  }

  function applyGroup(s, group) {
    s.group = group
    for (const [key, pick] of s.picks) if (group.items.some((e) => same(e.id, pick.id))) s.picks.delete(key)
    renderSummary(s)
    if (ui?.dialog.open) {
      hideConfirm()
      renderDialog(s)
    }
  }

  function lose(s, message) {
    s.group = null
    if (ui?.dialog.open) ui.dialog.close()
    section.hidden = true
    section.replaceChildren()
    if (message) toast(message)
  }

  function showRetry(s) {
    const retry = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Retry')
    retry.onclick = () => {
      section.hidden = true
      refresh(s)
    }
    section.replaceChildren(
      el('h3', { className: 'section-label' }, 'Editions'),
      el('p', { className: 'editions-summary' }, 'Could not load editions.'),
      retry,
    )
    section.hidden = false
  }

  function renderSummary(s) {
    const { items, canEdit, repair } = s.group
    const label = items[0].editionName
    const year = items[0].firstPublished
    section.hidden = items.length < 2 && !canEdit && !repair && !label && !year
    if (section.hidden) return section.replaceChildren()
    const formats = [...new Set(items.flatMap((e) => e.formats ?? []).map((f) => String(f).toUpperCase()))]
    const summary = repair ? `${plural(repair.count, 'edition')} missing from the catalog.` : items.length > 1
      ? [plural(items.length, 'edition'), formats.join(', ')].filter(Boolean).join(' · ')
      : [label, year && 'First published in ' + year].filter(Boolean).join(' · ') || 'No other editions are grouped with this book.'
    const open = el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'aria-haspopup': 'dialog' },
      repair ? 'Review missing editions' : items.length < 2 ? 'Add editions' : canEdit ? 'Compare & manage' : 'Compare editions')
    open.onclick = () => openDialog(s, open)
    section.setAttribute('aria-labelledby', `${uid}-label`)
    section.replaceChildren(
      el('h3', { id: `${uid}-label`, className: 'section-label' }, 'Editions'),
      el('p', { className: 'editions-summary' }, summary),
      items.length > 1 ? el('ul', { className: 'editions-strip', 'aria-label': 'Switch edition' }, ...items.map((e) => chip(s, e))) : '',
      canEdit || repair || items.length > 1 ? open : '',
    )
  }

  function chip(s, e) {
    const current = same(e.id, s.bookId)
    const extra = e.editionName || names(e.narrators) || e.publisher || languageName(e.language) || e.libraryName
    const content = [
      el('span', { className: 'visually-hidden' }, `${e.title}: `),
      [formatsOf(e) || 'Edition', extra, e.publishedYear].filter(Boolean).join(' · '),
      same(e.id, s.group.mainId) && el('span', { className: 'edition-badge' }, 'Main'),
      current && el('span', { className: 'visually-hidden' }, ', viewing'),
    ]
    return el('li', {}, current
      ? el('span', { className: 'edition-chip', 'aria-current': 'page' }, ...content)
      : el('a', { className: 'edition-chip', href: `#/book/${encodeURIComponent(e.id)}` }, ...content))
  }

  function build() {
    const heading = el('h2', { id: `${uid}-title` }, 'Editions')
    const intro = el('p', { id: `${uid}-intro`, className: 'editions-intro' },
      'Everyone with access sees the same group. Your progress and reading status stay private.')
    const done = el('button', { type: 'button', className: 'btn btn-ghost btn-small', autofocus: true }, 'Done')
    const status = el('p', { className: 'editions-status', role: 'status', tabIndex: -1 })
    const confirmText = el('div', { id: `${uid}-confirm` })
    const confirmKeep = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const confirmGo = el('button', { type: 'button', className: 'btn btn-small' })
    const confirmBox = el('div', { className: 'editions-confirm', role: 'group', tabIndex: -1, hidden: true, 'aria-labelledby': confirmText.id },
      confirmText, el('div', { className: 'editions-row-actions' }, confirmKeep, confirmGo))
    const cards = el('ul', { className: 'edition-cards', 'aria-labelledby': heading.id })

    const addHeading = el('h3', { id: `${uid}-add` }, 'Add editions')
    const capacity = el('p', { className: 'editions-hint' })
    const input = el('input', { id: `${uid}-query`, type: 'search', autocomplete: 'off', maxLength: 200, placeholder: 'Title or author' })
    const form = el('form', { className: 'editions-search', role: 'search' },
      el('label', { htmlFor: input.id }, 'Find books by title or author'),
      el('div', { className: 'editions-search-row' }, input, el('button', { type: 'submit', className: 'btn btn-ghost btn-small' }, 'Search')))
    const resultsLabel = el('p', { id: `${uid}-results`, className: 'editions-results-label', 'aria-live': 'polite', tabIndex: -1 })
    const results = el('ul', { className: 'edition-results', 'aria-labelledby': resultsLabel.id })
    const prev = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Previous')
    const next = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Next')
    const pageLabel = el('span')
    const pager = el('nav', { className: 'editions-pager', 'aria-label': 'Search result pages' }, prev, pageLabel, next)
    const picked = el('p', { className: 'editions-picked', 'aria-live': 'polite' })
    const clear = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Clear')
    const add = el('button', { type: 'button', className: 'btn btn-primary btn-small' })
    const tray = el('div', { className: 'editions-tray' }, picked, el('div', { className: 'editions-row-actions' }, clear, add))
    const searchArea = el('div', { className: 'editions-search-area' }, form, resultsLabel, results, pager, tray)
    const addSection = el('section', { className: 'editions-add', 'aria-labelledby': addHeading.id }, addHeading, capacity, searchArea)
    const work = el('fieldset', { className: 'editions-work' }, confirmBox, cards, addSection)
    const dialog = el('dialog', { className: 'editions-dialog', 'aria-labelledby': heading.id, 'aria-describedby': intro.id },
      el('header', { className: 'editions-head' }, el('div', {}, heading, intro), done),
      el('div', { className: 'editions-body' }, status, work))
    document.body.append(dialog)

    done.onclick = () => dialog.close()
    form.onsubmit = (event) => {
      event.preventDefault()
      if (!session?.group) return
      session.query = input.value.trim()
      search(session, 0)
    }
    prev.onclick = () => session?.group && search(session, session.page - 1)
    next.onclick = () => session?.group && search(session, session.page + 1)
    clear.onclick = () => {
      session.picks.clear()
      renderResults(session)
    }
    add.onclick = () => session?.group && addPicks(session, add)
    dialog.addEventListener('close', () => {
      if (dialog.open) return
      hideConfirm()
      cards.replaceChildren()
      picked.textContent = ''
      confirmText.textContent = ''
      resultsLabel.textContent = ''
      if (session) {
        session.searchController?.abort()
        Object.assign(session, { picks: new Map(), results: null, query: '', page: 0, hasMore: false })
      }
      input.value = ''
      results.replaceChildren()
      say('')
      const target = opener?.isConnected ? opener : section.querySelector('button')
      opener = null
      target?.focus()
    })
    return { dialog, status, work, confirmBox, confirmText, confirmKeep, confirmGo, cards, addSection, capacity, searchArea, input, resultsLabel, results, pager, prev, next, pageLabel, picked, clear, add }
  }

  function say(text, error = false) {
    ui.status.textContent = text
    ui.status.classList.toggle('is-error', error)
  }

  function openDialog(s, trigger) {
    ui ??= build()
    opener = trigger
    say('')
    setBusy(s, s.busy)
    renderDialog(s)
    ui.dialog.showModal()
    ui.dialog.scrollTop = 0
    const repair = s.group.repair
    if (repair) {
      ask(`Unlink ${plural(repair.count, 'missing edition')} from this group for everyone? Files, labels and reading history will stay intact.`,
        'Unlink missing', 'btn-primary', trigger, async () => {
          const saved = await change(s, { action: 'repair', revision: repair.revision }, 'Missing editions unlinked.')
          if (saved === true && live(s) && ui.dialog.open && room(s) > 0) search(s, 0)
        })
    } else if (s.group.canEdit && room(s) > 0 && !s.results) search(s, 0)
  }

  function renderDialog(s) {
    renderCards(s)
    const open = room(s)
    ui.addSection.hidden = !s.group.canEdit
    ui.searchArea.hidden = open <= 0
    ui.capacity.textContent = open > 0
      ? `Choose up to ${open} more. Selecting a grouped book adds all its editions.`
      : 'This group is full. Remove an edition before adding another.'
    renderResults(s)
  }

  function renderCards(s) {
    const { items, mainId } = s.group
    const hadFocus = ui.cards.contains(document.activeElement)
    const facts = FACTS.map(([label, read]) => {
      const values = items.map(read)
      return { label, read, shown: values.some(Boolean), differs: new Set(values).size > 1 }
    }).filter((fact) => fact.shown)
    const ordered = [...items].sort((a, b) => same(b.id, mainId) - same(a.id, mainId))
    ui.cards.replaceChildren(...ordered.map((e) => card(s, e, facts)))
    if (hadFocus && !ui.cards.contains(document.activeElement)) ui.status.focus()
  }

  function card(s, e, facts) {
    const { canEdit, mainId, items } = s.group
    const main = same(e.id, mainId)
    const current = same(e.id, s.bookId)
    const titleId = `${uid}-edition-${e.id}`
    const successor = main && items.length > 2
      ? items.filter((item) => item.id !== e.id).sort((a, b) => a.id - b.id)[0] : null
    const progress = [
      !(e.readStatus?.status === 'reading' && e.readingPercent != null) && STATUS_LABELS[e.readStatus?.status],
      percent(e.readingPercent) && `Read ${percent(e.readingPercent)}`,
      percent(e.listeningPercent) && `Listened ${percent(e.listeningPercent)}`,
    ].filter(Boolean).join(' · ')
    const action = (label, extra, run) => {
      const button = el('button', { type: 'button', className: `btn btn-ghost btn-small ${extra}`, 'aria-describedby': titleId }, label)
      button.onclick = () => run(button)
      return button
    }
    const cover = el('div', { className: 'cover', 'aria-hidden': 'true' },
      el('img', { alt: '' }), el('span', { className: 'cover-fallback' }))
    mountCover(cover, e.id, e.title)
    return el('li', { className: ['edition-card', main && 'is-main', current && 'is-current'].filter(Boolean).join(' ') },
      el('div', { className: 'edition-heading' }, cover,
        el('div', {}, el('h3', { id: titleId, className: 'edition-title' },
          current ? e.title : el('a', { href: `#/book/${encodeURIComponent(e.id)}` }, e.title)),
          el('p', { className: 'edition-badges' },
            main && el('span', { className: 'edition-badge' }, 'Main'),
            current && el('span', { className: 'edition-badge edition-badge-quiet' }, 'Viewing')))),
      el('dl', { className: 'edition-facts' }, ...facts.map((fact) => el('div', {},
        el('dt', {}, fact.label),
        el('dd', { className: fact.differs ? 'edition-differs' : '' },
          fact.read(e) || '—',
          fact.differs && el('span', { className: 'visually-hidden' }, ' (differs)'))))),
      el('p', { className: 'edition-progress' },
        el('span', { className: 'edition-progress-label' }, 'Your progress'),
        progress || 'Not started'),
      canEdit && el('div', { className: 'edition-actions' },
        action('Edit details', '', (button) => editDetails(s, e, button)),
        !main && action('Make main', '', (button) => ask(
          `Make “${e.title}” the main edition? Readers who haven’t started this book will see this edition first.`,
          'Make main', 'btn-primary', button,
          () => change(s, { action: 'main', id: e.id }, `“${e.title}” is now the main edition.`))),
        items.length > 1 && action('Remove', 'editions-danger', (button) => ask(
          `Remove “${e.title}” from this group? It stays in the library as a separate book.` +
            (successor ? ` “${successor.editionName || successor.title}” will become the main edition.` : ''),
          'Remove', 'editions-danger', button,
          () => change(s, { action: 'remove', id: e.id }, `Removed “${e.title}” from this group.`)))),

    )
  }

  function editDetails(s, e, button) {
    const name = el('input', { type: 'text', maxLength: 100, value: e.editionName ?? '', placeholder: 'Full cast, anniversary edition…' })
    const year = el('input', { type: 'number', min: 1, max: e.publishedYear ?? 9999, value: e.firstPublished ?? '' })
    ask(e.title, 'Save details', 'btn-primary', button, () => change(s, {
      action: 'describe', id: e.id, editionName: name.value.trim(), firstPublished: year.value ? Number(year.value) : null,
    }, 'Edition details saved.'))
    ui.confirmText.append(el('div', { className: 'edition-fields' },
      el('label', {}, 'Edition name', name),
      el('label', {}, 'First published', year)))
    name.focus()
  }

  function ask(text, label, tone, trigger, run) {
    ui.confirmText.textContent = text
    ui.confirmGo.textContent = label
    ui.confirmGo.className = `btn btn-small ${tone}`
    ui.confirmBox.hidden = false
    ui.confirmBox.focus()
    ui.dialog.scrollTop = 0
    ui.confirmGo.onclick = () => {
      for (const field of ui.confirmText.querySelectorAll('input')) if (!field.reportValidity()) return
      hideConfirm()
      ui.status.focus()
      run()
    }
    ui.confirmKeep.onclick = () => {
      hideConfirm()
      if (!ui.dialog.contains(trigger)) return ui.dialog.close()
      const target = trigger.isConnected ? trigger : ui.status
      target.focus()
    }
  }

  function hideConfirm() {
    if (!ui) return
    ui.confirmBox.hidden = true
    ui.confirmGo.onclick = ui.confirmKeep.onclick = null
  }

  async function change(s, body, done) {
    if (s.busy) return
    setBusy(s, true)
    say('Saving…')
    try {
      const group = await apiJson(base(s), { method: 'PUT', ...jsonBody({ revision: s.group.revision, ...body }), signal: s.controller.signal })
      if (!live(s)) return
      applyGroup(s, group)
      say(done)
      if (ui.dialog.open) ui.dialog.scrollTop = 0
      return true
    } catch (error) {
      if (!live(s)) return
      say(problem(error.status), true)
      ui.dialog.scrollTop = 0
      if ([403, 404, 409].includes(error.status)) await refresh(s, LOST)
      return error.status ?? 0
    } finally {
      if (live(s)) setBusy(s, false)
    }
  }

  function setBusy(s, busy) {
    s.busy = busy
    ui.work.disabled = busy
    ui.dialog.setAttribute('aria-busy', String(busy))
  }

  function addPicks(s, trigger) {
    const picks = [...s.picks.values()]
    const total = selected(s)
    const grouped = picks.filter((pick) => pick.groupSize > 1)
    const run = async () => {
      const outcome = await change(s,
        { action: 'add', picks: picks.map(({ id, revision }) => ({ id, revision })) },
        `Added ${plural(total, 'edition')}.`)
      if (!live(s) || !ui.dialog.open || (outcome !== true && outcome !== 409)) return
      s.picks.clear()
      if (room(s) > 0) search(s, s.page)
    }
    if (!grouped.length) return run()
    const which = grouped.map((pick) => `“${pick.title}” (${pick.otherTitles.join(', ')})`).join(', ')
    ask(`${which} ${grouped.length === 1 ? 'is' : 'are'} already grouped. Each whole group joins this one, adding ${plural(total, 'edition')} in all.`,
      `Add ${plural(total, 'edition')}`, 'btn-primary', trigger, run)
  }

  async function search(s, page) {
    s.searchController?.abort()
    const controller = (s.searchController = new AbortController())
    const current = () => live(s) && controller === s.searchController && !controller.signal.aborted && ui.dialog.open
    const fromPager = ui.pager.contains(document.activeElement)
    ui.results.setAttribute('aria-busy', 'true')
    ui.resultsLabel.textContent = 'Searching…'
    ui.prev.disabled = ui.next.disabled = true
    try {
      const result = await apiJson(`${base(s)}/search`, {
        method: 'POST',
        ...jsonBody({ query: s.query, page: Math.max(0, page) }),
        signal: AbortSignal.any([s.controller.signal, controller.signal]),
      })
      if (!current()) return
      Object.assign(s, { page: result.page, hasMore: Boolean(result.hasMore), results: result.items ?? [] })
      renderResults(s)
      if (fromPager) ui.resultsLabel.focus()
    } catch (error) {
      if (!current()) return
      renderResults(s)
      ui.resultsLabel.textContent = error.status === 403 ? problem(403) : 'Could not search the library. Try again.'
      if (error.status === 403 || error.status === 404) refresh(s, LOST)
    }
  }

  function renderResults(s) {
    const open = room(s)
    const items = s.results
    ui.results.removeAttribute('aria-busy')
    const focused = ui.results.contains(document.activeElement) ? document.activeElement.id : null
    if (!items) {
      ui.results.replaceChildren()
      ui.resultsLabel.textContent = ''
    } else {
      const quoted = `“${s.query}”`
      ui.resultsLabel.textContent = items.length
        ? s.query ? `Results for ${quoted}` : 'Suggested matches'
        : s.page > 0 ? 'No more results.' : s.query ? `No books match ${quoted}.` : 'No suggestions. Search by title or author.'
      ui.results.replaceChildren(...items.map((item) => pickRow(s, item, open)))
      if (focused) document.getElementById(focused)?.focus()
    }
    ui.pager.hidden = !items || (s.page === 0 && !s.hasMore)
    ui.prev.disabled = s.page <= 0
    ui.next.disabled = !s.hasMore
    ui.pageLabel.textContent = `Page ${s.page + 1}`
    const count = s.picks.size
    const total = selected(s)
    ui.picked.textContent = count
      ? [...s.picks.values()].map((pick) => pick.title).join(' · ')
      : 'Select books to add.'
    ui.clear.hidden = !count
    ui.add.disabled = !count || total > open
    ui.add.textContent = count ? `Add ${plural(total, 'edition')}` : 'Add selected'
  }

  function pickRow(s, item, open) {
    const key = item.revision
    const size = groupSize(item)
    const inGroup = s.group.items.some((e) => same(e.id, item.id))
    const checked = s.picks.has(key)
    const fits = checked || selected(s) + size <= open
    const id = `${uid}-pick-${item.id}`
    const box = el('input', { type: 'checkbox', id, checked, disabled: inGroup || !fits, 'aria-describedby': `${id}-about` })
    box.onchange = () => {
      if (box.checked) s.picks.set(key, { id: item.id, revision: item.revision, groupSize: size, title: item.title, otherTitles: item.otherTitles })
      else s.picks.delete(key)
      renderResults(s)
    }
    return el('li', { className: size > 1 ? 'edition-pick is-grouped' : 'edition-pick' },
      box,
      el('div', { className: 'edition-pick-text' },
        el('label', { htmlFor: id }, item.title),
        el('p', { id: `${id}-about`, className: 'edition-pick-meta' },
          el('span', {}, [item.editionName, names(item.authors), formatsOf(item), item.libraryName, item.publishedYear].filter(Boolean).join(' · ')),
          size > 1 && el('span', { className: 'edition-group-note' },
            `Grouped with ${item.otherTitles.join(', ')}. Adding it brings all ${size}.`),
          item.matchReason && el('span', { className: 'edition-match' }, item.matchReason),
          inGroup ? el('span', {}, 'Already in this group.')
            : !fits && el('span', {}, `Needs ${plural(size, 'open slot')}.`))))
  }

  function show(book) {
    close()
    const s = {
      bookId: book.id, account: state.user, controller: new AbortController(), group: null,
      picks: new Map(), results: null, query: '', page: 0, hasMore: false, busy: false, searchController: null,
    }
    session = s
    refresh(s)
  }

  function close() {
    session?.controller.abort()
    session = null
    if (ui?.dialog.open) ui.dialog.close()
    section.hidden = true
    section.replaceChildren()
  }

  return { show, close }
}
