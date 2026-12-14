const RANGES = [7, 30, 90, 365]
const PAGE_SIZE = 20
const SEARCH_DELAY = 350
const SORTS = [
  ['newest', 'Newest first'],
  ['oldest', 'Oldest first'],
  ['longest', 'Longest first'],
]
const VIEWS = [
  ['day', 'Daily'],
  ['weekday', 'Weekday'],
  ['hour', 'Hour'],
]
const SOURCE_NAMES = { ios: 'iOS', web: 'Web player', enve: 'Enve app', kobo: 'Kobo', koreader: 'KOReader' }

const defaults = () => ({ days: 30, endDate: '', libraryId: '', search: '', source: '', sort: 'newest', page: 1 })

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue
    if (key === 'role' || key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, String(value))
    else node[key] = value
  }
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

const plural = (n, one, many = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : many)

function duration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0))
  if (total > 0 && total < 60) return '<1m'
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  return h ? `${h.toLocaleString()}h ${m}m` : `${m}m`
}

function spoken(seconds) {
  const total = Math.max(0, Math.round(seconds || 0))
  if (total > 0 && total < 60) return 'under a minute'
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const unit = (n, u) => new Intl.NumberFormat(undefined, { style: 'unit', unit: u, unitDisplay: 'long' }).format(n)
  return h ? unit(h, 'hour') + (m ? ' ' + unit(m, 'minute') : '') : unit(m, 'minute')
}

const pad = (n) => String(n).padStart(2, '0')
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const today = () => isoDay(new Date())
function parseDay(value) {
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y, m - 1, d)
}
function shiftDay(value, offset) {
  const date = parseDay(value)
  date.setDate(date.getDate() + offset)
  return isoDay(date)
}

const fmt = {
  weekday: new Intl.DateTimeFormat(undefined, { weekday: 'short' }),
  weekdayLong: new Intl.DateTimeFormat(undefined, { weekday: 'long' }),
  monthDay: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }),
  month: new Intl.DateTimeFormat(undefined, { month: 'short' }),
  full: new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
  range: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
  hour: new Intl.DateTimeFormat(undefined, { hour: 'numeric' }),
  time: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }),
}
const sessionDay = (date) => {
  const options = { weekday: 'short', month: 'short', day: 'numeric' }
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric'
  return date.toLocaleDateString(undefined, options)
}
const sourceName = (source) =>
  Object.hasOwn(SOURCE_NAMES, source) ? SOURCE_NAMES[source] : (source ? source.charAt(0).toUpperCase() + source.slice(1).replace(/[-_]+/g, ' ') : 'Unknown')
const percent = (value) => Math.min(100, Math.max(0, Math.round(value)))

function chartSeries(result, view) {
  if (view === 'weekday') {
    const byDay = new Map(result.weekdays.map((d) => [d.dayOfWeek, d.seconds]))
    return Array.from({ length: 7 }, (_, dow) => {
      const date = new Date(2023, 0, 1 + dow)
      return { axis: fmt.weekday.format(date), name: fmt.weekdayLong.format(date), seconds: byDay.get(dow) ?? 0 }
    })
  }
  if (view === 'hour') {
    const byHour = new Map(result.hours.map((h) => [h.hour, h.seconds]))
    return Array.from({ length: 24 }, (_, hour) => {
      const label = fmt.hour.format(new Date(2023, 0, 1, hour))
      return { axis: hour % 6 ? '' : label, name: label, seconds: byHour.get(hour) ?? 0 }
    })
  }
  const days = result.days
  if (days.length > 120) {
    const weeks = []
    for (let end = days.length; end > 0; end -= 7) {
      const chunk = days.slice(Math.max(0, end - 7), end)
      const first = parseDay(chunk[0].date)
      const last = parseDay(chunk.at(-1).date)
      const monthStart = chunk.some((d) => d.date.endsWith('-01'))
      weeks.unshift({
        axis: monthStart ? fmt.month.format(last) : '',
        name: fmt.range.formatRange(first, last),
        seconds: chunk.reduce((n, d) => n + d.seconds, 0),
      })
    }
    return weeks
  }
  return days.map((d, i) => {
    const date = parseDay(d.date)
    let axis = ''
    if (days.length <= 7) axis = fmt.weekday.format(date)
    else if (days.length <= 31) axis = (days.length - 1 - i) % 7 ? '' : fmt.monthDay.format(date)
    else if (date.getDate() === 1) axis = fmt.month.format(date)
    return { axis, name: fmt.full.format(date), seconds: d.seconds }
  })
}

export function listeningHistory({ apiJson, api, state, mountCover }) {
  let owner
  let filters = defaults()
  let view = 'day'
  let libraries = null
  let ui = null
  let data = null
  let loadController = null
  let exportController = null
  let setupController = null
  let searchTimer = 0
  let stale = () => true

  const query = (paged) => {
    const params = new URLSearchParams({
      days: String(filters.days),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      sort: filters.sort,
    })
    if (filters.endDate) params.set('endDate', filters.endDate)
    if (filters.libraryId) params.set('libraryIds', filters.libraryId)
    if (filters.search) params.set('search', filters.search)
    if (filters.source) params.set('source', filters.source)
    if (paged) {
      params.set('page', String(filters.page))
      params.set('pageSize', String(PAGE_SIZE))
    }
    return params.toString()
  }

  const filtered = () => {
    const base = defaults()
    return ['days', 'endDate', 'libraryId', 'search', 'source'].some((key) => filters[key] !== base[key])
  }

  function update(changes) {
    clearTimeout(searchTimer)
    Object.assign(filters, { page: 1, search: ui.search.value.trim() }, changes)
    syncControls()
    load()
  }

  function cover(id, title) {
    const node = el(
      'span',
      { className: 'cover', 'aria-hidden': 'true' },
      el('img', { alt: '', loading: 'lazy' }),
      el('span', { className: 'cover-fallback' }),
    )
    mountCover(node, id, title, true)
    return node
  }

  function group(label, options, current, choose) {
    const wrap = el('div', { className: 'lh-segment', role: 'group', 'aria-label': label })
    for (const [value, text, title] of options) {
      const button = el('button', { type: 'button', textContent: text, title, 'aria-pressed': value === current })
      button.dataset.value = String(value)
      button.onclick = () => choose(value)
      wrap.append(button)
    }
    return wrap
  }
  const press = (wrap, current) => {
    for (const button of wrap.children) button.setAttribute('aria-pressed', String(button.dataset.value === String(current)))
  }

  function field(label, control) {
    return el('label', { className: 'lh-field' }, el('span', { className: 'visually-hidden', textContent: label }), control)
  }

  function build(body) {
    const back = el('a', { className: 'lh-back', href: '#/listen' }, el('span', { 'aria-hidden': 'true', textContent: '←' }), ' Listen')
    const prev = el('button', { type: 'button', className: 'lh-step', textContent: '‹', 'aria-label': 'Earlier period' })
    const next = el('button', { type: 'button', className: 'lh-step', textContent: '›', 'aria-label': 'Later period' })
    const rangeLabel = el('p', { className: 'lh-range-label' })
    const endInput = el('input', { type: 'date', min: '1970-01-01', className: 'lh-date' })
    const todayButton = el('button', { type: 'button', className: 'lh-chip', textContent: 'Today' })
    const csv = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'CSV' })
    const json = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'JSON' })
    const exportStatus = el('p', { className: 'lh-export-status', role: 'status' })
    const downloads = el(
      'div',
      { className: 'lh-downloads', role: 'group', 'aria-label': 'Download filtered history' },
      el('span', { className: 'lh-downloads-label', textContent: 'Download', 'aria-hidden': 'true' }),
      csv,
      json,
    )

    const search = el('input', { type: 'search', maxLength: 100, placeholder: 'Title or author', autocomplete: 'off' })
    const library = el('select', {}, el('option', { value: '', textContent: 'All libraries' }))
    const source = el('select', {}, el('option', { value: '', textContent: 'All sources' }))
    const ranges = group(
      'Period length',
      RANGES.map((n) => [n, n === 365 ? '1y' : n + 'd', n === 365 ? 'Last year' : `Last ${n} days`]),
      filters.days,
      (days) => update({ days }),
    )
    const reset = el('button', { type: 'button', className: 'lh-chip lh-reset', textContent: 'Clear filters' })
    const form = el(
      'form',
      { className: 'lh-filters', role: 'search', 'aria-label': 'Filter listening history' },
      field('Search titles and authors', search),
      field('Library', library),
      field('Source', source),
      ranges,
      reset,
    )

    const status = el('p', { className: 'lh-status', role: 'status' })
    const summary = el('dl', { className: 'lh-summary' })
    const views = group('Chart view', VIEWS, view, (value) => {
      view = value
      press(views, view)
      paintChart()
    })
    const chartTitle = el('h3', { id: 'lh-chart-title', textContent: 'Listening time' })
    const readout = el('p', { className: 'lh-readout', id: 'lh-readout', 'aria-live': 'polite' })
    const bars = el('ol', { className: 'lh-bars', tabIndex: 0, 'aria-describedby': 'lh-readout' })
    const chart = el(
      'section',
      { className: 'lh-card lh-chart', 'aria-labelledby': 'lh-chart-title' },
      el('header', {}, chartTitle, views),
      readout,
      bars,
    )
    const topList = el('ol', { className: 'lh-top' })
    const sourceList = el('ul', { className: 'lh-sources' })
    const split = el(
      'div',
      { className: 'lh-split' },
      el('section', { className: 'lh-card', 'aria-labelledby': 'lh-top-title' }, el('h3', { id: 'lh-top-title', textContent: 'Top titles' }), topList),
      el('section', { className: 'lh-card', 'aria-labelledby': 'lh-src-title' }, el('h3', { id: 'lh-src-title', textContent: 'By source' }), sourceList),
    )
    const sort = el('select', {}, ...SORTS.map(([value, text]) => el('option', { value, textContent: text })))
    const sessions = el('ol', { className: 'lh-sessions' })
    const nextPage = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Next' })
    const previousPage = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Previous' })
    const pageLabel = el('span', { className: 'lh-page' })
    const pager = el('nav', { className: 'lh-pager', 'aria-label': 'Session pages' }, previousPage, pageLabel, nextPage)
    const sessionCount = el('span', { className: 'lh-count' })
    const sessionCard = el(
      'section',
      { className: 'lh-card lh-session-card', 'aria-labelledby': 'lh-sessions-title' },
      el('header', {}, el('h3', { id: 'lh-sessions-title', tabIndex: -1, textContent: 'Sessions' }), sessionCount, field('Sort sessions', sort)),
      sessions,
      pager,
    )
    const content = el('div', { className: 'lh-content' }, summary, chart, split, sessionCard)

    const root = el(
      'div',
      { className: 'lh' },
      el(
        'div',
        { className: 'lh-top-bar' },
        back,
        el('div', { className: 'lh-range' }, prev, rangeLabel, next, field('End date', endInput), todayButton),
        downloads,
      ),
      exportStatus,
      form,
      status,
      content,
    )
    body.append(root)

    prev.onclick = () => update({ endDate: shiftDay(filters.endDate || today(), -filters.days) })
    next.onclick = () => {
      const end = shiftDay(filters.endDate || today(), filters.days)
      update({ endDate: end >= today() ? '' : end })
    }
    todayButton.onclick = () => update({ endDate: '' })
    endInput.onchange = () => {
      const value = endInput.value
      if (!value) return update({ endDate: '' })
      update({ endDate: value >= today() ? '' : value })
    }
    form.onsubmit = (event) => {
      event.preventDefault()
      clearTimeout(searchTimer)
      applySearch()
    }
    search.oninput = () => {
      clearTimeout(searchTimer)
      searchTimer = setTimeout(applySearch, SEARCH_DELAY)
    }
    library.onchange = () => update({ libraryId: library.value })
    source.onchange = () => update({ source: source.value })
    sort.onchange = () => {
      update({ sort: sort.value })
    }
    reset.onclick = () => {
      filters = { ...defaults(), sort: filters.sort }
      syncControls()
      load()
      search.focus()
    }
    previousPage.onclick = () => {
      filters.page -= 1
      load(sessionCard)
    }
    nextPage.onclick = () => {
      filters.page += 1
      load(sessionCard)
    }
    csv.onclick = () => download('csv')
    json.onclick = () => download('json')

    let active = -1
    const inspect = (index) => {
      const items = bars.children
      if (!items.length) return
      active = Math.max(0, Math.min(items.length - 1, index))
      for (const [i, item] of [...items].entries()) item.classList.toggle('is-active', i === active)
      readout.textContent = items[active].dataset.readout
    }
    const release = () => {
      active = -1
      for (const item of bars.children) item.classList.remove('is-active')
      readout.textContent = bars.dataset.summary ?? ''
    }
    bars.onkeydown = (event) => {
      const last = bars.children.length - 1
      if (event.key === 'ArrowLeft') inspect(active < 0 ? last : active - 1)
      else if (event.key === 'ArrowRight') inspect(active < 0 ? last : active + 1)
      else if (event.key === 'Home') inspect(0)
      else if (event.key === 'End') inspect(last)
      else return
      event.preventDefault()
    }
    bars.onfocus = () => {
      if (active < 0 && bars.children.length) inspect(bars.children.length - 1)
    }
    bars.onblur = release
    bars.onpointerover = (event) => {
      const item = event.target.closest('li')
      if (item) inspect([...bars.children].indexOf(item))
    }
    bars.onpointerleave = () => {
      if (document.activeElement !== bars) release()
    }

    ui = {
      prev, next, rangeLabel, endInput, todayButton, csv, json, exportStatus, search, library, source,
      views, ranges, reset, status, content, summary, bars, readout, topList, sourceList, sort, sessions, nextPage, previousPage,
      pageLabel, pager, sessionCount, resetChart: () => (active = -1),
    }
    syncControls()
    fillLibraries()
  }

  function applySearch() {
    const value = ui.search.value.trim().slice(0, 100)
    if (value !== filters.search) update({ search: value })
  }

  function syncControls() {
    if (!ui) return
    const end = filters.endDate || today()
    if (document.activeElement !== ui.search) ui.search.value = filters.search
    ui.library.value = filters.libraryId
    ui.source.value = filters.source
    ui.sort.value = filters.sort
    ui.endInput.max = today()
    ui.endInput.value = end
    ui.prev.disabled = shiftDay(end, -filters.days) < ui.endInput.min
    ui.next.disabled = !filters.endDate
    ui.todayButton.hidden = !filters.endDate
    ui.reset.hidden = !filtered()
    press(ui.ranges, filters.days)
  }

  function fillLibraries() {
    const options = [el('option', { value: '', textContent: 'All libraries' })]
    for (const lib of libraries ?? []) options.push(el('option', { value: String(lib.id), textContent: lib.name }))
    ui.library.replaceChildren(...options)
    ui.library.value = filters.libraryId
    ui.library.parentElement.hidden = !filters.libraryId && (libraries?.length ?? 0) < 2
  }

  function fillSources(available) {
    const values = [...new Set([...available, filters.source].filter(Boolean))]
    ui.source.replaceChildren(
      el('option', { value: '', textContent: 'All sources' }),
      ...values.map((value) => el('option', { value, textContent: sourceName(value) })),
    )
    ui.source.value = filters.source
  }

  async function load(focusTarget, background = false) {
    loadController?.abort()
    const controller = (loadController = new AbortController())
    const { signal } = controller
    ui.content.setAttribute('aria-busy', 'true')
    if (!background) {
      ui.previousPage.disabled = ui.nextPage.disabled = true
      ui.content.classList.add('is-loading')
      ui.status.replaceChildren('Loading listening history…')
    }
    ui.status.classList.remove('is-error')
    try {
      const result = await apiJson('/enve/listening-history?' + query(true), { signal })
      if (signal.aborted || stale()) return
      if (!result.items.length && result.total && filters.page > 1) {
        filters.page = Math.ceil(result.total / PAGE_SIZE)
        return load(focusTarget)
      }
      const focused = document.activeElement
      const book = focused.closest('.lh-book, .lh-what a')
      const source = focused.closest('.lh-source')
      const session = book?.closest('[data-session]')
      data = result
      paint()
      if (background && !focused.isConnected) {
        const target = session ? [...ui.sessions.children].find(node => node.dataset.session === session.dataset.session)?.querySelector('a')
          : book ? [...ui.topList.querySelectorAll('a')].find(node => node.href === book.href)
            : source && [...ui.sourceList.querySelectorAll('button')].find(node => node.dataset.source === source.dataset.source)
        target?.focus({ preventScroll: true })
      }
      focusTarget?.querySelector('h3').focus()
    } catch (error) {
      if (signal.aborted || stale()) return
      failed(error.status)
    } finally {
      if (controller === loadController) {
        ui.content.removeAttribute('aria-busy')
        ui.content.classList.remove('is-loading')
      }
    }
  }

  function failed(status) {
    const retry = el('button', { type: 'button', className: 'lh-chip', textContent: 'Try again' })
    retry.onclick = () => load()
    ui.content.hidden = true
    ui.status.classList.add('is-error')
    if (status === 422) {
      const clear = el('button', { type: 'button', className: 'lh-chip', textContent: 'Clear filters' })
      clear.onclick = () => ui.reset.click()
      ui.status.replaceChildren('Choose a shorter period to load this history. ', clear)
    } else ui.status.replaceChildren('Could not load listening history. ', retry)
  }

  function paint() {
    ui.content.hidden = false
    const r = data
    const from = parseDay(r.from)
    const to = parseDay(r.to)
    ui.rangeLabel.textContent = fmt.range.formatRange(from, to)
    fillSources(r.availableSources)
    const parts = [plural(r.total, 'session')]
    if (filters.search) parts.push(`matching “${filters.search}”`)
    ui.status.replaceChildren()
    if (filters.search) ui.status.textContent = parts.join(' ')
    paintSummary()
    paintChart()
    paintTop()
    paintSources()
    paintSessions()
  }

  function paintSummary() {
    const r = data
    const stat = (label, value, detail) =>
      el('div', {}, el('dt', { textContent: label }), el('dd', {}, el('strong', { textContent: value }), el('span', { textContent: detail })))
    ui.summary.replaceChildren(
      stat('Listened', duration(r.totalSeconds), r.activeDays ? duration(r.totalSeconds / r.activeDays) + ' per active day' : 'Nothing yet'),
      stat('Active days', r.activeDays.toLocaleString(), 'of ' + plural(r.days.length, 'day')),
      stat('Longest streak', plural(r.longestStreak, 'day'), 'in a row'),
      stat('Titles', r.bookCount.toLocaleString(), plural(r.total, 'session')),
    )
  }

  function paintChart() {
    if (!data || !ui) return
    const series = chartSeries(data, view)
    const weekly = view === 'day' && data.days.length > 120
    ui.views.firstElementChild.textContent = data.days.length > 120 ? 'Weekly' : 'Daily'
    const peak = series.reduce((best, item) => (item.seconds > best.seconds ? item : best), series[0])
    const max = Math.max(1, peak.seconds)
    ui.bars.dataset.density = series.length > 40 ? 'dense' : series.length > 14 ? 'medium' : 'loose'
    ui.bars.setAttribute(
      'aria-label',
      (weekly ? 'Weekly' : VIEWS.find(([key]) => key === view)[1]) + ' listening. Use arrow keys to inspect values.',
    )
    ui.bars.removeAttribute('aria-labelledby')
    ui.bars.replaceChildren(
      ...series.map((item) => {
        const readout = `${item.name} · ${duration(item.seconds)}`
        const fill = el('span', { className: 'lh-fill', 'aria-hidden': 'true' })
        fill.style.height = item.seconds ? Math.max(2, (item.seconds / max) * 100) + '%' : '0'
        const li = el(
          'li',
          { title: readout },
          el('span', { className: 'lh-track', 'aria-hidden': 'true' }, fill),
          el('span', { className: 'lh-axis', 'aria-hidden': 'true', textContent: item.axis }),
          el('span', { className: 'visually-hidden', textContent: `${item.name}, ${spoken(item.seconds)}` }),
        )
        li.dataset.readout = readout
        if (item === peak && item.seconds) li.classList.add('is-peak')
        return li
      }),
    )
    const summary = peak.seconds
      ? `Peak ${weekly ? 'week' : view === 'hour' ? 'hour' : 'day'} · ${peak.name} · ${duration(peak.seconds)}`
      : 'No listening in this period'
    ui.bars.dataset.summary = summary
    ui.readout.textContent = summary
    ui.resetChart()
  }

  function paintTop() {
    const books = data.books
    if (!books.length) {
      ui.topList.replaceChildren(el('li', { className: 'lh-empty', textContent: 'No titles in this period.' }))
      return
    }
    const max = Math.max(1, ...books.map((b) => b.seconds))
    ui.topList.replaceChildren(
      ...books.map((book) => {
        const share = el('span', { className: 'lh-share', 'aria-hidden': 'true' })
        share.style.setProperty('--share', (book.seconds / max) * 100 + '%')
        return el(
          'li',
          {},
          el(
            'a',
            { href: `#/book/${encodeURIComponent(book.id)}?listen=1`, className: 'lh-book' },
            cover(book.id, book.title),
            el(
              'span',
              { className: 'lh-book-text' },
              el('strong', { textContent: book.title }),
              book.authors.length ? el('span', { textContent: book.authors.join(', ') }) : null,
              share,
            ),
            el(
              'span',
              { className: 'lh-book-time' },
              el('strong', { textContent: duration(book.seconds) }),
              el('span', { textContent: plural(book.sessionCount, 'session') }),
            ),
          ),
        )
      }),
    )
  }

  function paintSources() {
    const total = Math.max(1, data.totalSeconds)
    if (!data.sources.length) {
      ui.sourceList.replaceChildren(el('li', { className: 'lh-empty', textContent: 'No sources in this period.' }))
      return
    }
    ui.sourceList.replaceChildren(
      ...data.sources.map((item) => {
        const share = percent((item.seconds / total) * 100)
        const bar = el('span', { className: 'lh-share', 'aria-hidden': 'true' })
        bar.style.setProperty('--share', share + '%')
        const selected = filters.source === item.source
        const button = el(
          'button',
          {
            type: 'button',
            className: 'lh-source',
            'data-source': item.source,
            'aria-pressed': selected,
            title: selected ? 'Show all sources' : 'Show only ' + sourceName(item.source),
          },
          el('span', { className: 'lh-source-name', textContent: sourceName(item.source) }),
          el('span', { className: 'lh-source-time', textContent: `${duration(item.seconds)} · ${share}%` }),
          bar,
        )
        button.onclick = () => update({ source: selected ? '' : item.source })
        return el('li', {}, button)
      }),
    )
  }

  function paintSessions() {
    const r = data
    const pages = Math.max(1, Math.ceil(r.total / PAGE_SIZE))
    const first = r.total ? (r.page - 1) * PAGE_SIZE + 1 : 0
    const last = Math.min(r.total, r.page * PAGE_SIZE)
    ui.sessionCount.textContent = r.total ? `${first.toLocaleString()}–${last.toLocaleString()} of ${r.total.toLocaleString()}` : ''
    ui.pager.hidden = pages < 2
    ui.pageLabel.textContent = `Page ${r.page} of ${pages}`
    ui.previousPage.disabled = r.page <= 1
    ui.nextPage.disabled = r.page >= pages
    if (!r.items.length) {
      const empty = el('li', { className: 'lh-empty' }, filtered() ? 'No sessions match these filters. ' : 'No listening sessions in this period.')
      if (filtered()) {
        const clear = el('button', { type: 'button', className: 'lh-chip', textContent: 'Clear filters' })
        clear.onclick = () => ui.reset.click()
        empty.append(clear)
      }
      ui.sessions.replaceChildren(empty)
      return
    }
    ui.sessions.replaceChildren(
      ...r.items.map((item) => {
        const start = new Date(item.startedAt)
        const end = new Date(item.endedAt)
        const when = el(
          'time',
          { className: 'lh-when', dateTime: item.startedAt },
          el('strong', { textContent: sessionDay(start) }),
          el('span', { textContent: fmt.time.formatRange(start, end) }),
        )
        const meta = [item.authors.join(', '), sourceName(item.source), item.format?.toUpperCase()].filter(Boolean).join(' · ')
        const what = el(
          'div',
          { className: 'lh-what' },
          el('a', { href: `#/book/${encodeURIComponent(item.bookId)}?listen=1`, textContent: item.title }),
          el('span', { textContent: meta }),
        )
        const clipped = item.seconds < item.durationSeconds
        const time = el(
          'div',
          { className: 'lh-time' },
          el('span', { className: 'visually-hidden', textContent: 'Active ' }),
          el('strong', { textContent: duration(item.durationSeconds) }),
          clipped ? el('span', { textContent: duration(item.seconds) + ' in period' }) : null,
        )
        const progress = el('div', { className: 'lh-progress' })
        if (item.endProgress != null) {
          const value = percent(item.endProgress)
          const fill = el('span')
          fill.style.setProperty('--share', value + '%')
          progress.append(
            el('span', { className: 'lh-meter', 'aria-hidden': 'true' }, fill),
            el('span', { className: 'visually-hidden', textContent: 'Reached ' }),
            value + '%',
          )
        } else progress.append(el('span', { className: 'lh-muted', textContent: 'No progress' }))
        return el('li', { 'data-session': item.id }, when, what, time, progress)
      }),
    )
  }

  async function download(format) {
    applySearch()
    exportController?.abort()
    const controller = (exportController = new AbortController())
    ui.csv.disabled = ui.json.disabled = true
    ui.exportStatus.classList.remove('is-error')
    ui.exportStatus.textContent = `Preparing ${format.toUpperCase()}…`
    try {
      const response = await api(`/enve/listening-history/export?${query(false)}&format=${format}`, { signal: controller.signal })
      if (!response.ok) {
        response.body?.cancel().catch(() => {})
        throw Object.assign(new Error('export failed'), { status: response.status })
      }
      const blob = await response.blob()
      if (controller.signal.aborted || stale()) return
      const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(response.headers.get('Content-Disposition') ?? '')
      const link = el('a', {
        href: URL.createObjectURL(blob),
        download: named ? decodeURIComponent(named[1]) : `enve-listening-${data?.from ?? ''}-${data?.to ?? ''}.${format}`,
      })
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      ui.exportStatus.textContent = `${format.toUpperCase()} downloaded.`
    } catch (error) {
      if (controller.signal.aborted || stale()) return
      ui.exportStatus.classList.add('is-error')
      ui.exportStatus.textContent =
        error.status === 413
          ? 'Too many sessions to export at once. Shorten the period or narrow the filters.'
          : error.status === 422
            ? 'These filters cannot be exported. Check the dates and search.'
            : 'Could not prepare the download. Try again.'
    } finally {
      if (controller === exportController && ui) ui.csv.disabled = ui.json.disabled = false
    }
  }

  async function loadLibraries() {
    setupController?.abort()
    const controller = (setupController = new AbortController())
    try {
      const list = await apiJson('/libraries', { signal: controller.signal })
      if (controller.signal.aborted || stale() || !ui) return
      libraries = list.map(({ id, name }) => ({ id, name }))
      fillLibraries()
    } catch {}
  }

  function close() {
    loadController?.abort()
    exportController?.abort()
    setupController?.abort()
    clearTimeout(searchTimer)
    loadController = exportController = setupController = null
    ui = data = null
    stale = () => true
  }

  function render(body, isStale) {
    close()
    stale = isStale
    if (state.user !== owner) {
      owner = state.user
      filters = defaults()
      view = 'day'
      libraries = null
    }
    build(body)
    loadLibraries()
    load()
  }

  function refresh() {
    if (ui && !stale() && ui.search.value.trim() === filters.search) load(null, true)
  }

  return { render, close, refresh }
}
