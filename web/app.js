import { ratingLines } from './provider-ratings.js'
import { clubRoom } from './club-room.js'
import { shelves } from './shelves.js'
import { smartShelves } from './smart-shelves.js'
import { journalEditor } from './journal.js'
import { libraryTools } from './library-tools.js'
import { podcasts } from './podcasts.js'
import { listeningHistory } from './listening-history.js'
import { personalDashboard } from './personal-dashboard.js'
import { audioTools } from './audio-tools.js'
import { audioExportDialog } from './audio-export.js'
import { hostedFeeds } from './hosted-feeds.js'
import { filingDialog } from './filing.js'
import { bookRelocation } from './relocate-books.js'
import { showCopies } from './record-merges.js'
import { duplicateReview } from './duplicate-review.js'
import { uploadDialog } from './uploads.js'
import { apiKeys } from './api-keys.js'
import { playerSessions } from './player-sessions.js'
import { signInConnection } from './sign-in-connection.js'
import { administration } from './admin.js'
import { bookMatch } from './book-match.js'
import { embeddedMetadata } from './embedded-metadata.js'
import { bookDeliveryDialog } from './book-delivery.js'
import { bookRequestDialog } from './book-requests.js'
import { libraryUpdates } from './library-updates.js'
import { pendingWrites } from './pending-writes.js'
import { collectionDialog } from './collections.js'
import { playlistDialog } from './playlist.js'
import { contributorBrowser } from './contributors.js'
import { issueBrowser } from './issue-rack.js'
import { seriesBrowser } from './series.js'
import { catalogTable } from './catalog-table.js'
import { editionPanel } from './editions.js'
import { customFields } from './custom-fields.js'
import { openChapterEditor } from './chapter-editor.js'
import { coverSearch } from './cover-search.js'
import { renderCredits } from './comic-credits.js'
import { fetchAudioWindow, windowStartMs } from './audio-window.js'
const API = new URL('api/v1', document.baseURI).pathname
const PAGE_SIZE = 24
const browserFormats = new Set(['epub', 'kepub', 'pdf', 'cbz', 'cbr', 'cb7'])

const $ = (sel, root = document) => root.querySelector(sel)

class AuthError extends Error {}

const state = {
  user: null,
  library: { query: '', tags: [], facets: {}, exclude: {}, ranges: {}, page: 0, total: 0, seq: 0 },
  detail: { id: null, seq: 0 },
  navigatedWithin: false,
}

function jsonBody(data) {
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
}

async function api(path, options = {}) {
  const handle = offlineWrites.track(path, options)
  const headers = new Headers(options.headers)
  if (state.user) headers.set('X-Enve-Account-Id', state.user.id)
  let res
  try {
    res = await fetch(API + path, { ...options, redirect: options.redirect ?? 'error', headers })
  } catch (cause) {
    offlineWrites.failed(handle)
    if (handle) throw queuedError(cause)
    throw cause
  }
  const result = offlineWrites.settle(handle, res)
  if (res.status === 401) {
    handleSignedOut()
    throw new AuthError('signed out')
  }
  if (handle && result === 'retry') {
    res.body?.cancel().catch(() => {})
    throw queuedError(new Error(`request failed (${res.status})`))
  }
  return res
}

async function apiJson(path, options) {
  const res = await api(path, options)
  if (!res.ok) throw Object.assign(new Error(`request failed (${res.status})`), { status: res.status, response: res })
  return res.json()
}

const fields = customFields({ apiJson, jsonBody, state })
const editions = editionPanel({ apiJson, jsonBody, state, toast, mountCover })
const audioExport = audioExportDialog({ $, api, jsonBody, base: API })
const coverFinder = coverSearch({ apiJson, jsonBody })

let browserStorage
try { browserStorage = globalThis.localStorage } catch {}
const offlineWrites = pendingWrites({
  storage: browserStorage,
  scope: API,
  send(path, options, owner) {
    const headers = { ...options.headers, 'X-Enve-Account-Id': owner }
    const timeout = AbortSignal.timeout(8000)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    return fetch(API + path, { ...options, headers, signal })
  },
})
let pendingReplay

function queuedError(cause) {
  if (navigator.onLine && !pendingReplay) pendingReplay = setTimeout(flushPendingWrites, 5000)
  const error = new Error('Saved in this browser for retry', { cause })
  error.queued = true
  return error
}

async function flushPendingWrites() {
  clearTimeout(pendingReplay)
  pendingReplay = undefined
  if (!state.user || !navigator.onLine) return
  const account = state.user
  const { remaining, stalled } = await offlineWrites.flush()
  if (account !== state.user) return
  if (stalled === 'auth') handleSignedOut()
  else if (remaining && stalled === 'retry' && !pendingReplay) pendingReplay = setTimeout(flushPendingWrites, 20000)
}

window.addEventListener('online', flushPendingWrites)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) flushPendingWrites()
})

let toastTimer
function toast(message) {
  const el = $('#toast')
  el.textContent = message
  el.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4200)
}

function openHistory(id, title) {
  const account = state.user
  const dialog = $('#reading-history')
  const list = $('#history-entries')
  const status = $('#history-count')
  const older = $('#history-older')
  const newer = $('#history-newer')
  const size = 6
  const controller = new AbortController()
  const { signal } = controller
  const current = () => !signal.aborted && state.user === account && state.detail.id === id && dialog.open
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  function entry(item) {
    const row = document.createElement('li')
    const label = document.createElement('strong')
    const time = document.createElement('time')
    const total = document.createElement('span')
    const mode = item.sessionType === 'listen' ? 'Listening' : 'Reading'
    label.textContent = [mode, item.source, item.format?.toUpperCase()].filter(Boolean).join(' · ')
    time.dateTime = item.startedAt
    time.textContent = date.format(new Date(item.startedAt))
    if (item.endProgress != null) time.textContent += ' · ' + toPercent(item.endProgress) + '%'
    total.textContent = formatTime(item.durationSeconds * 1000)
    row.append(label, time, total)
    return row
  }
  async function load(page) {
    older.disabled = newer.disabled = true
    status.textContent = 'Loading…'
    try {
      const result = await apiJson('/books/' + id + '/sessions?page=' + page + '&pageSize=' + size, { signal })
      if (!current()) return
      list.replaceChildren(...result.items.map(entry))
      status.textContent = result.total ? page + ' of ' + Math.ceil(result.total / size) : 'No sessions yet'
      newer.disabled = page === 1
      older.disabled = page * size >= result.total
      newer.onclick = () => load(page - 1)
      older.onclick = () => load(page + 1)
    } catch {
      if (current()) status.textContent = 'Could not load history'
    }
  }
  dialog.onclose = () => {
    if (dialog.open) return
    controller.abort()
    list.replaceChildren()
    $('#history-book').textContent = ''
    older.onclick = newer.onclick = dialog.onclose = null
  }
  $('#history-book').textContent = title
  dialog.showModal()
  load(1)
}

const coverTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const maxCoverBytes = 4 * 1024 * 1024
const coverErrors = {
  403: 'You don’t have permission to change this cover.',
  412: 'The cover changed elsewhere. Review it and select your image again.',
  413: 'This image is larger than 4 MiB.',
  429: 'Another cover upload is in progress. Try again shortly.',
  422: 'This image couldn’t be used. Choose another PNG, JPEG or WebP file.',
}
let coverEditor = null

function syncCoverEditor(id, book) {
  if (coverEditor?.id !== id) return
  if (!book.coverArt) return $('#cover-dialog').close()
  if (coverEditor.busy) return
  if (coverEditor.book.coverArt.revision === book.coverArt.revision) {
    if (Boolean(coverEditor.book.coverArt.searchProviders) !== Boolean(book.coverArt.searchProviders)) coverEditor.render(book)
    return
  }
  $('#cover-status').textContent = coverErrors[412]
  coverEditor.render(book)
}

function openCoverEditor(id, book) {
  const dialog = $('#cover-dialog')
  if (dialog.open) return
  const account = state.user
  const controller = new AbortController()
  const { signal } = controller
  const input = $('#cover-file')
  const save = $('#cover-save')
  const reset = $('#cover-reset')
  const close = $('#cover-close')
  const status = $('#cover-status')
  const current = $('#cover-current')
  const preview = $('#cover-preview')
  const previewImage = preview.querySelector('img')
  const editor = { id, book, file: null, url: null, busy: false }
  const live = () => !signal.aborted && state.user === account && state.detail.id === id && dialog.open

  function refresh() {
    const art = editor.book.coverArt
    save.disabled = editor.busy || !editor.file
    input.disabled = reset.disabled = close.disabled = editor.busy
    reset.hidden = !art.custom
    reset.textContent = art.source === 'folder' ? 'Restore folder cover' : art.original ? 'Restore embedded cover' : 'Remove custom cover'
    coverFinder.lock(editor.busy)
  }
  function choose(file, source) {
    if (editor.url) URL.revokeObjectURL(editor.url)
    editor.file = file
    editor.url = file && URL.createObjectURL(file)
    preview.classList.toggle('cover-missing', !file)
    if (file) previewImage.src = editor.url
    else previewImage.removeAttribute('src')
    previewImage.alt = file ? 'New cover preview' : ''
    $('#cover-preview-label').textContent = file && source ? 'New · ' + source : 'New'
    refresh()
  }
  editor.render = updated => {
    if (updated) {
      editor.book = updated
      input.value = ''
      search(updated)
      choose(null)
    }
    const art = editor.book.coverArt
    const audio = art.kind === 'audio'
    $('#cover-dialog-book').textContent = editor.book.title
    current.classList.toggle('cover-square', audio)
    preview.classList.toggle('cover-square', audio)
    mountCover(current, id, editor.book.title, audio, editor.book.hasCover)
    current.querySelector('img').alt = 'Current cover'
    $('#cover-current-label').textContent = art.custom ? 'Current · custom' : art.source === 'folder' ? 'Current · folder' : art.original ? 'Current · embedded' : 'Current'
    $('#cover-hint').textContent = 'PNG, JPEG or WebP, up to 4 MiB.' + (audio ? ' Audiobook covers are cropped to a centered square.' : '')
    refresh()
  }

  async function send(method) {
    const art = editor.book.coverArt
    editor.busy = true
    refresh()
    status.textContent = method === 'PUT' ? 'Saving cover…' : 'Updating cover…'
    try {
      await apiJson('/books/' + encodeURIComponent(id) + '/cover', {
        method,
        signal,
        headers: { 'If-Match': '"' + art.revision + '"' },
        body: method === 'PUT' ? editor.file : undefined,
      })
      if (!live()) return
      lastCoverEdit = { id: String(id), version: Date.now().toString(36) }
      toast(method === 'PUT' ? 'Cover updated.' : art.original ? 'Original cover restored.' : 'Custom cover removed.')
      dialog.close()
      if (player.active && String(player.bookId) === String(id)) {
        $('#player-cover').hidden = false
        $('#player-cover').src = coverUrl(id, true)
      }
      loadDetail(id)
    } catch (error) {
      if (error instanceof AuthError || !live()) return
      editor.busy = false
      const known = method === 'PUT' || error.status !== 422 ? coverErrors[error.status] : null
      status.textContent = known ?? (method === 'PUT' ? 'Could not save the cover.' : 'Could not reset the cover.')
      refresh()
      if (error.status === 412) {
        input.value = ''
        coverFinder.release()
        choose(null)
        lastCoverEdit = { id: String(id), version: Date.now().toString(36) }
        loadDetail(id)
      }
    }
  }

  input.onchange = () => {
    const file = input.files[0] ?? null
    status.textContent = ''
    coverFinder.release()
    if (file && (!coverTypes.has(file.type) || !file.size || file.size > maxCoverBytes)) {
      input.value = ''
      choose(null)
      status.textContent = file.size > maxCoverBytes ? coverErrors[413] : 'Choose a PNG, JPEG or WebP image.'
      return
    }
    choose(file)
  }
  previewImage.onerror = () => {
    if (!editor.file) return
    input.value = ''
    coverFinder.release()
    choose(null)
    status.textContent = 'This image couldn’t be read. Choose another file.'
  }
  save.onclick = () => send('PUT')
  reset.onclick = () => {
    if (confirm(editor.book.coverArt.original ? 'Restore the original cover?' : 'Remove the custom cover?')) send('DELETE')
  }
  dialog.oncancel = (event) => {
    if (editor.busy) event.preventDefault()
  }
  dialog.onclose = () => {
    controller.abort()
    coverFinder.reset()
    choose(null)
    input.value = ''
    status.textContent = ''
    input.disabled = reset.disabled = close.disabled = false
    input.onchange = previewImage.onerror = save.onclick = reset.onclick = dialog.oncancel = dialog.onclose = null
    if (coverEditor === editor) coverEditor = null
  }
  coverEditor = editor
  function search(book) {
    coverFinder.open({
      id, book, live,
      choose(file) {
        input.value = ''
        status.textContent = ''
        choose(file, 'Open Library')
      },
      clear: () => choose(null),
      loading(active) {
        save.disabled = active || editor.busy || !editor.file
      },
    })
  }
  search(book)
  editor.render()
  dialog.showModal()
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

let lastCoverEdit
function coverUrl(bookId, audio = false) {
  const query = new URLSearchParams()
  if (audio) query.set('kind', 'audio')
  if (lastCoverEdit?.id === String(bookId)) query.set('v', lastCoverEdit.version)
  const search = query.toString()
  return `${API}/books/${encodeURIComponent(bookId)}/cover${search ? '?' + search : ''}`
}

function mountCover(container, bookId, title, audio = false, hasCover = true) {
  container.classList.toggle('cover-missing', !hasCover)
  const img = container.querySelector('img')
  container.dataset.binding = String(Number(bookId) % 6)
  container.querySelector('.cover-fallback').textContent = title || 'Untitled'
  if (!hasCover) return img.removeAttribute('src')
  img.onerror = () => container.classList.add('cover-missing')
  img.src = coverUrl(bookId, audio)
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
    return { view: 'read', id: segs[1], fileId: segs[2], annotation: new URLSearchParams(query).get('annotation') }
  if (segs[0] === 'club' && /^\d+$/.test(segs[1])) return {
    view: 'club', id: segs[1], archive: segs[2] === 'archive' && /^\d+$/.test(segs[3]) ? segs[3] : null,
  }
  if (segs[0] === 'book' && /^\d+$/.test(segs[1])) {
    return {
      view: 'book',
      id: decodeURIComponent(segs[1]),
      listen: new URLSearchParams(query || '').get('listen') === '1',
    }
  }
  if (segs[0] === 'listen' && segs[1] === 'podcasts') return { view: 'extra', section: 'listen', podcasts: true }
  if (segs[0] === 'listen' && segs[1] === 'history') return { view: 'extra', section: 'listen', history: true }
  if (['queue', 'clubs', 'listen', 'notebook'].includes(segs[0])) return { view: 'extra', section: segs[0] }
  if (segs[0] === 'scope' && /^\d+$/.test(segs[1])) return { view: 'library', id: null, scope: segs[1] }
  if (segs[0] === 'collection' && /^\d+$/.test(segs[1])) return { view: 'library', id: null, collection: segs[1] }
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
  const account = state.user
  const scoped = (send) => async (...args) => {
    if (state.user !== account) throw new AuthError('signed out')
    return send(...args)
  }
  $('#app-view').classList.add('is-reading')
  $('#reader-close').href = route.annotation ? '#/notebook?section=highlights' : '#/book/' + route.id
  $('#reader-title').textContent = 'Reader'
  $('#reader-contents').replaceChildren()
  $('#reader-narration').hidden = true
  $('#reader-narration-controls').hidden = true
  $('#reader-prev').disabled = $('#reader-next').disabled = $('#reader-contents').disabled = true
  $('#reader-percent').textContent = ''
  $('#reader-frame').replaceChildren()
  $('#reader-status').textContent = 'Opening book…'
  const panel = $('#reader-view')
  try {
    const book = await apiJson('/books/' + route.id)
    const file = book.files.find(({ id }) => id === Number(route.fileId))
    if (!file || !browserFormats.has(file.format) || file.folder) throw new Error()
    let annotation
    if (route.annotation) {
      if (!/^[1-9]\d*$/.test(route.annotation)) throw new Error()
      annotation = await scoped(apiJson)('/annotations/' + route.annotation)
      if (annotation.bookId !== book.id || annotation.bookFileId !== file.id) throw new Error()
    }
    const open = file.kind === 'EPUB'
      ? (await import('./generated/reader.js')).openReader
      : (await import('./paged-reader.js')).openPagedReader
    if (version !== readerRoute || !state.user) return
    activeReader = open(panel, {
      bookId: route.id,
      fileId: Number(route.fileId),
      annotation,
      title: book.title,
      apiRoot: API,
      api: scoped(api),
      apiJson: scoped(apiJson),
      jsonBody,
      layout: document.documentElement.dataset.theme,
      pauseAudiobook: () => {
        if (player.active) pauseAudiobook()
        shows.pause()
      },
    })
  } catch {
    if (version === readerRoute) $('#reader-status').textContent = route.annotation
      ? 'This highlight is unavailable in the current edition.' : 'Could not open this book.'
  }
}

async function renderRoute() {
  matcher.close()
  if (!state.user) return
  state.library.seq++
  room.close()
  catalog.close()
  listening.close()
  shows.close()
  series.close()
  issues.close()
  people.close()
  smart.stopEditing()
  editions.close()
  fields.close()
  $('#reading-history').close()
  $('#cover-dialog').close()
  const closing = releaseReader(true)
  const version = readerRoute
  if (closing) await closing.catch(() => {})
  if (version !== readerRoute || !state.user) return
  const route = parseHash()
  showView(route.view, route.section ?? (route.view === 'club' ? 'clubs' : route.view))
  if (route.view === 'read') loadReader(route)
  else if (route.view === 'hearth') loadHearth()
  else if (route.view === 'club') room.open(route)
  else if (route.view === 'extra') showShelf(route.section)
  else if (route.view === 'library') {
    if (state.library.folder !== route.id || state.library.scope !== route.scope || state.library.collection !== route.collection) {
      state.library.page = 0
      if (state.library.scope !== route.scope) {
        state.library.query = ''
        $('#library-search').value = ''
      }
    }
    state.library.folder = route.id
    state.library.scope = route.scope
    state.library.collection = route.collection
    loadLibrary()
  } else loadDetail(route.id, route.listen)
}

let loginPage
let setupRequired = false

function enrollment(show) {
  $('#enroll-form').reset()
  $('#enroll-form').hidden = !show
  $('#login-form').hidden = show
  $('#login-sso').hidden = show || !loginPage?.sso
  $('#join-reader').hidden = show || !loginPage?.invites
  $('.login-tag').textContent = !show ? 'Sign in to your account'
    : setupRequired ? 'Create the first administrator' : 'Join this library'
  $('#setup-hint').hidden = !setupRequired
  $('#enroll-code-label').textContent = setupRequired ? 'Setup code' : 'Invitation code'
  $('#enroll-contact').hidden = $('#enroll-email').disabled = setupRequired
  $('#enroll-cancel').hidden = setupRequired
  $('#enroll-submit').textContent = setupRequired ? 'Create administrator' : 'Create account'
  $('#enroll-error').hidden = true
  if (show) {
    $('#login-password').value = ''
    $('#enroll-code').focus()
  } else $('#login-username').focus()
}

$('#join-reader').onclick = () => enrollment(true)
$('#enroll-cancel').onclick = () => enrollment(false)
$('#enroll-form').onsubmit = async event => {
  event.preventDefault()
  const page = loginPage
  const error = $('#enroll-error')
  const password = $('#enroll-password').value
  error.hidden = true
  if (password !== $('#enroll-repeat').value) {
    error.textContent = 'The passwords do not match.'
    error.hidden = false
    return
  }
  const first = setupRequired
  const button = $('#enroll-submit')
  button.disabled = $('#enroll-cancel').disabled = true
  try {
    const response = await fetch(API + (first ? '/auth/setup' : '/auth/join'), {
      method: 'POST', ...jsonBody({
        username: $('#enroll-username').value.trim(), password, code: $('#enroll-code').value.trim(),
        ...(!first && { email: $('#enroll-email').value.trim() }),
      }),
    })
    if (page !== loginPage) return
    if (!response.ok) {
      const failure = await response.json()
      if (first && response.status === 409) return showLogin(failure.message)
      error.textContent = failure.message || 'Unable to create this account.'
      error.hidden = false
      return
    }
    $('#enroll-form').reset()
    const me = await fetch(API + '/auth/me')
    if (!me.ok) return showLogin('Account created. Sign in to continue.')
    state.user = await me.json()
    enterApp()
  } catch {
    error.textContent = 'Could not confirm account creation. Try signing in before using the code again.'
    error.hidden = false
  } finally {
    button.disabled = $('#enroll-cancel').disabled = false
  }
}

function showLogin(message) {
  keyManager.clear()
  playerSignIns.close()
  signIn.clear()
  releaseReader(false)?.catch(() => {})
  stopPlayer(false)
  state.user = null
  offlineWrites.stop()
  clearTimeout(pendingReplay)
  pendingReplay = undefined
  liveLibrary.stop()
  state.library.seq++
  state.detail.seq++
  $('#drawer').close()
  $('#player-connect').close()
  tools.close()
  $('#note-editor').close()
  $('#journal-editor').close()
  editions.close()
  fields.close()
  $('#reading-history').close()
  $('#cover-dialog').close()
  dashboard.close()
  listening.close()
  shows.close()
  audioExport.close()
  rssShare.close()
  filing.close()
  relocation.close()
  people.close()
  duplicates.close()
  uploads.close()
  admin.close()
  fileMetadata.close()
  matcher.close()
  delivery.close()
  series.close()
  issues.close()
  bookRequests.close()
  collections.close()
  playlist.close()
  document.querySelector('dialog.chapter-editor')?.close()
  document.querySelector('dialog.club-lists')?.close()
  $('#password-dialog').close()
  $('#password-form').reset()
  $('#note-value').value = ''
  $('#extra-body').replaceChildren()
  $('#home-search input').value = ''
  catalog.close(true)
  smart.reset()
  state.library.format = ''
  state.library.tags = []
  state.library.facets = {}
  state.library.contributor = undefined
  state.library.seriesGroup = undefined
  state.library.exclude = {}
  state.library.ranges = {}
  state.library.customField = undefined
  state.library.order = ''
  state.library.query = ''
  state.library.page = 0
  $('#library-search').value = ''
  room.close()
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
  const page = {}
  loginPage = page
  setupRequired = false
  enrollment(false)
  fetch(API + '/enve').then(response => response.ok ? response.json() : null)
    .then(info => {
      if (state.user || page !== loginPage) return
      page.invites = info?.features?.includes('reader-invitations-v1')
      setupRequired = info?.setupRequired === true
      if (setupRequired) enrollment(true)
      else $('#join-reader').hidden = !page.invites
    }).catch(() => {})
  fetch(API + '/auth/login-options')
    .then((response) => response.ok ? response.json() : null)
    .then((options) => {
      if (state.user || page !== loginPage) return
      page.sso = options?.oidcProviders?.some(provider => provider.enabled)
      $('#login-sso').hidden = !page.sso || !$('#enroll-form').hidden
    })
    .catch(() => {})
}

function handleSignedOut() {
  if (!state.user) return
  showLogin('Your session ended. Sign in again to continue.')
}

function enterApp() {
  loginPage = undefined
  $('#login-view').classList.add('hidden')
  $('#app-view').classList.remove('hidden')
  $('#user-name').textContent = state.user.username
  tools.applyPermissions(state.user)
  uploads.setPermission(state.user.canUpload)
  $('#issues-open').hidden = !state.user.standalone
  admin.setPermission(state.user.canAdminister, state.user.standalone, state.user.canMigrateMedia || state.user.canReviewTransfers)
  $('#admin-hosted-feeds').hidden = !state.user.canManageHostedFeeds
  $('#people-open').hidden = !state.user.canBrowseContributors
  $('#duplicates-open').hidden = !state.user.canReviewDuplicates
  delivery.setPermission(state.user.canEmailBooks)
  bookRequests.setPermission(state.user.canRequestBooks)
  collections.setAdmin(state.user.canAdminister)
  $('#player-sessions-open').hidden = !state.user.canManagePlayerSessions
  $('#api-keys-open').hidden = !state.user.canCreateApiKeys
  $('#sso-open').hidden = !state.user.canConnectSignIn
  $('#password-open').hidden = !state.user.canChangePassword
  offlineWrites.start(state.user.id)
  flushPendingWrites()
  liveLibrary.start()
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
  offlineWrites.stop({ discard: true })
  showLogin('')
}

let hearthRequest = 0
let catalogEmpty = Promise.resolve(false)

function showHearthEmpty(title, text, { setup = false, discover = true } = {}) {
  const user = state.user
  $('#hearth-empty-title').textContent = title
  $('#hearth-empty-text').textContent = text
  $('#hearth-setup').hidden = !setup
  $('#hearth-setup-upload-step').hidden = !user.canUpload
  $('#hearth-discover').hidden = !discover
  $('#hearth-empty').classList.remove('hidden')
}

async function loadHearth({ keepVisible = false } = {}) {
  const user = state.user
  const request = ++hearthRequest
  dashboard.refresh()
  const grid = $('#hearth-grid')
  const empty = $('#hearth-empty')
  if (!keepVisible) {
    $('#agenda').hidden = true
    $('#arrivals').hidden = true
    empty.classList.add('hidden')
    grid.replaceChildren(loadingRow())
  }
  if (!keepVisible || !$('#hearth-setup').hidden) {
    catalogEmpty = apiJson('/books/query', { method: 'POST', ...jsonBody({ groupEditions: true, pagination: { page: 0, size: 24 } }) })
      .then(({ items }) => {
        if (state.user !== user) return false
        $('#new-books').replaceChildren(...items.map(buildBookCard))
        $('#arrivals').hidden = !items.length
        requestAnimationFrame(syncShelfButtons)
        return !items.length
      })
      .catch(() => false)
  }
  try {
    const data = await apiJson('/enve/hearth')
    if (state.user !== user || request !== hearthRequest) return
    dashboard.renderGoal(data.readingGoal)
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
    if (books.length === 0) {
      const noBooks = await catalogEmpty
      if (state.user !== user || request !== hearthRequest) return
      grid.replaceChildren()
      if (!noBooks) showHearthEmpty('Your next read starts here',
        'Pick something in Discover, or open a book in Enve Book Player. Your progress will appear here.')
      else if (user.canAdminister) showHearthEmpty('Set up your library',
        'Add books, comics or audiobooks, then invite the people who read with you.', { setup: true, discover: false })
      else showHearthEmpty('Nothing on the shelves yet',
        'No books are shared with your account yet. Ask your library administrator to add some or give you access.',
        { discover: false })
      return
    }
    grid.replaceChildren()
    const [lead, ...others] = books
    empty.classList.add('hidden')
    grid.append(buildHearthCard(lead))
    if (others.length) grid.append(alsoReading(others))
  } catch (error) {
    if (error instanceof AuthError || keepVisible || request !== hearthRequest || state.user !== user) return
    grid.replaceChildren()
    showHearthEmpty('Hearth is unavailable', 'Could not load your books. Try again in a moment.')
  }
}

function buildHearthCard(book, listen = false) {
  const node = cloneTemplate('#tpl-hearth-card')
  const path = '#/book/' + book.bookId
  const cover = $('.cover', node)
  cover.href = path
  cover.setAttribute('aria-label', book.title)
  mountCover(cover, book.bookId, book.title, listen, book.hasCover)
  $('.book-title', node).textContent = book.title
  $('.byline', node).textContent = book.authors.join(', ')
  const read = $('.act-open', node)
  read.href = path
  $('span', read).textContent = book.positions.length ? 'Read' : 'Details'
  if (book.positions.length && book.readFileId) {
    if (browserFormats.has(book.readFileFormat))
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
  const playlistButton = $('#collection-playlist')
  playlistButton.hidden = true
  const share = $('#collection-rss')
  share.hidden = true
  grid.replaceChildren(loadingRow())
  try {
    const { query, page } = state.library
    const draft = smart.render()
    const { format, folder, tags, collection, facets, exclude, ranges, customField, contributor, seriesGroup, order } = state.library
    const scope = draft ? undefined : state.library.scope
    const filtered = scope || tags.length || format || customField || contributor || [facets, exclude, ranges].some(value => Object.keys(value).length)
    const sort = order ? [{ field: order.replace(/^-/, ''), dir: order.startsWith('-') ? 'desc' : 'asc' }] : undefined
    $('#formats').hidden = !!scope
    $('#library-heading').textContent = draft ? draft.name : scope ? 'Smart shelf' : collection ? 'Collection' : folder ? 'Library' : 'Discover'
    for (const button of document.querySelectorAll('#formats button'))
      button.setAttribute('aria-pressed', button.value === (format || ''))
    let request = '/books/query'
    if (scope) request = '/smart-scopes/' + scope + '/books/query'
    else if (collection) request = '/collections/' + collection + '/books/query'
    else if (folder) request = '/libraries/' + folder + '/books'
    const source = scope ? { kind: 'smart', id: Number(scope) }
      : collection ? { kind: 'collection', id: Number(collection) }
        : folder ? { kind: 'library', id: Number(folder) } : { kind: 'all' }
    const filters = scope ? { q: query, sort } : { query, format, tags, facets, exclude, ranges, customField, contributor, seriesGroup, sort }
    const table = catalog.prepare(request, { source, filters })
    const data = await apiJson(request, {
      method: 'POST', ...jsonBody({ ...filters, groupEditions: !table, pagination: { page, size: PAGE_SIZE } }),
    })
    if (seq !== state.library.seq) return
    if (data.scope) $('#library-heading').textContent = data.scope.name
    if (data.collection) {
      const { id, name, isOwner } = data.collection
      $('#library-heading').textContent = name
      playlistButton.hidden = !data.collection.playlist
      playlistButton.onclick = () => playlist.open(id)
      share.hidden = !isOwner || !state.user.canHostFeeds
      share.onclick = () => rssShare.open({ kind: 'collection', id, title: name })
    }
    if (folder && data.items.length) $('#library-heading').textContent = data.items[0].libraryName
    state.library.total = data.total ?? 0
    if (page && page * PAGE_SIZE >= state.library.total) {
      state.library.page = Math.max(0, Math.ceil(state.library.total / PAGE_SIZE) - 1)
      return loadLibrary()
    }
    grid.replaceChildren()
    updateLibraryMeta()
    const items = data.items ?? []
    if (items.length === 0) {
      pager.classList.add('hidden')
      $('#library-empty-title').textContent = query || filtered ? 'No matches' : 'Empty shelves'
      $('#library-empty-text').textContent = query
        ? `Nothing here matches “${query}”. Try another title or author.`
        : filtered
          ? 'No books match these shelf filters.'
          : collection ? 'Add a book to this collection from its details page.' : 'Add books on the server and they will appear here.'
      empty.classList.remove('hidden')
      return
    }
    if (table) catalog.render(items)
    else for (const item of items) grid.append(buildBookCard(item))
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
  mountCover(node.querySelector('.cover'), item.id, item.title, false, item.hasCover)
  node.querySelector('.book-title').textContent = item.title
  node.querySelector('.book-authors').textContent = (item.authors ?? []).join(', ')
  const badges = node.querySelector('.badges')
  const formats = [...new Set((item.files ?? []).map((f) => f.format?.toUpperCase()).filter(Boolean))]
  if (item.editionCount > 1) {
    const count = document.createElement('span')
    count.className = 'badge'
    count.textContent = item.editionCount + ' editions'
    badges.append(count)
  }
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
    showCopies(book)
    editions.show(book)
    fields.show(book)
    const manifest = book.files?.some((f) => f.kind === 'AUDIOBOOK') ? await fetchManifest(id) : null
    if (seq !== state.detail.seq) return
    await renderListenSection(id, book.title, manifest, book.chapterLookup)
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
  $('#book-people').hidden = !state.user.canBrowseContributors
  $('#book-people').onclick = () => people.open({ bookId: Number(id) })
  const byline = $('#detail-authors')
  byline.textContent = (book.authors ?? []).map((a) => a.name).join(', ')
  const narrators = book.files?.some((f) => f.kind === 'AUDIOBOOK') ? book.narrators ?? [] : []
  if (narrators.length) {
    if (byline.textContent) byline.append(document.createElement('br'))
    byline.append('Narrated by ' + narrators.join(', '))
  }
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
  $('#book-journal').onclick = () => openJournal(id, book.title)
  $('#book-history').onclick = () => openHistory(id, book.title)
  $('#book-file-copy').hidden = !state.user.canFileBooks || !book.files?.length
  $('#book-file-copy').onclick = () => filing.open([Number(id)])
  $('#book-move').hidden = !state.user.canRelocateBooks || !book.files?.length
  $('#book-move').onclick = () => relocation.open([Number(id)])
  $('#embedded-open').hidden = !book.canEmbedMetadata
  $('#embedded-open').onclick = () => fileMetadata.open(book)
  $('#match-book').hidden = !state.user.standalone || !state.user.canEditMetadata ||
    !book.files?.some(file => ['EPUB', 'PDF', 'AUDIOBOOK'].includes(file.kind))
  $('#match-book').onclick = () => matcher.open(book)
  $('#metadata-open').hidden = !state.user.canEditMetadata
  $('#metadata-open').onclick = () => tools.openMetadataEditor(id, book)
  $('#cover-open').hidden = !book.coverArt
  $('#cover-open').onclick = () => openCoverEditor(id, book)
  syncCoverEditor(id, book)
  $('#metadata-refresh-book').hidden = !state.user.canAdminister
  $('#metadata-refresh-book').onclick = () => admin.openMetadata(book)
  delivery.showBook(book, state.user.canEmailBooks)
  collections.showBook(book)
  const ratings = ratingLines(book)
  $('#provider-ratings').hidden = !ratings.length
  $('#provider-ratings div').replaceChildren(...ratings.map(text => {
    const line = document.createElement('div')
    line.textContent = text
    return line
  }))
  renderCredits($('#comic-credits'), book)
  const description = (book.description ?? '').trim()
  $('#detail-description').textContent = description || 'No description yet.'
  mountCover($('#detail-cover-box'), id, book.title, false, book.hasCover)
  const list = $('#detail-files')
  list.replaceChildren()
  const files = book.files ?? []
  $('#files-section').classList.toggle('hidden', files.length === 0)
  for (const file of files) if (!file.folder) list.append(buildFileRow(id, file))
  const readable = files.filter((file) => !file.folder && browserFormats.has(file.format))
  const read = $('#open-book')
  read.hidden = readable.length === 0
  if (readable.length) read.href = '#/read/' + id + '/' + readable[0].id
  $('#files-section').classList.toggle('hidden', !list.childElementCount)
  $('#listen-section').classList.add('hidden')
}

const openJournal = journalEditor({ apiJson, api, jsonBody })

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
  if (file.sourceFormat && file.sourceFilename) {
    const original = document.createElement('a')
    original.className = 'btn btn-ghost btn-small'
    original.href = link.href + '?original=true'
    original.setAttribute('download', file.sourceFilename)
    original.textContent = 'Original ' + file.sourceFormat.toUpperCase()
    original.setAttribute('aria-label', 'Download original ' + file.sourceFilename)
    original.title = file.sourceFilename
    link.after(original)
  }
  if (browserFormats.has(file.format)) {
    const open = document.createElement('a')
    open.className = 'btn btn-ghost btn-small'
    open.href = '#/read/' + bookId + '/' + file.id
    open.textContent = 'Read ' + file.format.toUpperCase()
    link.before(open)
    if (state.user.canSyncKoReader) {
      const ko = document.createElement('button')
      ko.type = 'button'
      ko.className = 'btn btn-ghost btn-small'
      ko.textContent = 'Link to KOReader'
      ko.onclick = () => tools.linkKOReader(bookId, file)
      link.before(ko)
    }
  }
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

async function renderListenSection(id, title, manifest, chapterLookup) {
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
  const edit = $('#listen-chapters')
  edit.hidden = !state.user?.canEditMetadata
  const user = state.user
  edit.onclick = () => openChapterEditor({
    bookId: id, title, manifest, chapterLookup,
    apiJson: (path, options) => {
      if (state.user !== user) throw new AuthError()
      return apiJson(path, options)
    },
    onManifest(updated, saved) {
      if (state.user !== user) return
      manifest = updated
      if (player.active && player.bookId === id && player.manifestRevision === updated.revision)
        player.chapters = updated.chapters
      if (saved) toast(updated.chaptersEdited ? 'Chapters saved.' : 'Original chapters restored.')
    },
  })
  const exportButton = $('#listen-export')
  exportButton.hidden = !state.user?.canExportAudio
  exportButton.onclick = () => audioExport.open(id)
  const share = $('#listen-rss')
  share.hidden = !state.user.canHostFeeds
  share.onclick = () => rssShare.open({ kind: 'book', id: Number(id), title })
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
  saving: null,
  saveQueued: false,
  saveTimer: null,
  conflictTargetMs: null,
}

const audio = new Audio()
audio.preload = 'auto'

let assetLoad = null
const held = () => assetLoad != null && assetLoad.phase !== 'direct' && assetLoad.phase !== 'window'
const windowBaseSec = () => assetLoad?.phase === 'window' ? assetLoad.window.startSec : 0

function assetPath(index) {
  const assetId = player.assets[index].assetId
  return `/audiobooks/${encodeURIComponent(player.bookId)}/assets/${encodeURIComponent(assetId)}`
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

function cancelCompatible() {
  assetLoad?.controller?.abort()
  releaseWindow(assetLoad)
  $('#player-status').textContent = ''
}

function releaseWindow(load) {
  if (!load?.window?.url) return
  URL.revokeObjectURL(load.window.url)
  load.window.url = null
}

function startFallback(load) {
  load.fellBack = true
  load.resumeSec = player.pendingSeekSec ?? audio.currentTime
  player.pendingSeekSec = null
  prepareCompatible(load, true)
}

function holdLoad(load, phase, message) {
  load.phase = phase
  load.controller = null
  $('#player-status').textContent = ''
  if (!audio.paused) audio.pause()
  load.wantPlay = false
  updateToggle()
  toast(message)
}

async function prepareCompatible(load, verifyAccess = false) {
  const controller = new AbortController()
  const { signal } = controller
  const user = state.user
  const path = assetPath(load.index)
  const current = () => assetLoad === load && player.active && state.user === user && !signal.aborted
  load.controller?.abort()
  load.controller = controller
  load.phase = 'preparing'
  updateToggle()
  try {
    if (verifyAccess) {
      const head = await api(path + '/content', { method: 'HEAD', headers: { Range: 'bytes=0-0' }, signal })
      if (!current()) return
      if (!head.ok) throw new Error(`access check failed (${head.status})`)
    }
    $('#player-status').textContent = 'Preparing compatible audio…'
    let res = await api(path + '/compatible', { method: 'POST', signal })
    for (let delay = 1000; ; delay = Math.min(delay * 1.5, 5000)) {
      if (!current()) return
      const windowed = load.phase === 'window'
      if (res.status === 429) {
        await res.body?.cancel()
        if (current() && !windowed) holdLoad(load, 'busy', 'The server is busy preparing audio. Press Play to try again.')
        return
      }
      if (!res.ok) {
        const error = await res.json().catch(() => null)
        if (!current()) return
        if (windowed) {
          if (res.status !== 403 && res.status !== 404) return
          load.resumeSec = assetSec()
          releaseWindow(load)
        }
        holdLoad(load, 'failed', error?.message || 'Could not prepare compatible audio.')
        return
      }
      const job = await res.json()
      if (!current()) return
      if (job.state === 'ready') break
      if (job.state !== 'preparing') throw new Error(`compatible audio ${job.state}`)
      if (load.phase === 'preparing' && !load.windowFailed && Number.isFinite(job.windowMs) && job.windowMs > 0) {
        if ((await playWindow(load, path, job.windowMs, signal, current)) === 'full') break
        if (!current()) return
      }
      await wait(load.phase === 'window' ? 10000 : delay, signal)
      res = await api(path + '/compatible', { signal })
    }
  } catch (error) {
    if (current() && load.phase !== 'window' && !(error instanceof AuthError)) holdLoad(load, 'failed', 'The audio stream failed.')
    return
  }
  load.controller = null
  load.fullReady = true
  if (load.phase !== 'window') playCompatibleSource(load)
}

function playCompatibleSource(load, url, startSec = 0) {
  if (!url) releaseWindow(load)
  $('#player-status').textContent = ''
  load.phase = url ? 'window' : 'direct'
  player.pendingSeekSec = load.resumeSec > startSec ? load.resumeSec - startSec : null
  audio.src = url ?? API + assetPath(load.index) + '/compatible/content'
  if (load.wantPlay) {
    audio.play().catch((error) => {
      if (error.name === 'NotAllowedError' && assetLoad === load) toast('Compatible audio is ready. Press Play to continue.')
      updateToggle()
    })
  }
  updateToggle()
}

async function playWindow(load, path, windowMs, signal, current) {
  const durationMs = player.assets[load.index].durationMs
  for (;;) {
    const startMs = windowStartMs(load.resumeSec, durationMs)
    let result
    try {
      result = await fetchAudioWindow({ api, jsonBody, wait, path, startMs, signal })
    } catch (error) {
      if (error instanceof AuthError || signal.aborted) throw error
      result = { failed: true }
    }
    if (!current()) {
      if (result.url) URL.revokeObjectURL(result.url)
      return
    }
    if (result.full) return 'full'
    if (result.failed) {
      load.windowFailed = true
      return
    }
    if (windowStartMs(load.resumeSec, durationMs) !== startMs) {
      URL.revokeObjectURL(result.url)
      continue
    }
    const startSec = startMs / 1000
    load.window = {
      url: result.url,
      startSec,
      endSec: Math.min(startMs + windowMs, durationMs) / 1000,
      last: startMs + windowMs >= durationMs,
    }
    playCompatibleSource(load, result.url, startSec)
    return
  }
}

function leaveWindow(load, resumeSec, wantPlay) {
  load.resumeSec = resumeSec
  load.wantPlay = wantPlay
  player.pendingSeekSec = null
  if (load.fullReady) {
    playCompatibleSource(load)
    return
  }
  releaseWindow(load)
  load.phase = 'preparing'
  audio.pause()
  prepareCompatible(load)
}

function seekWindow(load, offsetSec) {
  const rel = offsetSec - load.window.startSec
  if (rel < 0 || offsetSec > load.window.endSec || (offsetSec === load.window.endSec && !load.window.last))
    leaveWindow(load, offsetSec, playIntended())
  else if (audio.readyState > 0) audio.currentTime = rel
  else player.pendingSeekSec = rel
}

function pauseAudiobook() {
  if (assetLoad) assetLoad.wantPlay = false
  audio.pause()
  updateToggle()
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

let playIntent = 0
let sequence = null

async function playEntry(id, index, revision, signal, advancing = false) {
  const intent = ++playIntent
  const user = state.user
  const guard = () => {
    signal?.throwIfAborted()
    if (playIntent !== intent || state.user !== user) throw new DOMException('Cancelled', 'AbortError')
  }
  const page = await apiJson('/collections/' + id + '/playlist?page=' + Math.floor(index / 25), { signal })
  guard()
  if (page.revision !== revision) throw Object.assign(new Error('Playlist changed.'), { status: 409 })
  const item = page.items.find(row => row.index === index)
  if (!item?.audio) throw new Error('This playlist entry has no audio.')
  const manifest = await fetchManifest(item.bookId)
  guard()
  if (!manifest?.assets?.length) throw new Error('The audio is unavailable.')
  if (advancing && !audio.ended) return
  if (player.active) await stopPlayer(true, intent)
  guard()
  const saved = await fetchPlaybackState(item.bookId)
  guard()
  sequence = { id, revision, next: item.nextAudio, index, total: page.total }
  const last = manifest.assets.reduce((a, b) => a.sequence > b.sequence ? a : b)
  const finished = saved?.assetId === last.assetId && saved.positionMs >= last.durationMs - Math.min(250, last.durationMs / 10)
  beginPlayback(item.bookId, item.title, manifest, saved, finished)
}

async function openAudiobook(bookId, title, manifest) {
  const intent = ++playIntent
  try {
    if (player.active) await stopPlayer(true, intent)
    if (intent !== playIntent) return
    const resolved = manifest ?? (await fetchManifest(bookId))
    if (!resolved || !resolved.assets?.length) {
      toast('No audiobook is available for this title.')
      return
    }
    const saved = await fetchPlaybackState(bookId)
    if (intent === playIntent) beginPlayback(bookId, title, resolved, saved)
  } catch (error) {
    if (!(error instanceof AuthError)) toast('Could not start the audiobook.')
  }
}

function beginPlayback(bookId, title, manifest, saved, restart = false) {
  player.active = true
  player.bookId = bookId
  player.title = title
  player.revision = saved?.revision ?? 0
  adoptManifest(manifest)

  let index = 0
  let offsetMs = 0
  if (saved && !restart) {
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
  $('#player-cover').src = coverUrl(bookId, true)
  $('#player').classList.remove('hidden')
  document.body.classList.add('has-player')
  hideConflict()
  player.chapters = manifest.chapters?.filter((chapter) => Number.isFinite(chapter.startMs)) ?? []
  loadAsset(index, offsetMs / 1000, true)
  updatePlayerClock()
}

function loadAsset(index, seekSec, autoplay) {
  reportTime()
  cancelCompatible()
  assetLoad = {
    index, phase: 'direct', fellBack: false, wantPlay: autoplay, resumeSec: 0, controller: null,
    window: null, windowFailed: false, fullReady: false,
  }
  player.assetIndex = index
  player.pendingSeekSec = seekSec > 0 ? seekSec : null
  const entry = sequence ? `Entry ${sequence.index + 1} of ${sequence.total} · ` : ''
  $('#player-part').textContent = entry + `Part ${index + 1} of ${player.assets.length}`
  audio.src = API + assetPath(index) + '/content'
  if (autoplay) audio.play().catch(() => updateToggle())
}

function assetSec() {
  return held() ? assetLoad.resumeSec : windowBaseSec() + (player.pendingSeekSec ?? audio.currentTime)
}

function globalPosMs() {
  return Math.round((player.prefix[player.assetIndex] ?? 0) + assetSec() * 1000)
}

function playIntended() {
  return held() ? assetLoad.wantPlay : !audio.paused
}

function seekToGlobal(ms) {
  if (!player.active) return
  reportTime()
  const target = Math.min(Math.max(0, ms), player.totalMs)
  let index = 0
  for (let i = 0; i < player.assets.length; i++) {
    if (target >= player.prefix[i]) index = i
    else break
  }
  const offsetSec = (target - player.prefix[index]) / 1000
  if (index === player.assetIndex && held()) {
    assetLoad.resumeSec = offsetSec
  } else if (index === player.assetIndex && assetLoad.phase === 'window') {
    seekWindow(assetLoad, offsetSec)
  } else if (index === player.assetIndex && audio.readyState > 0) {
    audio.currentTime = offsetSec
  } else {
    loadAsset(index, offsetSec, playIntended())
  }
  assetLoad.saveOnLoad = held() || audio.readyState === 0
  updatePlayerClock()
  savePosition()
}

function togglePlayback() {
  if (!player.active) return
  const load = assetLoad
  if (load.phase === 'preparing') {
    load.wantPlay = !load.wantPlay
    if (!load.wantPlay && !audio.paused) audio.pause()
    updateToggle()
  } else if (load.phase === 'busy') {
    load.wantPlay = true
    prepareCompatible(load)
  } else if (load.phase === 'failed') {
    loadAsset(load.index, load.resumeSec, true)
  } else if (audio.paused) {
    load.wantPlay = true
    audio.play().catch(() => {})
  } else pauseAudiobook()
}

function updateToggle() {
  const playing = player.active && playIntended()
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
    positionMs: Math.min(player.assets[player.assetIndex].durationMs, Math.round(assetSec() * 1000)),
    capturedAt: new Date().toISOString(),
    operationId: crypto.randomUUID(),
    baseRevision: player.revision ?? 0,
    manifestRevision: player.manifestRevision,
  }
}

function positionSaveable() {
  if (!player.active || !state.user || !player.assets[player.assetIndex] || player.conflictTargetMs != null) return false
  return !held() && player.pendingSeekSec == null && audio.readyState > 0 && !audio.error
}

async function savePosition() {
  if (!positionSaveable()) return
  if (player.saving) {
    player.saveQueued = true
    return player.saving
  }
  player.saving = writePosition()
  return player.saving
}

async function writePosition() {
  const bookId = player.bookId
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
    if (error.queued && audio.paused) toast('Listening position saved in this browser for retry.')
  } finally {
    player.saving = null
    if (player.saveQueued && player.active) {
      player.saveQueued = false
      await savePosition()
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
    pauseAudiobook()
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

async function stopPlayer(save, intent = ++playIntent) {
  sequence = null
  cancelCompatible()
  if (!player.active) return
  if (save) {
    reportTime()
    await savePosition()
    if (intent !== playIntent) return
  }
  player.active = false
  assetLoad = null
  audioOptions.close()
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
  if (!player.active || held()) return
  if (player.pendingSeekSec != null) {
    audio.currentTime = player.pendingSeekSec
    player.pendingSeekSec = null
  }
  if (assetLoad.saveOnLoad) {
    assetLoad.saveOnLoad = false
    savePosition()
  }
})

audio.addEventListener('timeupdate', updatePlayerClock)

let listeningSince
function listeningPercent() {
  return Math.max(0, Math.min(100, Math.round(10000 * globalPosMs() / player.totalMs) / 100))
}

function reportTime(checkpoint = false) {
  if (!listeningSince) return
  const { fileId, start, user, sessionId, initial } = listeningSince
  if (!checkpoint) listeningSince = null
  const now = Date.now()
  const durationSeconds = Math.floor((now - start) / 1000)
  if (durationSeconds < 1 || state.user !== user) return
  const endProgress = listeningPercent()
  const event = {
    sessionId,
    endProgress,
    progressDelta: Math.round((endProgress - initial) * 100) / 100,
    source: 'browser',
    sessionType: 'listen',
    durationSeconds,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(now).toISOString(),
  }
  api('/books/files/' + fileId + '/sessions', { method: 'POST', keepalive: true, ...jsonBody(event) }).catch(
    () => {},
  )
}
audio.addEventListener('playing', () => {
  if (!listeningSince && player.active && !audio.paused)
    listeningSince = {
      fileId: player.assets[player.assetIndex].fileId, start: Date.now(), user: state.user,
      sessionId: crypto.randomUUID(), initial: listeningPercent(),
    }
})
for (const event of ['pause', 'waiting', 'ended', 'emptied', 'error']) audio.addEventListener(event, () => reportTime())
window.addEventListener('pagehide', () => reportTime())

audio.addEventListener('play', () => {
  updateToggle()
  clearInterval(player.saveTimer)
  player.saveTimer = setInterval(() => {
    reportTime(true)
    savePosition()
  }, 20000)
})

audio.addEventListener('pause', () => {
  updateToggle()
  clearInterval(player.saveTimer)
  if (player.active) savePosition()
})

audio.addEventListener('ended', () => {
  if (!player.active || held() || !audio.ended) return
  const load = assetLoad
  if (load.phase === 'window' && !load.window.last) {
    leaveWindow(load, load.window.endSec, true)
    return
  }
  if (player.assetIndex + 1 < player.assets.length) {
    loadAsset(player.assetIndex + 1, 0, true)
    savePosition()
  } else {
    updateToggle()
    if (sequence?.next != null) {
      const { id, next, revision } = sequence
      playEntry(id, next, revision, undefined, true).catch(error => {
        if (error.name !== 'AbortError' && state.user)
          toast(error.status === 409 ? 'Playlist changed. Reopen it to continue.' : 'Could not play the next entry.')
      })
    } else toast(sequence ? 'Playlist finished.' : 'Audiobook finished.')
  }
})

audio.addEventListener('error', () => {
  const load = assetLoad
  if (player.active && load?.phase === 'window') {
    load.windowFailed = true
    leaveWindow(load, assetSec(), load.wantPlay)
    return
  }
  if (player.active && load?.phase === 'direct' && audio.getAttribute('src')) {
    const code = audio.error?.code
    if (
      !load.fellBack &&
      state.user?.canUseCompatibleAudio &&
      (code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED)
    ) {
      startFallback(load)
      return
    }
    load.resumeSec = player.pendingSeekSec ?? audio.currentTime
    holdLoad(load, 'failed', 'The audio stream failed. Press Play to try again.')
    return
  }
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
    if (document.visibilityState === 'hidden' && player.active) {
      reportTime(true)
      savePosition()
    }
  })

  window.addEventListener('pagehide', () => {
    if (!positionSaveable() || player.saving) return
    api(`/audiobooks/${encodeURIComponent(player.bookId)}/playback-state`, {
      method: 'PUT',
      keepalive: true,
      ...jsonBody(buildPositionPayload()),
    }).catch(() => {})
  })
}

async function boot() {
  for (let half = 1; half <= 10; half++) {
    const stars = half / 2
    $('#book-rating').append(new Option(stars + (stars === 1 ? ' star' : ' stars'), String(stars)))
  }
  wireEvents()
  const url = new URL(location.href)
  const reason = url.searchParams.get('signin')
  const linking = ['sso-review', 'sso-link-failed'].includes(reason)
  if (linking || reason === 'sso-failed' || reason === 'sso-unlinked') {
    url.searchParams.delete('signin')
    history.replaceState(history.state, '', url)
  }
  try {
    const res = await fetch(API + '/auth/me')
    if (res.ok) {
      state.user = await res.json()
      enterApp()
      if (linking && state.user.canConnectSignIn) signIn.open(state.user.username, reason)
      return
    }
  } catch {
    toast('Could not reach the server.')
  }
  showLogin(reason === 'sso-unlinked' ? 'Sign in with your library password first. Open Single sign-on in the menu to link your account.'
    : linking || reason === 'sso-failed' ? 'Single sign-on did not complete. Try again.' : '')
}

const filing = filingDialog({ apiJson, jsonBody, state })
const relocation = bookRelocation({ apiJson, jsonBody, state, toast, onMoved() {
  const route = parseHash()
  if (route.view === 'library') catalog.refreshMoved()
  else if (route.view === 'book') loadDetail(route.id, false)
} })
const catalog = catalogTable({ $, api, apiJson, jsonBody, state, loadLibrary, mountCover, openRelocation: relocation.open, openFiling: filing.open,
  openJob: job => admin.openMetadata(undefined, job) })
const smart = smartShelves({ apiJson, api, jsonBody, state, loadLibrary, toast, parseHash })

const rssShare = hostedFeeds({ api, apiJson, jsonBody, toast, state })
const shows = podcasts({ apiJson, api, jsonBody, state, base: API, pauseAudiobook, shareFeed: rssShare.open })
audio.addEventListener('play', shows.pause)
const listening = listeningHistory({ apiJson, api, state, mountCover })
const room = clubRoom({ $, apiJson, api, jsonBody, state, toast, parseHash })
const { showShelf, mutate, editNote } = shelves({
  $,
  listening,
  shows,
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
const tools = libraryTools({ $, apiJson, jsonBody, mutate, state, loadDetail })
const uploads = uploadDialog({ $, api })
const admin = administration({ $, api, jsonBody, async refreshFolders() {
  if (parseHash().view === 'library') loadLibrary()
  const user = state.user
  if (!user?.standalone) return
  try {
    const latest = await apiJson('/auth/me')
    if (user !== state.user || latest.id !== user.id) return
    user.canScanLibrary = latest.canScanLibrary
    user.canManageTasks = latest.canManageTasks
    tools.applyPermissions(user)
  } catch {
    if (user === state.user) toast('Could not refresh scan permissions.')
  }
} })
$('#admin-hosted-feeds').onclick = () => {
  admin.close()
  rssShare.open()
}
$('#hearth-setup-upload').onclick = () => $('#upload-open').click()
$('#hearth-setup-folders').onclick = () => admin.openSection('libraries')
$('#hearth-setup-readers').onclick = () => admin.openSection('accounts')

const loopbackHost = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i

function openPlayerConnect() {
  $('#drawer').close()
  const address = new URL('.', document.baseURI)
  const path = address.pathname.replace(/\/$/, '')
  const local = loopbackHost.test(address.hostname)
  $('#player-connect-address').value = address.origin + path
  $('#player-connect-note').textContent = local
    ? 'This address only works on this computer. Configure a network address or reverse proxy that your device can reach, then open that address here.'
    : address.protocol === 'http:'
      ? 'Use this address on devices that can reach this server. Plain http is best kept to your home network or a VPN.'
      : 'Use this address on any device that can reach this server.'
  $('#player-connect-copy').hidden = local || !navigator.clipboard
  $('#player-connect-status').textContent = ''
  $('#player-connect').showModal()
}

$('#player-connect-open').onclick = openPlayerConnect
$('#hearth-connect').onclick = openPlayerConnect
$('#player-connect-address').onfocus = (event) => event.currentTarget.select()
$('#player-connect-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('#player-connect-address').value)
    $('#player-connect-status').textContent = 'Address copied.'
  } catch {
    $('#player-connect-status').textContent = 'Could not copy. Select the address and copy it instead.'
  }
}
const matcher = bookMatch({ apiJson, jsonBody, base: API, getAccountId: () => state.user?.id, toast, onSaved(id) {
  if (String(state.detail.id) === String(id)) return loadDetail(id)
} })
const fileMetadata = embeddedMetadata({ $, api, jsonBody, updated(id) {
  if (String(state.detail.id) === String(id)) return loadDetail(id)
} })
const delivery = bookDeliveryDialog({ $, api, jsonBody })
const bookRequests = bookRequestDialog({ $, api, jsonBody })
const people = contributorBrowser({ apiJson, jsonBody, state, mountCover, saveShelf: smart.saveContributor, onChanged() {
  if (parseHash().view === 'library') loadLibrary()
} })
$('#people-open').onclick = () => people.open({ libraryId: state.library.folder ? Number(state.library.folder) : undefined })
const issues = issueBrowser({ $, apiJson, state, mountCover })
const series = seriesBrowser({ $, apiJson, jsonBody, state, saveShelf: smart.saveSeries, mountCover, requestBook: bookRequests.show, shareFeed: rssShare.open })
const duplicates = duplicateReview({ apiJson, jsonBody, state, toast, mountCover, onGrouped() {
  if (parseHash().view === 'library') loadLibrary()
} })
$('#duplicates-open').onclick = () => duplicates.open(state.library.folder ? Number(state.library.folder) : undefined)
const collections = collectionDialog({ $, api, jsonBody })
const playlist = playlistDialog({ apiJson, jsonBody, play: playEntry })
const liveLibrary = libraryUpdates(API + '/enve/updates', (kinds) => {
  if (!state.user) return
  const route = parseHash()
  if (route.view === 'hearth') loadHearth({ keepVisible: !kinds.has('reconnect') })
  if (route.view !== 'extra') return
  if (route.section === 'queue' && ['reading', 'listening', 'queue', 'book', 'reconnect'].some((kind) => kinds.has(kind))) showShelf('queue')
  if (route.section === 'listen' && ['listening', 'activity', 'reconnect'].some((kind) => kinds.has(kind))) {
    if (route.history) listening.refresh()
    else if (!route.podcasts) showShelf('listen')
  }
})

const playerSignIns = playerSessions({ $, api })
$('#player-sessions-open').onclick = () => {
  $('#drawer').close()
  playerSignIns.open()
}
const keyManager = apiKeys({ $, api, jsonBody })
$('#api-keys-open').onclick = () => {
  $('#drawer').close()
  keyManager.open()
}
const signIn = signInConnection({ $, api, jsonBody, signedOut() {
  offlineWrites.stop({ discard: true })
  showLogin('Single sign-on disconnected. Sign in with your library password.')
} })
$('#sso-open').onclick = () => {
  $('#drawer').close()
  signIn.open(state.user.username)
}
$('#password-open').onclick = () => {
  $('#drawer').close()
  $('#password-form').reset()
  $('#password-status').textContent = ''
  $('#password-dialog').showModal()
}
$('#password-close').onclick = () => $('#password-dialog').close()
$('#password-form').onsubmit = async (event) => {
  event.preventDefault()
  const button = event.currentTarget.querySelector('button[type="submit"]')
  if (button.disabled) return
  button.disabled = true
  const status = $('#password-status')
  status.textContent = 'Saving…'
  try {
    const response = await api('/auth/password', {
      method: 'POST', ...jsonBody({ currentPassword: $('#password-current').value, newPassword: $('#password-new').value }),
    })
    if (response.ok) showLogin('Password changed. Sign in with your new password.')
    else status.textContent = (await response.json()).message || 'Could not change the password.'
  } catch {
    status.textContent = 'Could not change the password.'
  } finally {
    button.disabled = false
  }
}
const dashboard = personalDashboard({ $, api, apiJson, jsonBody, formatTime, state, toast, AuthError, loadHearth })
const audioOptions = audioTools({ $, apiJson, mutate, player, audio, pauseAudiobook, formatTime, globalPosMs, seekToGlobal, toast, AuthError })
boot()
