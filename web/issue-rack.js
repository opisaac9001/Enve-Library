export function issueBrowser({ $, apiJson, state, mountCover }) {
  const trigger = $('#issues-open')
  const kinds = [['all', 'All'], ['comics', 'Comics'], ['magazines', 'Magazines']]
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' })
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
  let ui
  let owner
  let timer
  let active
  let origin

  const el = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props)
    node.append(...children.filter(child => child != null && child !== false))
    return node
  }

  function when(value) {
    const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(value ?? '')
    if (!match) return ''
    if (!match[2]) return match[1]
    const date = new Date(Date.UTC(+match[1], match[2] - 1, match[3] ? +match[3] : 1))
    return (match[3] ? dayFormat : monthFormat).format(date)
  }

  function span(from, to) {
    const start = when(from)
    const end = when(to)
    return end && end !== start ? (start ? start + ' – ' + end : end) : start
  }

  const issues = n => n + (n === 1 ? ' issue' : ' issues')
  const title = pub => [pub.name, pub.volume != null && pub.volume !== '' && 'Vol. ' + pub.volume, pub.label].filter(Boolean).join(' · ')
  const numbered = ({ number, end }) => number == null ? '' : '#' + number + (end != null && end !== number ? '–' + end : '')

  function cover(id, text) {
    const fallback = el('span', { className: 'cover-fallback' })
    fallback.setAttribute('aria-hidden', 'true')
    const node = el('span', { className: 'cover' }, el('img', { alt: '', loading: 'lazy' }), fallback)
    mountCover(node, id, text)
    return node
  }

  function gapBadges(gaps, limit) {
    const list = el('span', { className: 'rack-badges' })
    const badge = (kind, text) => list.append(el('span', { className: 'rack-badge is-' + kind, textContent: text }))
    if (gaps?.length) {
      for (const gap of gaps.slice(0, limit)) badge('gap', 'Missing #' + gap)
      if (gaps.length > limit) badge('gap', '+' + (gaps.length - limit) + ' more gaps')
    }
    return list
  }

  function card(pub) {
    const meta = [issues(pub.count), pub.latest && 'Latest ' + when(pub.latest)].filter(Boolean).join(' · ')
    const button = el('button', { type: 'button', className: 'rack-card' },
      cover(pub.coverId, title(pub)),
      el('span', { className: 'rack-card-text' },
        el('strong', { textContent: pub.name }),
        el('small', { textContent: [pub.volume != null && pub.volume !== '' && 'Vol. ' + pub.volume, pub.label].filter(Boolean).join(' · ') }),
        el('small', { textContent: meta }),
        el('small', { textContent: pub.libraryName }),
        gapBadges(pub.gaps, 3)))
    button.onclick = () => openPublication(pub, button)
    return el('li', {}, button)
  }

  function chronology(months) {
    if (!months?.length) return null
    const missing = months.map(range => range.split('–').map(when).join(' – ')).join(', ')
    return el('p', { className: 'rack-meta', textContent: 'Months without an issue · ' + missing })
  }

  function issue(item) {
    const tags = el('span', { className: 'rack-badges' })
    const tag = (kind, text) => tags.append(el('span', { className: 'rack-badge is-' + kind, textContent: text }))
    if (item.percentage > 0) tag('progress', item.percentage >= 100 ? 'Finished' : Math.floor(item.percentage) + '% read')
    if (item.special) tag('special', item.special)
    if (item.end != null && item.number != null && item.end !== item.number) tag('double', item.end - item.number === 1 ? 'Double issue' : 'Combined issue')
    if (item.format) tag('format', String(item.format).toUpperCase())
    const link = el('a', { className: 'rack-issue' + (item.special ? ' is-special' : ''), href: '#/book/' + item.id },
      cover(item.id, item.title),
      el('span', { className: 'rack-issue-text' },
        el('span', { className: 'rack-number', textContent: numbered(item) || span(item.date, item.through) }),
        el('strong', { textContent: item.title }),
        el('small', { textContent: item.number == null ? '' : span(item.date, item.through) }),
        tags))
    link.onclick = () => ui.dialog.close()
    if (item.percentage > 0 && item.percentage < 100) {
      const resume = el('a', { className: 'rack-resume', href: '#/read/' + item.id + '/' + item.id, textContent: 'Continue reading' })
      resume.setAttribute('aria-label', 'Continue reading ' + item.title)
      resume.onclick = () => ui.dialog.close()
      return el('li', { className: 'rack-started' }, link, resume)
    }
    return el('li', {}, link)
  }

  function byYear(items) {
    const groups = []
    for (const item of items) {
      const year = /^\d{4}/.exec(item.date ?? '')?.[0] ?? 'Undated'
      if (groups.at(-1)?.year !== year) groups.push({ year, items: [] })
      groups.at(-1).items.push(item)
    }
    return groups.map(group => el('li', { className: 'rack-year' },
      el('h4', { textContent: group.year }),
      el('ol', { className: 'rack-issues' }, ...group.items.map(issue))))
  }

  function pane(tag, className, failure, label) {
    const items = el(tag, { className })
    const message = el('p', { className: 'rack-message' })
    message.setAttribute('role', 'status')
    const retry = el('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Try again', hidden: true })
    const prev = el('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Previous' })
    const next = el('button', { type: 'button', className: 'btn btn-small btn-ghost', textContent: 'Next' })
    const page = el('span')
    const pager = el('nav', { className: 'rack-pager', hidden: true }, prev, page, next)
    pager.setAttribute('aria-label', label)
    const node = el('div', { className: 'rack-feed' }, items, el('div', { className: 'rack-state' }, message, retry), pager)
    return { items, message, retry, prev, next, page, pager, node, failure, controller: null }
  }

  function feed(view, path, page, render) {
    view.controller?.abort()
    const controller = (view.controller = new AbortController())
    const account = state.user
    const live = () => ui?.dialog.open && view.controller === controller && !controller.signal.aborted && state.user === account
    view.retry.hidden = true
    view.items.inert = true
    view.prev.disabled = view.next.disabled = true
    view.items.setAttribute('aria-busy', 'true')
    view.message.textContent = 'Loading…'
    apiJson(path, { signal: controller.signal }).then(
      (data) => {
        if (!live()) return
        view.items.removeAttribute('aria-busy')
        view.items.inert = false
        view.message.textContent = ''
        render(data)
        view.prev.disabled = page === 0
        view.next.disabled = !data.hasMore
        view.page.textContent = 'Page ' + (page + 1)
        view.pager.hidden = page === 0 && !data.hasMore
      },
      () => {
        if (!live()) return
        view.items.removeAttribute('aria-busy')
        view.items.inert = false
        view.items.replaceChildren()
        view.pager.hidden = true
        view.message.textContent = view.failure
        view.retry.hidden = false
        view.retry.onclick = () => feed(view, path, page, render)
      },
    )
  }

  function turn(view, load, page) {
    view.prev.onclick = () => { ui.body.scrollTop = 0; load(page - 1) }
    view.next.onclick = () => { ui.body.scrollTop = 0; load(page + 1) }
  }

  function loadList(page) {
    clearTimeout(timer)
    const q = ui.search.value.trim()
    const kind = ui.form.elements['rack-kind'].value || 'all'
    turn(ui.list, loadList, page)
    feed(ui.list, '/books/issues?' + new URLSearchParams({ kind, q, page }), page, (data) => {
      ui.list.items.replaceChildren(...data.items.map(card))
      if (!data.items.length) ui.list.message.textContent = page ? 'No more publications.'
        : q ? 'No publications match “' + q + '”.' : 'No comics or magazines on the rack yet.'
    })
  }

  function renderHead(pub) {
    const meta = [pub.libraryName, issues(pub.count), pub.latest && 'Latest ' + when(pub.latest)].filter(Boolean).join(' · ')
    ui.head.replaceChildren(cover(pub.coverId, title(pub)),
      el('div', { className: 'rack-head-text' },
        el('h3', { id: 'rack-detail-title', textContent: title(pub) }),
        el('p', { className: 'rack-meta', textContent: meta }),
        gapBadges(pub.gaps, 12),
        chronology(pub.months)))
  }

  function loadIssues(page) {
    turn(ui.issues, loadIssues, page)
    feed(ui.issues, '/books/issues?' + new URLSearchParams({ key: active, page }), page, (data) => {
      renderHead(data.publication)
      ui.issues.items.replaceChildren(...(data.publication.kind === 'magazines' ? byYear(data.items) :
        [el('li', {}, el('ol', { className: 'rack-issues' }, ...data.items.map(issue)))]))
      if (!data.items.length) ui.issues.message.textContent = 'No issues on this page.'
    })
  }

  function openPublication(pub, button) {
    clearTimeout(timer)
    origin = { button, scroll: ui.body.scrollTop }
    active = String(pub.key)
    ui.list.controller?.abort()
    ui.listPane.hidden = true
    ui.detailPane.hidden = false
    ui.issues.items.replaceChildren()
    ui.issues.pager.hidden = true
    renderHead(pub)
    ui.body.scrollTop = 0
    ui.back.focus()
    loadIssues(0)
  }

  function showList() {
    ui.issues.controller?.abort()
    ui.detailPane.hidden = true
    ui.listPane.hidden = false
    ui.body.scrollTop = origin.scroll
    if (origin.button.isConnected) origin.button.focus()
    else ui.search.focus()
  }

  function build() {
    const search = el('input', { type: 'search', maxLength: 100, autocomplete: 'off', placeholder: 'Title or label' })
    const choices = kinds.map(([value, text]) => el('label', { className: 'rack-kind' },
      el('input', { type: 'radio', name: 'rack-kind', value, defaultChecked: value === 'all' }), el('span', { textContent: text })))
    const kindSet = el('fieldset', { className: 'rack-kinds' }, el('legend', { className: 'visually-hidden', textContent: 'Kind' }), ...choices)
    const form = el('form', { className: 'rack-controls' },
      el('label', { className: 'rack-field' }, el('span', { textContent: 'Search the rack' }), search), kindSet)
    form.setAttribute('role', 'search')
    const list = pane('ul', 'rack-grid', 'Could not load the rack.', 'Publication pages')
    const issuesView = pane('ol', 'rack-chronology', 'Could not load issues.', 'Issue pages')
    const listPane = el('section', { className: 'rack-pane' }, form, list.node)
    listPane.setAttribute('aria-label', 'Publications')
    const arrow = el('span', { textContent: '←' })
    arrow.setAttribute('aria-hidden', 'true')
    const back = el('button', { type: 'button', className: 'btn btn-small btn-ghost rack-back' }, arrow, 'All publications')
    const head = el('div', { className: 'rack-head' })
    const detailPane = el('section', { className: 'rack-pane', hidden: true }, back, head, issuesView.node)
    detailPane.setAttribute('aria-labelledby', 'rack-detail-title')
    const close = el('button', { type: 'button', className: 'btn-icon rack-close', textContent: '×' })
    close.setAttribute('aria-label', 'Close comic and magazine rack')
    const body = el('div', { className: 'rack-body' }, listPane, detailPane)
    const dialog = el('dialog', { className: 'rack-dialog' },
      el('header', { className: 'rack-top' }, el('h2', { id: 'rack-title', textContent: 'Comic & magazine rack' }), close), body)
    dialog.setAttribute('aria-labelledby', 'rack-title')
    document.body.append(dialog)

    form.onsubmit = (event) => {
      event.preventDefault()
      loadList(0)
    }
    search.oninput = () => {
      clearTimeout(timer)
      list.controller?.abort()
      list.items.inert = true
      timer = setTimeout(() => loadList(0), 300)
    }
    kindSet.onchange = () => loadList(0)
    close.onclick = () => dialog.close()
    back.onclick = showList
    dialog.addEventListener('cancel', (event) => {
      if (detailPane.hidden) return
      event.preventDefault()
      showList()
    })
    dialog.addEventListener('close', () => {
      if (dialog.open || ui?.dialog !== dialog) return
      clearTimeout(timer)
      list.controller?.abort()
      issuesView.controller?.abort()
    })
    return { dialog, body, form, search, list, issues: issuesView, listPane, detailPane, back, head }
  }

  trigger.onclick = () => {
    if (!state.user?.standalone) return
    ui ??= build()
    if (owner !== state.user) {
      ui.form.reset()
      ui.list.items.replaceChildren()
      owner = state.user
    }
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
      ui?.list.controller?.abort()
      ui?.issues.controller?.abort()
      ui?.dialog.close()
      if (ui) {
        ui.dialog.remove()
        ui = owner = origin = active = null
      }
    },
  }
}
