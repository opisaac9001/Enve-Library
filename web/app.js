import { shelves } from './shelves.js'
import { smartShelves } from './smart-shelves.js'
const API = new URL('api/v1', document.baseURI).pathname
const PAGE_SIZE = 24

const $ = (sel, root = document) => root.querySelector(sel)

class AuthError extends Error {}

const state = {
  user: null,
  library: { query: '', tags: [], page: 0, total: 0, seq: 0 },
  detail: { id: null, seq: 0 },
  navigatedWithin: false,
}

function jsonBody(data) {
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
}

async function api(path, options = {}) {
  const res = await fetch(API + path, options)
  if (res.status === 401) {
    handleSignedOut()
    throw new AuthError('signed out')
  }
  return res
}

async function apiJson(path, options) {
  const res = await api(path, options)
  if (!res.ok) throw new Error(`request failed (${res.status})`)
  return res.json()
}

let toastTimer
function toast(message) {
  const el = $('#toast')
  el.textContent = message
  el.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4200)
}

function formatTime(ms) {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h ? String(m).padStart(2, '0') : String(m)
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`
}

function toPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}

const coverUrl = (bookId) => `${API}/books/${encodeURIComponent(bookId)}/cover`

function mountCover(container, bookId, title) {
  container.classList.remove('cover-missing')
  const img = container.querySelector('img')
  container.dataset.binding = String(Number(bookId) % 6)
  container.querySelector('.cover-fallback').textContent = title || 'Untitled'
  img.addEventListener('error', () => container.classList.add('cover-missing'), { once: true })
  img.src = coverUrl(bookId)
}

function loadingRow() {
  const row = document.createElement('div')
  row.className = 'loading-row'
  const spin = document.createElement('span')
  spin.className = 'spinner'
  row.append(spin)
  return row
}

function cloneTemplate(id) {
  return $(id).content.firstElementChild.cloneNode(true)
}

function activateCard(node, open) {
  node.addEventListener('click', open)
  node.addEventListener('keydown', (event) => {
    if (event.target === node && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      open()
    }
  })
}

const views = {
  hearth: () => $('#hearth-view'),
  library: () => $('#library-view'),
  book: () => $('#detail-view'),
  club: () => $('#club-view'),
  extra: () => $('#extra-view'),
  read: () => $('#reader-view'),
}

function parseHash() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?')
  const segs = path.split('/').filter(Boolean)
  if (segs[0] === 'read' && /^\d+$/.test(segs[1]) && /^\d+$/.test(segs[2]))
    return { view: 'read', id: segs[1], fileId: segs[2] }
  if (segs[0] === 'club' && /^\d+$/.test(segs[1])) return { view: 'club', id: segs[1] }
  if (segs[0] === 'book' && /^\d+$/.test(segs[1])) {
    return {
      view: 'book',
      id: decodeURIComponent(segs[1]),
      listen: new URLSearchParams(query || '').get('listen') === '1',
    }
  }
  if (['queue', 'clubs', 'listen', 'notebook'].includes(segs[0])) return { view: 'extra', section: segs[0] }
  if (segs[0] === 'scope' && /^\d+$/.test(segs[1])) return { view: 'library', id: null, scope: segs[1] }
  if (segs[0] === 'library') return { view: 'library', id: /^\d+$/.test(segs[1]) ? segs[1] : null }
  return { view: 'hearth' }
}

function showView(name, activeTab) {
  for (const [key, get] of Object.entries(views)) get().classList.toggle('hidden', key !== name)
  for (const link of document.querySelectorAll('[data-nav]')) {
    const active = link.dataset.nav === activeTab
    link.classList.toggle('active', active)
    if (active) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  window.scrollTo(0, 0)
}

let activeReader
let readerRoute = 0

function releaseReader(save) {
  readerRoute++
  $('#app-view').classList.remove('is-reading')
  const close = activeReader
  activeReader = null
  return close?.({ save })
}

async function loadReader(route) {
  const version = readerRoute
  $('#app-view').classList.add('is-reading')
  $('#reader-close').href = '#/book/' + route.id
  $('#reader-title').textContent = 'EPUB reader'
  $('#reader-contents').replaceChildren()
  $('#reader-prev').disabled = $('#reader-next').disabled = $('#reader-contents').disabled = true
  $('#reader-percent').textContent = ''
  $('#reader-frame').replaceChildren()
  $('#reader-status').textContent = 'Opening EPUB…'
  const panel = $('#reader-view')
  try {
    const { openReader } = await import('./generated/reader.js')
    if (version !== readerRoute || !state.user) return
    // Open the catalog entry before resolving a private file ID from a pasted reader URL.
    await apiJson('/books/' + route.id)
    if (version !== readerRoute || !state.user) return
    activeReader = openReader(panel, {
      bookId: route.id,
      fileId: Number(route.fileId),
      apiRoot: API,
      api,
      apiJson,
      jsonBody,
      layout: document.documentElement.dataset.theme,
    })
  } catch {
    if (version === readerRoute) $('#reader-status').textContent = 'Could not open this EPUB.'
  }
}

async function renderRoute() {
  if (!state.user) return
  const closing = releaseReader(true)
  const version = readerRoute
  if (closing) await closing.catch(() => {})
  if (version !== readerRoute || !state.user) return
  const route = parseHash()
  showView(route.view, route.section ?? (route.view === 'club' ? 'clubs' : route.view))
  if (route.view === 'read') loadReader(route)
  else if (route.view === 'hearth') loadHearth()
  else if (route.view === 'club') loadRoom(route.id)
  else if (route.view === 'extra') showShelf(route.section)
  else if (route.view === 'library') {
    if (state.library.folder !== route.id || state.library.scope !== route.scope) {
      state.library.page = 0
      if (state.library.scope !== route.scope) {
        state.library.query = ''
        $('#library-search').value = ''
      }
    }
    state.library.folder = route.id
    state.library.scope = route.scope
    loadLibrary()
  } else loadDetail(route.id, route.listen)
}

function showLogin(message) {
  releaseReader(false)?.catch(() => {})
  stopPlayer(false)
  state.user = null
  state.library.seq++
  state.detail.seq++
  $('#drawer').close()
  $('#note-editor').close()
  $('#note-value').value = ''
  $('#extra-body').replaceChildren()
  $('#home-search input').value = ''
  state.library.format = ''
  state.library.tags = []
  smart.reset()
  state.library.query = ''
  state.library.page = 0
  $('#library-search').value = ''
  $('#comment').value = ''
  $('#room-actions').replaceChildren()
  $('#posts').replaceChildren()
  room = null
  for (const id of ['picks', 'hearth-grid', 'library-grid', 'new-books']) $('#' + id).replaceChildren()
  $('#app-view').classList.add('hidden')
  $('#login-view').classList.remove('hidden')
  const err = $('#login-error')
  if (message) {
    err.textContent = message
    err.hidden = false
  } else {
    err.hidden = true
  }
  $('#login-username').focus()
}

function handleSignedOut() {
  if (!state.user) return
  showLogin('Your session ended. Sign in again to continue.')
}

function enterApp() {
  $('#login-view').classList.add('hidden')
  $('#app-view').classList.remove('hidden')
  $('#user-name').textContent = state.user.username
  renderRoute()
}

async function submitLogin(event) {
  event.preventDefault()
  const button = $('#login-submit')
  const err = $('#login-error')
  err.hidden = true
  button.disabled = true
  button.textContent = 'Signing in...'
  try {
    const res = await fetch(`${API}/auth/login`, {
      method: 'POST',
      ...jsonBody({
        username: $('#login-username').value.trim(),
        password: $('#login-password').value,
        clientKind: 'browser',
      }),
    })
    if (res.ok) {
      const me = await fetch(`${API}/auth/me`)
      if (me.ok) {
        state.user = await me.json()
        $('#login-password').value = ''
        enterApp()
        return
      }
    }
    err.textContent =
      res.status === 400 || res.status === 401
        ? 'Wrong username or password.'
        : `Sign-in failed (${res.status}).`
    err.hidden = false
  } catch {
    err.textContent = 'Could not reach the server.'
    err.hidden = false
  } finally {
    button.disabled = false
    button.textContent = 'Sign in'
  }
}

async function submitLogout() {
  await stopPlayer(true)
  try {
    const response = await fetch(`${API}/auth/logout`, { method: 'POST', ...jsonBody({}) })
    if (!response.ok) throw new Error()
  } catch {
    toast('Sign out failed. Check your connection and try again.')
    return
  }
  showLogin('')
}

async function loadHearth() {
  const user = state.user
  $('#agenda').hidden = true
  $('#arrivals').hidden = true
  apiJson('/books/query', { method: 'POST', ...jsonBody({ pagination: { page: 0, size: 24 } }) })
    .then(({ items }) => {
      if (state.user !== user) return
      $('#new-books').replaceChildren(...items.map(buildBookCard))
      $('#arrivals').hidden = !items.length
      requestAnimationFrame(syncShelfButtons)
    })
    .catch(() => {})
  const grid = $('#hearth-grid')
  const empty = $('#hearth-empty')
  empty.classList.add('hidden')
  grid.replaceChildren(loadingRow())
  try {
    const data = await apiJson('/enve/hearth')
    if (state.user !== user) return
    const agenda = data.agenda ?? []
    $('#agenda').hidden = !agenda.length
    $('#picks').replaceChildren(
      ...agenda.map((pick) => {
        const link = document.createElement('a')
        link.href = '#/club/' + pick.clubId
        link.className = 'pick'
        const name = document.createElement('strong')
        name.textContent = pick.name
        const title = document.createElement('span')
        title.textContent = pick.title
        link.append(name, title)
        return link
      }),
    )
    const books = data?.currentlyReading?.books ?? []
    grid.replaceChildren()
    if (books.length === 0) {
      $('#hearth-empty-title').textContent = 'Your next read starts here'
      $('#hearth-empty-text').textContent =
        'Start listening here or open a book in Enve Book Player. Your progress will appear here.'
      empty.classList.remove('hidden')
      return
    }
    const [lead, ...others] = books
    grid.append(buildHearthCard(lead))
    if (others.length) grid.append(alsoReading(others))
  } catch (error) {
    if (error instanceof AuthError) return
    grid.replaceChildren()
    $('#hearth-empty-title').textContent = 'Hearth is unavailable'
    $('#hearth-empty-text').textContent = 'Could not load your books. Try again in a moment.'
    empty.classList.remove('hidden')
  }
}

function buildHearthCard(book, listen = false) {
  const node = cloneTemplate('#tpl-hearth-card')
  const path = '#/book/' + book.bookId
  const cover = $('.cover', node)
  cover.href = path
  cover.setAttribute('aria-label', book.title)
  mountCover(cover, book.bookId, book.title)
  $('.book-title', node).textContent = book.title
  $('.byline', node).textContent = book.authors.join(', ')
  const read = $('.act-open', node)
  read.href = path
  $('span', read).textContent = book.positions.length ? 'Read' : 'Details'
  if (book.positions.length && book.readFileId) {
    if (['epub', 'kepub'].includes(book.readFileFormat))
      read.href = '#/read/' + book.bookId + '/' + book.readFileId
    else $('span', read).textContent = 'Details'
  }
  $('strong', read).textContent = toPercent(book.progress) + '%'
  $('strong', read).hidden = !book.positions.length
  const play = $('.act-resume', node)
  play.hidden = !book.audioFile
  if (book.audioFile) {
    $('strong', play).hidden = !book.audioPosition
    $('strong', play).textContent = toPercent(book.audioPosition?.percentage) + '%'
    play.onclick = () => openAudiobook(book.bookId, book.title)
    if (listen || !book.positions.length) {
      $('.kicker', node).textContent = 'Continue listening'
      read.hidden = true
      play.className = 'btn btn-primary act-resume'
    }
  }
  return node
}

function alsoReading(books) {
  const aside = document.createElement('aside')
  const label = document.createElement('h3')
  const count = document.createElement('small')
  label.textContent = 'Also reading'
  count.textContent = books.length
  label.append(count)
  aside.append(label)
  for (const book of books) {
    const card = buildBookCard({ id: book.bookId, title: book.title, authors: book.authors })
    const progress = document.createElement('progress')
    const percent = document.createElement('small')
    progress.max = 100
    progress.value = book.positions.length ? book.progress : (book.audioPosition?.percentage ?? 0)
    percent.textContent = toPercent(progress.value) + '%'
    card.append(progress, percent)
    aside.append(card)
  }
  return aside
}

function syncShelfButtons() {
  const shelf = $('#new-books')
  $('#recent-prev').disabled = shelf.scrollLeft <= 1
  $('#recent-next').disabled = shelf.scrollLeft + shelf.clientWidth >= shelf.scrollWidth - 1
}

async function loadLibrary() {
  const seq = ++state.library.seq
  const grid = $('#library-grid')
  const empty = $('#library-empty')
  const pager = $('#library-pager')
  empty.classList.add('hidden')
  grid.replaceChildren(loadingRow())
  try {
    const { query, page } = state.library
    const { format, folder, tags, scope } = state.library
    $('#formats').hidden = !!scope
    smart.render()
    $('#library-heading').textContent = scope ? 'Smart shelf' : folder ? 'Library' : 'Discover'
    for (const button of document.querySelectorAll('#formats button'))
      button.setAttribute('aria-pressed', button.value === (format || ''))
    const request = scope
      ? '/smart-scopes/' + scope + '/books/query'
      : folder
        ? '/libraries/' + folder + '/books'
        : '/books/query'
    const data = await apiJson(request, {
      method: 'POST',
      ...jsonBody(
        scope
          ? { pagination: { page, size: PAGE_SIZE }, q: query }
          : { pagination: { page, size: PAGE_SIZE }, query, format, tags },
      ),
    })
    if (seq !== state.library.seq) return
    if (data.scope) $('#library-heading').textContent = data.scope.name
    if (folder && data.items.length) $('#library-heading').textContent = data.items[0].libraryName
    state.library.total = data.total ?? 0
    grid.replaceChildren()
    updateLibraryMeta()
    const items = data.items ?? []
    if (items.length === 0) {
      pager.classList.add('hidden')
      $('#library-empty-title').textContent = query || scope || tags.length ? 'No matches' : 'Empty shelves'
      $('#library-empty-text').textContent = query
        ? `Nothing here matches “${query}”. Try another title or author.`
        : scope || tags.length
          ? 'No books match these shelf filters.'
          : 'Add books on the server and they will appear here.'
      empty.classList.remove('hidden')
      return
    }
    for (const item of items) grid.append(buildBookCard(item))
    updatePager()
  } catch (error) {
    if (error instanceof AuthError || seq !== state.library.seq) return
    grid.replaceChildren()
    pager.classList.add('hidden')
    $('#library-meta').textContent = ''
    $('#library-empty-title').textContent = 'The shelves are unreachable'
    $('#library-empty-text').textContent = 'Could not search the library. Try again in a moment.'
    empty.classList.remove('hidden')
  }
}

function updateLibraryMeta() {
  const { query, total } = state.library
  const count = total.toLocaleString()
  $('#library-meta').textContent = query
    ? `${count} ${total === 1 ? 'match' : 'matches'} for “${query}”`
    : total === 0
      ? ''
      : `${count} ${total === 1 ? 'book' : 'books'}`
}

function updatePager() {
  const { page, total } = state.library
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const pager = $('#library-pager')
  pager.classList.toggle('hidden', pages <= 1)
  $('#pager-label').textContent = `Page ${page + 1} of ${pages}`
  $('#pager-prev').disabled = page === 0
  $('#pager-next').disabled = page >= pages - 1
}

function buildBookCard(item) {
  const node = cloneTemplate('#tpl-book-card')
  mountCover(node.querySelector('.cover'), item.id, item.title)
  node.querySelector('.book-title').textContent = item.title
  node.querySelector('.book-authors').textContent = (item.authors ?? []).join(', ')
  const badges = node.querySelector('.badges')
  const formats = [...new Set((item.files ?? []).map((f) => f.format?.toUpperCase()).filter(Boolean))]
  for (const format of formats) {
    const badge = document.createElement('span')
    badge.className = 'badge'
    badge.textContent = format
    badges.append(badge)
  }
  activateCard(node, () => {
    location.hash = `#/book/${encodeURIComponent(item.id)}`
  })
  return node
}

function applySearch() {
  const next = $('#library-search').value.trim()
  if (next === state.library.query) return
  state.library.query = next
  state.library.page = 0
  loadLibrary()
}

async function loadDetail(id, autoListen) {
  const seq = ++state.detail.seq
  state.detail.id = id
  $('#detail-error').classList.add('hidden')
  $('#detail-body').classList.add('hidden')
  $('#detail-loading').classList.remove('hidden')
  try {
    const book = await apiJson(`/books/${encodeURIComponent(id)}`)
    if (seq !== state.detail.seq) return
    renderDetail(id, book)
    const manifest = book.files?.some((f) => f.kind === 'AUDIOBOOK') ? await fetchManifest(id) : null
    if (seq !== state.detail.seq) return
    await renderListenSection(id, book.title, manifest)
    if (seq !== state.detail.seq) return
    if (autoListen && manifest) openAudiobook(id, book.title, manifest)
  } catch (error) {
    if (error instanceof AuthError || seq !== state.detail.seq) return
    $('#detail-loading').classList.add('hidden')
    const err = $('#detail-error')
    err.textContent = 'Could not load this book. It may have been removed.'
    err.classList.remove('hidden')
  }
}

function renderDetail(id, book) {
  $('#detail-loading').classList.add('hidden')
  $('#detail-body').classList.remove('hidden')
  $('#detail-title').textContent = book.title
  $('#detail-authors').textContent = (book.authors ?? []).map((a) => a.name).join(', ')
  showReadingState(id, book)
  $('#save-next').textContent = 'Add to Up next'
  $('#save-next').onclick = async () => {
    try {
      await mutate('/enve/queue/' + id, 'PUT', {})
      location.hash = '#/queue'
    } catch {
      toast('Could not add this book to Up next.')
    }
  }
  $('#write-note').onclick = () => editNote(id, book.title)
  const description = (book.description ?? '').trim()
  $('#detail-description').textContent = description || 'No description yet.'
  mountCover($('#detail-cover-box'), id, book.title)
  const list = $('#detail-files')
  list.replaceChildren()
  const files = book.files ?? []
  $('#files-section').classList.toggle('hidden', files.length === 0)
  for (const file of files) if (!file.folder) list.append(buildFileRow(id, file))
  const epub = files.find((file) => file.kind === 'EPUB' && ['epub', 'kepub'].includes(file.format))
  const read = $('#open-epub')
  read.hidden = !epub
  if (epub) read.href = '#/read/' + id + '/' + epub.id
  $('#files-section').classList.toggle('hidden', !list.childElementCount)
  $('#listen-section').classList.add('hidden')
}

function showReadingState(id, book) {
  const status = $('#book-status')
  const rating = $('#book-rating')
  const seq = state.detail.seq
  const initialStatus = book.readStatus?.status
  status.value = [...status.options].some((option) => option.value === initialStatus)
    ? initialStatus
    : 'unread'
  rating.value = String(book.personalRating ?? '')

  for (const [field, control, endpoint] of [
    ['status', status, 'status'],
    ['rating', rating, 'personal-rating'],
  ]) {
    let confirmed = control.value
    control.disabled = false
    control.onchange = async () => {
      const value = control.value
      control.disabled = true
      try {
        await mutate('/books/' + id + '/' + endpoint, 'PATCH', {
          [field]: field === 'status' ? value : value ? Number(value) : null,
        })
        confirmed = value
      } catch {
        if (seq === state.detail.seq) {
          control.value = confirmed
          toast('Your change could not be saved.')
        }
      } finally {
        if (seq === state.detail.seq) control.disabled = false
      }
    }
  }
}

function buildFileRow(bookId, file) {
  const node = cloneTemplate('#tpl-file-row')
  node.querySelector('.badge-format').textContent = (file.format ?? '').toUpperCase()
  node.querySelector('.file-name').textContent = file.filename
  const link = node.querySelector('.act-download')
  link.href = `${API}/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(file.id)}/content`
  link.setAttribute('download', file.filename ?? '')
  return node
}

async function fetchManifest(bookId) {
  const res = await api(`/audiobooks/${encodeURIComponent(bookId)}/manifest`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`manifest failed (${res.status})`)
  return res.json()
}

async function fetchPlaybackState(bookId) {
  const res = await api(`/audiobooks/${encodeURIComponent(bookId)}/playback-state`)
  if (res.status === 204) return null
  if (!res.ok) throw new Error(`playback state failed (${res.status})`)
  return res.json()
}

async function renderListenSection(id, title, manifest) {
  const section = $('#listen-section')
  if (!manifest || !manifest.assets?.length) {
    section.classList.add('hidden')
    return
  }
  const assets = [...manifest.assets].sort((a, b) => a.sequence - b.sequence)
  const startByAsset = new Map()
  let acc = 0
  for (const asset of assets) {
    startByAsset.set(asset.assetId, acc)
    acc += asset.durationMs
  }
  const totalMs = manifest.totalDurationMs ?? acc
  $('#listen-meta').textContent =
    `${assets.length} ${assets.length === 1 ? 'part' : 'parts'} · ${formatTime(totalMs)}`
  const note = $('#listen-note')
  note.classList.add('hidden')
  let label = 'Play'
  try {
    const saved = await fetchPlaybackState(id)
    if (saved) {
      if (saved.manifestRevision === manifest.revision && startByAsset.has(saved.assetId)) {
        label = `Resume at ${formatTime(startByAsset.get(saved.assetId) + saved.positionMs)}`
      } else {
        note.textContent = 'Your saved position is from an older version of this audiobook.'
        note.classList.remove('hidden')
        label = 'Play from start'
      }
    }
  } catch (error) {
    if (error instanceof AuthError) throw error
  }
  const button = $('#listen-play')
  button.textContent = label
  button.onclick = () => openAudiobook(id, title, manifest)
  section.classList.remove('hidden')
}

const player = {
  active: false,
  bookId: null,
  title: '',
  assets: [],
  prefix: [],
  totalMs: 0,
  manifestRevision: null,
  assetIndex: 0,
  revision: 0,
  pendingSeekSec: null,
  scrubbing: false,
  saving: false,
  saveQueued: false,
  saveTimer: null,
  conflictTargetMs: null,
}

const audio = new Audio()
audio.preload = 'auto'

function assetUrl(index) {
  const assetId = player.assets[index].assetId
  return `${API}/audiobooks/${encodeURIComponent(player.bookId)}/assets/${encodeURIComponent(assetId)}/content`
}

function adoptManifest(manifest) {
  player.assets = [...manifest.assets].sort((a, b) => a.sequence - b.sequence)
  player.prefix = []
  let acc = 0
  for (const asset of player.assets) {
    player.prefix.push(acc)
    acc += asset.durationMs
  }
  player.totalMs = manifest.totalDurationMs ?? acc
  player.manifestRevision = manifest.revision
  $('#player-slider').max = String(player.totalMs)
  $('#player-total').textContent = formatTime(player.totalMs)
}

async function openAudiobook(bookId, title, manifest) {
  try {
    if (player.active) await stopPlayer(true)
    const resolved = manifest ?? (await fetchManifest(bookId))
    if (!resolved || !resolved.assets?.length) {
      toast('No audiobook is available for this title.')
      return
    }
    const saved = await fetchPlaybackState(bookId)
    beginPlayback(bookId, title, resolved, saved)
  } catch (error) {
    if (!(error instanceof AuthError)) toast('Could not start the audiobook.')
  }
}

function beginPlayback(bookId, title, manifest, saved) {
  player.active = true
  player.bookId = bookId
  player.title = title
  player.revision = saved?.revision ?? 0
  adoptManifest(manifest)

  let index = 0
  let offsetMs = 0
  if (saved) {
    const savedIndex = player.assets.findIndex((a) => a.assetId === saved.assetId)
    if (saved.manifestRevision === manifest.revision && savedIndex >= 0) {
      index = savedIndex
      offsetMs = saved.positionMs
    } else {
      toast('Saved position was for an older version. Starting from the beginning.')
    }
  }

  $('#player-title').textContent = title
  $('#player-cover').hidden = false
  $('#player-cover').onerror = () => {
    $('#player-cover').hidden = true
  }
  $('#player-cover').src = coverUrl(bookId)
  $('#player').classList.remove('hidden')
  document.body.classList.add('has-player')
  hideConflict()
  loadAsset(index, offsetMs / 1000, true)
  updatePlayerClock()
}

function loadAsset(index, seekSec, autoplay) {
  player.assetIndex = index
  player.pendingSeekSec = seekSec > 0 ? seekSec : null
  $('#player-part').textContent = `Part ${index + 1} of ${player.assets.length}`
  audio.src = assetUrl(index)
  if (autoplay) audio.play().catch(() => updateToggle())
}

function globalPosMs() {
  return Math.round((player.prefix[player.assetIndex] ?? 0) + audio.currentTime * 1000)
}

function seekToGlobal(ms) {
  if (!player.active) return
  const target = Math.min(Math.max(0, ms), player.totalMs)
  let index = 0
  for (let i = 0; i < player.assets.length; i++) {
    if (target >= player.prefix[i]) index = i
    else break
  }
  const offsetSec = (target - player.prefix[index]) / 1000
  if (index === player.assetIndex && audio.readyState > 0) {
    audio.currentTime = offsetSec
  } else {
    loadAsset(index, offsetSec, !audio.paused)
  }
  updatePlayerClock()
  savePosition()
}

function togglePlayback() {
  if (!player.active) return
  if (audio.paused) audio.play().catch(() => {})
  else audio.pause()
}

function updateToggle() {
  const playing = player.active && !audio.paused
  const button = $('#player-toggle')
  button.classList.toggle('playing', playing)
  button.setAttribute('aria-label', playing ? 'Pause' : 'Play')
}

function updatePlayerClock() {
  if (!player.active) return
  const pos = globalPosMs()
  $('#player-pos').textContent = formatTime(pos)
  if (!player.scrubbing) $('#player-slider').value = String(Math.min(pos, player.totalMs))
}

function buildPositionPayload() {
  return {
    assetId: player.assets[player.assetIndex].assetId,
    positionMs: Math.round(audio.currentTime * 1000),
    capturedAt: new Date().toISOString(),
    operationId: crypto.randomUUID(),
    baseRevision: player.revision ?? 0,
    manifestRevision: player.manifestRevision,
  }
}

async function savePosition() {
  if (
    !player.active ||
    !state.user ||
    !player.assets[player.assetIndex] ||
    player.conflictTargetMs != null ||
    player.pendingSeekSec != null ||
    !audio.readyState ||
    audio.error
  )
    return
  if (player.saving) {
    player.saveQueued = true
    return
  }
  const bookId = player.bookId
  player.saving = true
  try {
    const res = await api(`/audiobooks/${encodeURIComponent(player.bookId)}/playback-state`, {
      method: 'PUT',
      ...jsonBody(buildPositionPayload()),
    })
    if (player.bookId !== bookId || !player.active) return
    if (res.ok) {
      const latest = await res.json().catch(() => null)
      if (latest?.revision != null) player.revision = latest.revision
    } else if (res.status === 409) {
      await resolveConflict(res)
    } else if (res.status === 412) {
      await resolveManifestChange()
    }
  } catch (error) {
    if (error instanceof AuthError) return
  } finally {
    player.saving = false
    if (player.saveQueued && player.active) {
      player.saveQueued = false
      savePosition()
    }
  }
}

async function resolveConflict(res) {
  let remote = await res.json().catch(() => null)
  if (remote?.errorCode === 'PLAYBACK_RESET') {
    await stopPlayer(false)
    toast('Listening was reset on another device.')
    return
  }
  if (remote?.revision == null) {
    remote = await fetchPlaybackState(player.bookId).catch(() => null)
  }
  if (!remote || remote.revision == null) return
  player.revision = remote.revision
  const index = player.assets.findIndex((a) => a.assetId === remote.assetId)
  const remoteGlobal = index >= 0 ? player.prefix[index] + remote.positionMs : null
  if (remoteGlobal != null) {
    player.conflictTargetMs = remoteGlobal
    audio.pause()
    $('#player-conflict-text').textContent = `Another device saved a position at ${formatTime(remoteGlobal)}.`
    $('#player-conflict').classList.remove('hidden')
  }
}

async function resolveManifestChange() {
  await stopPlayer(false)
  toast('The audio files changed. Reopen this book to load the new edition.')
}

function hideConflict() {
  player.conflictTargetMs = null
  $('#player-conflict').classList.add('hidden')
}

async function stopPlayer(save) {
  if (!player.active) return
  if (save) {
    reportTime()
    await savePosition()
  }
  player.active = false
  player.saveQueued = false
  clearInterval(player.saveTimer)
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  hideConflict()
  $('#player').classList.add('hidden')
  document.body.classList.remove('has-player')
}

audio.addEventListener('loadedmetadata', () => {
  if (player.pendingSeekSec != null) {
    audio.currentTime = player.pendingSeekSec
    player.pendingSeekSec = null
  }
})

audio.addEventListener('timeupdate', updatePlayerClock)

let listeningSince
function reportTime() {
  if (!listeningSince) return
  const { fileId, start, user } = listeningSince
  listeningSince = null
  const durationSeconds = Math.floor((Date.now() - start) / 1000)
  if (!durationSeconds || state.user !== user) return
  const event = {
    sessionId: crypto.randomUUID(),
    source: 'browser',
    sessionType: 'listen',
    durationSeconds,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date().toISOString(),
  }
  api('/books/files/' + fileId + '/sessions', { method: 'POST', keepalive: true, ...jsonBody(event) }).catch(
    () => {},
  )
}
audio.addEventListener('playing', () => {
  if (!listeningSince && player.active)
    listeningSince = { fileId: player.assets[player.assetIndex].fileId, start: Date.now(), user: state.user }
})
for (const event of ['pause', 'waiting', 'ended', 'emptied']) audio.addEventListener(event, reportTime)
window.addEventListener('pagehide', reportTime)

audio.addEventListener('play', () => {
  updateToggle()
  clearInterval(player.saveTimer)
  player.saveTimer = setInterval(savePosition, 20000)
})

audio.addEventListener('pause', () => {
  updateToggle()
  clearInterval(player.saveTimer)
  if (player.active) savePosition()
})

audio.addEventListener('ended', () => {
  if (!player.active) return
  if (player.assetIndex + 1 < player.assets.length) {
    loadAsset(player.assetIndex + 1, 0, true)
    savePosition()
  } else {
    updateToggle()
    toast('Audiobook finished.')
  }
})

audio.addEventListener('error', () => {
  if (player.active && audio.getAttribute('src')) toast('The audio stream failed.')
  updateToggle()
})

function wireEvents() {
  $('#login-form').addEventListener('submit', submitLogin)
  $('#logout-btn').addEventListener('click', submitLogout)
  window.addEventListener('hashchange', () => {
    state.navigatedWithin = true
    renderRoute()
  })

  const searchInput = $('#library-search')
  let searchTimer
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(applySearch, 300)
  })
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      clearTimeout(searchTimer)
      applySearch()
    }
  })

  $('#pager-prev').addEventListener('click', () => {
    if (state.library.page > 0) {
      state.library.page -= 1
      loadLibrary()
    }
  })
  $('#pager-next').addEventListener('click', () => {
    const last = Math.ceil(state.library.total / PAGE_SIZE) - 1
    if (state.library.page < last) {
      state.library.page += 1
      loadLibrary()
    }
  })

  $('#detail-back').addEventListener('click', () => {
    if (state.navigatedWithin) history.back()
    else location.hash = '#/library'
  })

  $('#player-toggle').addEventListener('click', togglePlayback)
  $('#player-back').addEventListener('click', () => seekToGlobal(globalPosMs() - 15000))
  $('#player-fwd').addEventListener('click', () => seekToGlobal(globalPosMs() + 30000))
  $('#player-close').addEventListener('click', () => stopPlayer(true))

  const slider = $('#player-slider')
  slider.addEventListener('input', () => {
    player.scrubbing = true
    $('#player-pos').textContent = formatTime(Number(slider.value))
  })
  slider.addEventListener('change', () => {
    player.scrubbing = false
    seekToGlobal(Number(slider.value))
  })

  $('#conflict-jump').addEventListener('click', () => {
    const target = player.conflictTargetMs
    hideConflict()
    if (target != null) seekToGlobal(target)
  })
  $('#conflict-stay').addEventListener('click', () => {
    hideConflict()
    savePosition()
  })

  document.addEventListener('keydown', (event) => {
    if (event.code === 'Space' && player.active && event.target === document.body) {
      event.preventDefault()
      togglePlayback()
    }
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && player.active) savePosition()
  })

  window.addEventListener('pagehide', () => {
    if (
      !player.active ||
      !state.user ||
      !player.assets[player.assetIndex] ||
      player.conflictTargetMs != null ||
      player.pendingSeekSec != null ||
      !audio.readyState ||
      audio.error
    )
      return
    if (player.saving) return
    fetch(`${API}/audiobooks/${encodeURIComponent(player.bookId)}/playback-state`, {
      method: 'PUT',
      keepalive: true,
      ...jsonBody(buildPositionPayload()),
    }).catch(() => {})
  })
}

let room
async function loadRoom(id) {
  const user = state.user
  if (room?.id !== Number(id)) $('#comment').value = ''
  $('#discussion').hidden = true
  $('#room-actions').replaceChildren()
  $('#room-name').textContent = ''
  $('#room-status').textContent = 'Loading…'
  room = null
  try {
    const value = await apiJson('/clubs/' + id)
    if (user !== state.user || parseHash().id !== id) return
    room = value
    clubActions(room, loadRoom)
    $('#room-name').textContent = room.name
    const pick = room.current
    $('#room-status').textContent = room.restricted
      ? 'You no longer have access to this title.'
      : pick
        ? ''
        : 'There is no current read.'
    if (!pick) return
    $('#discussion').hidden = false
    $('#pick-title').textContent = pick.title
    $('#pick-title').href = '#/book/' + pick.bookId
    $('#progress').value = String(pick.progress)
    $('#comment-label').textContent = 'Share at ' + pick.progress + '%'
    $('#meeting').textContent = pick.meeting
      ? 'Next meeting · ' + new Date(pick.meeting.startsAt).toLocaleString()
      : room.readers + (room.readers === 1 ? ' reader' : ' readers')
    $('#posts').replaceChildren(
      ...pick.posts
        .sort((a, b) => b.id - a.id)
        .map((post) => {
          const article = document.createElement('article')
          const byline = document.createElement('strong')
          byline.textContent = post.author + ' · ' + post.checkpoint + '%'
          const content = document.createElement('p')
          content.textContent = post.body
          article.append(byline, content)
          return article
        }),
    )
  } catch {
    $('#room-status').textContent = 'Unable to load this discussion.'
  }
}

async function discuss(action, fields) {
  const current = room
  if (!current?.current) return
  const checkpoint = Number($('#progress').value)
  $('#progress').disabled = true
  $('#post button').disabled = true
  try {
    const response = await api('/clubs/' + current.id + '/' + action, {
      method: 'POST',
      ...jsonBody({ pickId: current.current.id, checkpoint, ...fields }),
    })
    if (!response.ok) throw new Error()
    if (current !== room) return
    if (action === 'discuss') $('#comment').value = ''
    await loadRoom(String(current.id))
  } catch {
    $('#progress').value = String(current.current.progress)
    toast('Unable to save. Please reload the discussion.')
  } finally {
    $('#progress').disabled = false
    $('#post button').disabled = false
  }
}
$('#progress').addEventListener('change', () => discuss('checkpoint', {}))
$('#post').addEventListener('submit', (event) => {
  event.preventDefault()
  discuss('discuss', { body: $('#comment').value.trim() })
})

async function boot() {
  for (let half = 1; half <= 10; half++) {
    const stars = half / 2
    $('#book-rating').append(new Option(stars + (stars === 1 ? ' star' : ' stars'), String(stars)))
  }
  wireEvents()
  try {
    const res = await fetch(`${API}/auth/me`)
    if (res.ok) {
      state.user = await res.json()
      enterApp()
      return
    }
  } catch {
    toast('Could not reach the server.')
  }
  showLogin('')
}

const smart = smartShelves({ apiJson, api, jsonBody, state, loadLibrary, toast, parseHash })

const { showShelf, mutate, editNote, clubActions } = shelves({
  $,
  apiJson,
  api,
  jsonBody,
  state,
  toast,
  buildBookCard,
  buildHearthCard,
  loadLibrary,
  parseHash,
  syncShelfButtons,
  renderSmartDrawer: smart.renderDrawer,
})
boot()
