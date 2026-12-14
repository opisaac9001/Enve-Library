const SOURCE = 'Open Library'
const LIMIT = 200
const EXPIRED = 'These results expired. Search again to refresh them.'
const errors = {
  403: 'Cover search is turned off for this library.',
  409: EXPIRED,
  410: EXPIRED,
  429: 'Too many requests. Wait a moment, then try again.',
  502: 'Open Library didn’t respond. Try again.',
}
const retryable = (error) => !error.status || error.status === 429 || error.status === 502

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function jpegBlob(base64) {
  return new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
}

const byline = (item) => (item.authors ?? []).filter(Boolean).join(', ')
const year = (item) => (Number.isSafeInteger(item.year) ? String(item.year) : '')

export function coverSearch({ apiJson, jsonBody }) {
  const $ = (id) => document.getElementById(id)
  const root = $('cover-search')
  const form = $('cover-search-form')
  const title = $('cover-search-title')
  const author = $('cover-search-author')
  const submit = $('cover-search-submit')
  const stop = $('cover-search-stop')
  const results = $('cover-search-results')
  const heading = $('cover-search-heading')
  const back = $('cover-search-back')
  const grid = $('cover-search-grid')
  const more = $('cover-search-more')
  const progress = $('cover-search-progress')
  const retry = $('cover-search-retry')
  const selection = $('cover-search-selection')
  const chosen = $('cover-search-chosen')
  const link = $('cover-search-source')
  const compare = $('cover-search-compare')
  const editions = $('cover-search-editions')
  const clear = $('cover-search-clear')
  const status = $('cover-search-status')
  let s = null

  const say = text => { status.textContent = text }
  const endpoint = (session, name) => '/books/' + encodeURIComponent(session.id) + '/cover/' + name
  const current = (session, ctl) => s === session && !ctl.signal.aborted && session.live()

  function post(session, name, body, ctl) {
    return apiJson(endpoint(session, name), { method: 'POST', ...jsonBody(body), signal: ctl.signal })
  }

  function controls() {
    if (!s) return
    for (const node of root.querySelectorAll('input, button')) node.disabled = s.locked
    for (const [key, button] of s.tiles) if (s.thumbs.get(key) === false || s.search) button.disabled = true
    more.disabled = editions.disabled = s.locked || Boolean(s.search)
    compare.hidden = !s.selected || !root.open
    compare.disabled = s.locked || Boolean(s.choosing)
    s.loading(Boolean(s.choosing))
    submit.disabled = s.locked || Boolean(s.search)
    submit.textContent = s.search ? 'Searching…' : 'Search'
    stop.hidden = !(s.search || s.previews || s.choosing)
    grid.setAttribute('aria-busy', String(Boolean(s.previews)))
    retry.hidden = Boolean(s.previews) || !s.view?.items.some((item) => !s.thumbs.has(item.key))
    retry.textContent = s.paused ? 'Retry previews' : 'Load previews'
    if (!s.previews) progress.textContent = ''
  }

  function mark() {
    for (const [key, button] of s.tiles) {
      button.setAttribute('aria-pressed', String(s.selected?.key === key))
      button.classList.toggle('is-loading', s.pending === key)
      button.setAttribute('aria-busy', String(s.pending === key))
    }
    const item = s.selected
    selection.hidden = !item
    if (!item) return
    link.href = 'https://openlibrary.org/works/' + encodeURIComponent(item.workId)
    chosen.textContent = [item.title || 'Untitled', byline(item), year(item)].filter(Boolean).join(' · ')
    editions.hidden = Boolean(s.view?.edition)
  }

  function paint(key) {
    const button = s.tiles.get(key)
    if (!button) return
    const art = button.firstChild
    const thumb = s.thumbs.get(key)
    if (typeof thumb === 'string') {
      const img = new Image()
      img.alt = ''
      img.decoding = 'async'
      img.onerror = () => {
        if (s?.tiles.get(key) !== button) return
        s.thumbs.set(key, false)
        paint(key)
        controls()
      }
      img.src = thumb
      art.replaceChildren(img)
      art.dataset.state = 'ready'
    } else {
      art.textContent = thumb === false ? 'No preview' : ''
      art.dataset.state = thumb === false ? 'missing' : 'waiting'
    }
  }

  function tile(item) {
    const button = el('button', 'cover-result')
    button.type = 'button'
    button.append(
      el('span', 'cover-result-art'),
      el('span', 'cover-result-title', item.title || 'Untitled'),
      el('span', 'cover-result-meta', byline(item) || 'Unknown author'),
      el('span', 'cover-result-source', [year(item), SOURCE].filter(Boolean).join(' · ')),
    )
    button.onclick = () => pick(item)
    s.tiles.set(item.key, button)
    paint(item.key)
    const li = el('li')
    li.append(button)
    return li
  }

  function show(view) {
    s.view = view
    s.tiles.clear()
    grid.replaceChildren(...view.items.map(tile))
    grid.scrollTop = 0
    results.hidden = false
    const count = view.items.length
    heading.textContent = view.edition
      ? `More covers for “${view.edition}”`
      : count
        ? `${count} ${count === 1 ? 'match' : 'matches'} from ${SOURCE}`
        : `No matches from ${SOURCE}`
    back.hidden = !s.history.length
    back.textContent = view.body.offset ? 'Previous covers' : 'Back to results'
    more.hidden = !view.more
    mark()
    loadPreviews()
  }

  function halt() {
    s.search?.abort()
    s.previews?.abort()
    s.choosing?.abort()
    s.search = s.previews = s.choosing = s.pending = null
  }

  function expire() {
    halt()
    s.history.length = 0
    s.view = s.selected = null
    s.thumbs.clear()
    s.tiles.clear()
    grid.replaceChildren()
    results.hidden = true
    mark()
  }

  function failure(error, fallback) {
    if ([403, 409, 410].includes(error.status) && s.selected) s.clear()
    if (error.status === 403) {
      halt()
      form.hidden = results.hidden = selection.hidden = true
    } else if (error.status === 409 || error.status === 410) {
      expire()
    }
    say(errors[error.status] ?? fallback)
  }

  async function run(body, edition) {
    const session = s
    halt()
    const ctl = new AbortController()
    session.search = ctl
    say(edition ? 'Finding more covers…' : `Searching ${SOURCE}…`)
    mark()
    controls()
    try {
      const data = await post(session, 'search', body, ctl)
      if (!current(session, ctl)) return
      session.search = null
      if (edition || body.offset) session.history.push(session.view)
      else {
        session.history.length = 0
        session.thumbs.clear()
        if (session.selected) {
          session.selected = null
          session.clear()
        }
      }
      const items = Array.isArray(data.items) ? data.items.filter((item) => typeof item?.key === 'string') : []
      show({ items, more: Boolean(data.more), edition, body })
      say(items.length ? '' : edition ? 'No other covers found.' : 'Try the ISBN, a shorter title or no author.')
      if (edition || body.offset) back.focus()
    } catch (error) {
      if (!current(session, ctl)) return
      session.search = null
      session.paused = retryable(error)
      failure(error, 'Search failed. Try again.')
    } finally {
      controls()
    }
  }

  async function loadPreviews() {
    const session = s
    const queue = session.view.items.filter((item) => !session.thumbs.has(item.key))
    session.previews?.abort()
    session.previews = null
    session.paused = false
    if (!queue.length) return controls()
    const ctl = new AbortController()
    session.previews = ctl
    controls()
    for (const [index, item] of queue.entries()) {
      progress.textContent = `Loading previews ${index + 1} of ${queue.length}…`
      try {
        const { jpeg } = await post(session, 'preview', { key: item.key, thumbnail: true }, ctl)
        if (!current(session, ctl)) return
        session.thumbs.set(item.key, typeof jpeg === 'string' && jpeg ? 'data:image/jpeg;base64,' + jpeg : false)
      } catch (error) {
        if (!current(session, ctl)) return
        if (error.status === 403 || error.status === 409 || error.status === 410 || retryable(error)) {
          session.previews = null
          session.paused = retryable(error)
          failure(error, 'Previews paused. Check the connection and retry.')
          return controls()
        }
        session.thumbs.set(item.key, false)
      }
      paint(item.key)
    }
    session.previews = null
    controls()
  }

  async function pick(item) {
    const session = s
    session.choosing?.abort()
    const ctl = new AbortController()
    session.choosing = ctl
    session.pending = item.key
    say('Loading the full-size cover…')
    mark()
    controls()
    try {
      const { jpeg } = await post(session, 'preview', { key: item.key }, ctl)
      if (!current(session, ctl)) return
      session.choosing = session.pending = null
      const blob = jpegBlob(jpeg)
      session.selected = item
      mark()
      say('Chosen. Compare it with the current cover, then save.')
      session.choose(blob)
    } catch (error) {
      if (!current(session, ctl)) return
      session.choosing = session.pending = null
      mark()
      failure(error, 'That cover couldn’t be loaded. Choose another.')
    } finally {
      controls()
    }
  }

  form.onsubmit = (event) => {
    event.preventDefault()
    if (!s || s.locked) return
    const query = title.value.trim()
    if (!query) {
      say('Enter a title or ISBN.')
      return title.focus()
    }
    const name = author.value.trim()
    run(name ? { query, author: name } : { query }, null)
  }
  root.ontoggle = () => {
    if (!s) return
    if (!root.open) {
      halt()
      mark()
      say('')
    }
    controls()
  }
  compare.onclick = () => {
    root.open = false
    root.querySelector('summary').focus()
    $('cover-dialog').scrollTop = 0
  }
  stop.onclick = () => {
    halt()
    if (s.view) mark()
    say('Stopped.')
    controls()
    submit.focus()
  }
  retry.onclick = () => {
    say('')
    loadPreviews()
  }
  more.onclick = () => {
    const { body, items, edition } = s.view
    run({ ...body, offset: (body.offset ?? 0) + items.length }, edition)
  }
  back.onclick = () => {
    halt()
    say('')
    show(s.history.pop())
    const button = s.tiles.get(s.selected?.key) ?? grid.querySelector('button')
    button?.focus()
  }
  editions.onclick = () => run({ work: s.selected.key }, s.selected.title || 'Untitled')
  clear.onclick = () => {
    s.choosing?.abort()
    s.choosing = s.pending = s.selected = null
    mark()
    say('')
    controls()
    s.clear()
    title.focus()
  }

  function reset() {
    if (s) halt()
    s = null
    root.open = false
    form.hidden = false
    results.hidden = selection.hidden = more.hidden = compare.hidden = true
    grid.replaceChildren()
    progress.textContent = status.textContent = ''
  }

  return {
    open({ id, book, live, choose, clear, loading }) {
      reset()
      root.hidden = !book.coverArt?.searchProviders?.includes('OpenLibrary')
      if (root.hidden) return
      s = {
        id,
        live,
        choose,
        clear,
        loading,
        view: null,
        history: [],
        thumbs: new Map(),
        tiles: new Map(),
        selected: null,
        pending: null,
        search: null,
        previews: null,
        choosing: null,
        paused: false,
        locked: false,
      }
      title.value = (book.title ?? '').slice(0, LIMIT)
      author.value = (book.authors?.[0]?.name ?? '').slice(0, LIMIT)
      controls()
    },
    release() {
      if (!s) return
      s.choosing?.abort()
      s.choosing = s.pending = s.selected = null
      say('')
      mark()
      controls()
    },
    lock(locked) {
      if (!s) return
      s.locked = locked
      if (locked) {
        halt()
        mark()
      }
      controls()
    },
    reset,
  }
}
