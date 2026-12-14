import { el, plural, titleOf, length, day, say, chip } from './podcast-view.js'
import { podcastDirectory } from './podcast-directory.js'

const PAGE_SIZE = 20
const SEARCH_DELAY = 350
const SAVE_EVERY = 15000
const SPEEDS = [0.8, 1, 1.2, 1.5, 1.75, 2]
const AUTH_DAYS = 30
const RENEW_SOON = 3 * 86400000
const INTERVALS = [[0, 'Off'], [1, 'Every hour'], [3, 'Every 3 hours'], [6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Daily'], [48, 'Every 2 days'], [168, 'Weekly']]
const AUTO_STATUS = {
  updated: ['Updated', false],
  'no-new-episodes': ['No new episodes', false],
  'check-failed': ['Check failed', true],
  'download-failed': ['Download failed · will retry', true],
  'download-skipped': ['Download skipped', true],
  'episode-limit': ['Episode limit reached', true],
  'storage-full': ['Server storage full', true],
  'permission-revoked': ['Access removed', true],
  'authorization-expired': ['Authorization expired', true],
}
const AUTO_ERRORS = {
  400: 'Check these settings and try again.',
  403: 'Check your library password.',
  404: 'This show is no longer in your podcasts.',
  409: 'These settings changed. Open the show again to load the latest settings.',
}

const counts = (show) => plural(show.total, 'episode') + (show.unplayed ? ` · ${show.unplayed.toLocaleString()} unplayed` : '')
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
function fromNow(time) {
  const seconds = (time - Date.now()) / 1000
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]])
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
  return null
}

function checked(iso) {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return 'not checked yet'
  return 'checked ' + (fromNow(time) ?? 'just now')
}

const intervalLabel = (hours) => INTERVALS.find(([h]) => h === hours)?.[1] ?? `Every ${hours} hours`
const authorized = (a) => a.expires != null && a.expires > Date.now()
const needsPassword = (a) => !a.intervalHours || !authorized(a) ||
  ['authorization-expired', 'permission-revoked'].includes(a.status)
const choices = (from, to, label) =>
  Array.from({ length: to - from + 1 }, (_, i) => el('option', { value: String(from + i), textContent: label(from + i) }))

function tag(text, error = false) {
  return el('span', { className: 'pc-tag' + (error ? ' is-error' : ''), textContent: text })
}

export function podcasts({ apiJson, api, jsonBody, state, base, pauseAudiobook, shareFeed }) {
  const wide = matchMedia('(min-width: 761px)')
  let owner
  let user = null
  let session = 0
  let ui = null
  let shows = []
  let limit = 100
  let selectedId = null
  let filters = { page: 1, q: '', unplayed: false }
  let page = null
  let track = null
  let speed = 1
  let saving = Promise.resolve()
  let showsCtl = null
  let episodesCtl = null
  let listeners = null
  let searchTimer = 0
  let saveTimer = 0
  let autoSeq = 0
  let autoBusy = false
  let opening = null
  const added = new Map()

  const stale = (id) => id !== session || state.user !== user
  const selected = () => shows.find((show) => show.id === selectedId) ?? null
  const showPath = (id, tail = '') => '/enve/podcasts/' + encodeURIComponent(id) + tail
  const episodePath = (id, tail) => '/enve/podcasts/episodes/' + encodeURIComponent(id) + tail
  const trackFor = (ep, showId) => ({
    id: ep.id, showId, title: titleOf(ep), user: state.user, revision: ep.revision,
    positionMs: ep.positionMs ?? 0, finished: ep.finished, savedMs: ep.positionMs ?? 0, savedFinished: ep.finished,
    ready: false, conflict: false, dropped: false,
  })

  function build(root) {
    const { signal } = listeners
    const feed = el('input', { type: 'url', required: true, maxLength: 2048, placeholder: 'Podcast RSS feed URL', autocomplete: 'off', spellcheck: false })
    const subscribe = el('button', { type: 'submit', className: 'btn btn-primary btn-small', textContent: 'Subscribe' })
    const addForm = el(
      'form',
      { className: 'pc-add', 'aria-label': 'Subscribe to a podcast' },
      el('label', { className: 'pc-grow' }, el('span', { className: 'visually-hidden', textContent: 'Podcast RSS feed URL' }), feed),
      subscribe,
    )
    const addStatus = el('p', { className: 'pc-status', role: 'status' })

    const showCount = el('span', { className: 'pc-meta' })
    const showsTitle = el('h3', { id: 'pc-shows-title', tabIndex: -1, textContent: 'Shows' })
    const showsStatus = el('p', { className: 'pc-status', role: 'status' })
    const showList = el('ul', { className: 'pc-show-list' })
    const showsPane = el(
      'section',
      { className: 'pc-card pc-shows', 'aria-labelledby': 'pc-shows-title' },
      el('header', {}, showsTitle, showCount),
      showsStatus,
      showList,
    )

    const toShows = chip('← Shows', { className: 'pc-chip pc-to-shows' })
    const title = el('h3', { id: 'pc-episodes-title', tabIndex: -1 })
    const meta = el('p', { className: 'pc-meta' })
    const autoLine = el('p', { className: 'pc-meta pc-auto-line', hidden: true })
    const refreshButton = chip('Refresh')
    const autoButton = chip('Automatic downloads', { 'aria-expanded': 'false', 'aria-controls': 'pc-auto', hidden: true })
    const removeButton = chip('Remove')
    const shareButton = chip('Share as RSS', { hidden: true })
    const actions = el('div', { className: 'pc-actions' }, refreshButton, autoButton, shareButton, removeButton)

    const field = (id, text, control, hint) =>
      el('div', { className: 'pc-field' }, el('label', { htmlFor: id, textContent: text }), control, hint)
    const autoInterval = el('select', { id: 'pc-auto-interval' }, ...INTERVALS.map(([h, label]) => el('option', { value: String(h), textContent: label })))
    const autoMax = el('select', { id: 'pc-auto-max' }, ...choices(0, 10, (n) => (n ? 'Up to ' + plural(n, 'episode') : 'None, check only')))
    const autoKeep = el('select', { id: 'pc-auto-keep' }, ...choices(1, 30, (n) => 'Newest ' + plural(n, 'episode')))
    const autoPassword = el('input', {
      id: 'pc-auto-password', type: 'password', maxLength: 4096, autocomplete: 'current-password', 'aria-describedby': 'pc-auto-password-hint',
    })
    const autoPasswordHint = el('p', { id: 'pc-auto-password-hint', className: 'pc-meta' })
    const autoPasswordField = field('pc-auto-password', 'Library password', autoPassword, autoPasswordHint)
    const autoCancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Cancel' })
    const autoSave = el('button', { type: 'submit', className: 'btn btn-primary btn-small', textContent: 'Save' })
    const autoFields = el(
      'fieldset',
      {},
      el('legend', { className: 'visually-hidden', textContent: 'Automatic download settings' }),
      el(
        'div',
        { className: 'pc-auto-grid' },
        field('pc-auto-interval', 'Check the feed', autoInterval),
        field('pc-auto-max', 'Download per check', autoMax),
        field('pc-auto-keep', 'Keep on server', autoKeep),
      ),
      autoPasswordField,
      el('div', { className: 'pc-auto-buttons' }, autoCancel, autoSave),
    )
    const autoStatus = el('p', { className: 'pc-status', role: 'status' })
    const autoForm = el(
      'form',
      { id: 'pc-auto', className: 'pc-auto', 'aria-labelledby': 'pc-auto-title', hidden: true },
      el('h4', { id: 'pc-auto-title', textContent: 'Automatic downloads' }),
      el('p', {
        className: 'pc-meta',
        textContent: 'Enve only saves episodes it first sees after you turn on automatic downloads. Saved episodes can play when the feed is offline.',
      }),
      el('p', {
        className: 'pc-meta',
        textContent: `Use your local library password to authorize checks for up to ${AUTH_DAYS} days. Enter it again to renew. Turning this off keeps saved episodes.`,
      }),
      autoFields,
      autoStatus,
    )
    const aboutText = el('p')
    const about = el('details', { className: 'pc-about' }, el('summary', { textContent: 'About this show' }), aboutText)
    const search = el('input', { type: 'search', maxLength: 100, placeholder: 'Search episodes', autocomplete: 'off' })
    const unplayed = el('input', { type: 'checkbox' })
    const filterForm = el(
      'form',
      { className: 'pc-filters', role: 'search', 'aria-label': 'Filter episodes' },
      el('label', { className: 'pc-grow' }, el('span', { className: 'visually-hidden', textContent: 'Search episodes' }), search),
      el('label', { className: 'pc-check' }, unplayed, 'Unplayed only'),
    )
    const notice = el('p', { className: 'pc-status', role: 'status' })
    const epStatus = el('p', { className: 'pc-status', role: 'status' })
    const list = el('ol', { className: 'pc-list', 'aria-labelledby': 'pc-episodes-title' })
    const prev = chip('Previous')
    const next = chip('Next')
    const pageLabel = el('span')
    const pager = el('nav', { className: 'pc-pager', 'aria-label': 'Episode pages' }, prev, pageLabel, next)
    const episodesPane = el(
      'section',
      { className: 'pc-card pc-episodes', 'aria-labelledby': 'pc-episodes-title' },
      el('header', { className: 'pc-ep-head' }, toShows, el('div', { className: 'pc-ep-title' }, title, meta, autoLine), actions),
      autoForm,
      about,
      filterForm,
      notice,
      epStatus,
      list,
      pager,
    )

    const audio = el('audio', { controls: true, preload: 'metadata' })
    const nowTitle = el('strong')
    const nowShow = el('span')
    const back15 = chip('−15', { className: 'pc-chip pc-skip', 'aria-label': 'Back 15 seconds' })
    const ahead30 = chip('+30', { className: 'pc-chip pc-skip', 'aria-label': 'Forward 30 seconds' })
    const rate = el('select', { 'aria-label': 'Playback speed' }, ...SPEEDS.map((v) => el('option', { value: String(v), textContent: v + '×' })))
    const stop = chip('Close', { 'aria-label': 'Close player' })
    const saveStatus = el('p', { className: 'pc-status', role: 'status' })
    const player = el(
      'section',
      { className: 'pc-player', 'aria-label': 'Podcast player', hidden: true },
      el('div', { className: 'pc-now' }, nowTitle, nowShow),
      audio,
      el('div', { className: 'pc-controls' }, back15, ahead30, rate, stop),
      saveStatus,
    )

    const find = el('button', { type: 'button', className: 'btn btn-ghost btn-small pc-find', textContent: 'Find podcasts' })
    const directory = podcastDirectory({
      apiJson, jsonBody,
      atLimit: () => shows.length >= limit,
      onOpen: openShow,
      onSubscribed: subscribed,
      onBack: () => showDirectory(false),
    })
    const body = el('div', { className: 'pc-body' }, showsPane, episodesPane)
    const view = el(
      'div',
      { className: 'pc', 'data-view': selectedId ? 'episodes' : 'shows' },
      el('div', { className: 'pc-bar' }, el('a', { className: 'pc-back', href: '#/listen' }, el('span', { 'aria-hidden': 'true', textContent: '←' }), ' Listen'), addForm, find),
      addStatus,
      body,
      directory.root,
      player,
    )
    root.append(view)
    rate.value = String(speed)

    ui = {
      view, body, addForm, find, directory, feed, subscribe, addStatus, showCount, showsTitle, showsStatus, showList, title, meta, actions, about, aboutText,
      filterForm, search, unplayed, notice, epStatus, list, prev, next, pageLabel, pager, audio, nowTitle, nowShow, player, saveStatus,
      autoLine, autoButton, shareButton, autoForm, autoFields, autoInterval, autoMax, autoKeep, autoPassword, autoPasswordField, autoPasswordHint, autoStatus,
    }

    find.onclick = () => showDirectory(true)
    addForm.onsubmit = (event) => {
      event.preventDefault()
      subscribeTo(feed.value.trim())
    }
    toShows.onclick = () => {
      closeAutomation()
      view.dataset.view = 'shows'
      ;(showList.querySelector('[aria-pressed="true"]') ?? showsTitle).focus()
    }
    refreshButton.onclick = () => refresh(refreshButton)
    shareButton.onclick = () => {
      const show = selected()
      if (show) shareFeed({ kind: 'podcast', id: show.id, title: show.title })
    }
    removeButton.onclick = () => remove(removeButton)
    autoButton.onclick = () => {
      if (autoBusy) return
      if (autoForm.hidden) openAutomation()
      else closeAutomation(true)
    }
    autoInterval.onchange = syncAutomationFields
    autoCancel.onclick = () => closeAutomation(true)
    autoForm.onkeydown = (event) => {
      if (event.key !== 'Escape' || autoBusy) return
      event.preventDefault()
      closeAutomation(true)
    }
    autoForm.onsubmit = (event) => {
      event.preventDefault()
      saveAutomation()
    }
    filterForm.onsubmit = (event) => {
      event.preventDefault()
      clearTimeout(searchTimer)
      applySearch()
    }
    search.oninput = () => {
      clearTimeout(searchTimer)
      searchTimer = setTimeout(applySearch, SEARCH_DELAY)
    }
    unplayed.onchange = () => {
      filters = { ...filters, page: 1, unplayed: unplayed.checked }
      loadEpisodes()
    }
    prev.onclick = () => {
      filters.page -= 1
      loadEpisodes(true)
    }
    next.onclick = () => {
      filters.page += 1
      loadEpisodes(true)
    }
    list.onclick = (event) => {
      const button = event.target.closest('button[data-action]')
      const ep = button && page?.items.find((item) => String(item.id) === button.closest('li').dataset.episode)
      if (!ep) return
      if (button.dataset.action === 'play') playEpisode(ep)
      else togglePlayed(ep, button)
    }

    back15.onclick = () => (audio.currentTime = Math.max(0, audio.currentTime - 15))
    ahead30.onclick = () => (audio.currentTime = Math.min(Number.isFinite(audio.duration) ? audio.duration : Infinity, audio.currentTime + 30))
    rate.onchange = () => {
      speed = Number(rate.value)
      audio.defaultPlaybackRate = audio.playbackRate = speed
    }
    stop.onclick = () => {
      stopTrack(true)
      player.hidden = true
      list.querySelector('.pc-play')?.focus()
    }

    audio.addEventListener('loadedmetadata', () => {
      if (!track || track.ready) return
      const duration = audio.duration * 1000
      if (!track.finished && track.positionMs > 0 && !(track.positionMs >= duration - 3000)) audio.currentTime = track.positionMs / 1000
      track.ready = true
    }, { signal })
    audio.addEventListener('play', () => {
      pauseAudiobook?.()
      clearInterval(saveTimer)
      saveTimer = setInterval(() => {
        capture()
        queueSave()
      }, SAVE_EVERY)
      if (track) repaint(track.id)
    }, { signal })
    audio.addEventListener('pause', () => {
      clearInterval(saveTimer)
      if (!track) return
      capture()
      queueSave()
      repaint(track.id)
    }, { signal })
    audio.addEventListener('ended', () => {
      if (!track) return
      capture()
      track.finished = true
      queueSave()
    }, { signal })
    audio.addEventListener('error', () => {
      if (track && audio.error) notify(track, 'Could not play this episode.')
    }, { signal })
    const flush = () => {
      if (!track || audio.paused) return
      capture()
      queueSave()
    }
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush(), { signal })
    window.addEventListener('pagehide', flush, { signal })
  }

  async function loadShows(background = false) {
    showsCtl?.abort()
    const ctl = (showsCtl = new AbortController())
    const id = session
    ui.showList.setAttribute('aria-busy', 'true')
    if (!background) say(ui.showsStatus, 'Loading shows…')
    try {
      const result = await apiJson('/enve/podcasts', { signal: ctl.signal })
      if (ctl.signal.aborted || stale(id)) return
      shows = result.items.filter((show) => added.get(show.id) !== null).map((show) => added.get(show.id) ?? show)
      for (const show of added.values()) if (show && !shows.some((item) => item.id === show.id)) shows.unshift(show)
      added.clear()
      limit = result.limit
      say(ui.showsStatus, '')
      paintShows()
      const want = opening
      opening = null
      if (want != null) {
        if (shows.some((show) => show.id === want)) return reveal(want)
        say(ui.addStatus, 'This show is no longer in your podcasts.', null, true)
      }
      if (selected()) {
        paintHeader()
        if (!background) loadEpisodes()
        return
      }
      selectedId = null
      if (!background && shows.length && wide.matches) return select(shows[0].id, false)
      ui.view.dataset.view = 'shows'
      paintHeader()
    } catch {
      if (ctl.signal.aborted || stale(id)) return
      opening = null
      if (background) return
      say(ui.showsStatus, 'Could not load your podcasts.', ['Try again', () => loadShows()])
    } finally {
      if (ctl === showsCtl) {
        showsCtl = null
        ui?.showList.removeAttribute('aria-busy')
      }
    }
  }

  function paintShows() {
    const focused = document.activeElement?.closest?.('[data-show]')?.dataset.show
    ui.showCount.textContent = shows.length ? plural(shows.length, 'show') : ''
    ui.subscribe.disabled = shows.length >= limit
    ui.directory.refresh()
    if (!shows.length) {
      ui.showList.replaceChildren(el('li', { className: 'pc-empty', textContent: 'No podcasts yet. Find a show or paste a feed address to subscribe.' }))
      return
    }
    ui.showList.replaceChildren(
      ...shows.map((show) => {
        const button = el(
          'button',
          { type: 'button', className: 'pc-show', 'aria-pressed': show.id === selectedId, 'data-show': show.id },
          el('strong', { textContent: titleOf(show) }),
          show.author ? el('span', { textContent: show.author }) : null,
          el('span', { className: 'pc-show-counts', textContent: counts(show) }),
        )
        button.onclick = () => select(show.id)
        return el('li', {}, button)
      }),
    )
    if (focused) ui.showList.querySelector(`[data-show="${CSS.escape(focused)}"]`)?.focus()
  }

  function select(id, focus = true) {
    closeAutomation()
    selectedId = id
    filters = { page: 1, q: '', unplayed: filters.unplayed }
    page = null
    ui.search.value = ''
    ui.view.dataset.view = 'episodes'
    say(ui.notice, '')
    paintShows()
    paintHeader()
    loadEpisodes()
    if (focus && !wide.matches) ui.title.focus()
  }

  function paintHeader() {
    const show = selected()
    ui.actions.hidden = ui.filterForm.hidden = !show
    ui.shareButton.hidden = !state.user?.canHostFeeds || !show?.automation
    ui.unplayed.checked = filters.unplayed
    paintAutomation(show?.automation)
    if (!show) {
      ui.title.textContent = 'Episodes'
      ui.meta.textContent = ''
      ui.about.hidden = ui.pager.hidden = true
      ui.list.replaceChildren()
      say(ui.epStatus, shows.length ? 'Choose a show to see its episodes.' : '')
      return
    }
    ui.title.textContent = titleOf(show)
    ui.meta.textContent = [show.author, counts(show), checked(show.checkedAt)].filter(Boolean).join(' · ')
    const text = show.description
    ui.about.hidden = !text
    ui.aboutText.textContent = text
  }

  function applySearch() {
    const q = ui.search.value.trim().slice(0, 100)
    if (q === filters.q) return
    filters = { ...filters, page: 1, q }
    loadEpisodes()
  }

  async function loadEpisodes(focusTitle = false) {
    const show = selected()
    if (!show) return
    episodesCtl?.abort()
    const ctl = (episodesCtl = new AbortController())
    const id = session
    const params = new URLSearchParams({ page: String(filters.page), pageSize: String(PAGE_SIZE) })
    if (filters.q) params.set('q', filters.q)
    if (filters.unplayed) params.set('unplayed', 'true')
    ui.list.setAttribute('aria-busy', 'true')
    ui.list.classList.add('is-loading')
    ui.prev.disabled = ui.next.disabled = true
    say(ui.epStatus, 'Loading episodes…')
    try {
      const result = await apiJson(showPath(show.id, '/episodes?' + params), { signal: ctl.signal })
      if (ctl.signal.aborted || stale(id)) return
      if (!result.items.length && result.total && filters.page > 1) {
        filters.page = Math.ceil(result.total / result.pageSize)
        return loadEpisodes(focusTitle)
      }
      if (show.id !== selectedId) return
      if (result.refreshFailed) say(ui.notice, 'Feed unavailable. Showing saved episodes.', ['Try again', () => loadEpisodes()])
      if (result.show && result.show.checkedAt !== show.checkedAt) {
        replaceShow(result.show)
        paintHeader()
      }
      page = result
      paintEpisodes()
      if (focusTitle) ui.title.focus()
    } catch {
      if (ctl.signal.aborted || stale(id)) return
      page = null
      ui.list.replaceChildren()
      ui.pager.hidden = true
      say(ui.epStatus, 'Could not load episodes.', ['Try again', () => loadEpisodes()])
    } finally {
      if (ctl === episodesCtl && ui) {
        ui.list.removeAttribute('aria-busy')
        ui.list.classList.remove('is-loading')
      }
    }
  }

  function paintEpisodes() {
    const { items, total, pageSize } = page
    const pages = Math.max(1, Math.ceil(total / pageSize))
    const filtered = Boolean(filters.q || filters.unplayed)
    const first = (page.page - 1) * pageSize + 1
    say(ui.epStatus, total ? `${first.toLocaleString()}–${(first + items.length - 1).toLocaleString()} of ${plural(total, filtered ? 'matching episode' : 'episode')}` : '')
    ui.pager.hidden = pages < 2
    ui.pageLabel.textContent = `Page ${page.page} of ${pages}`
    ui.prev.disabled = page.page <= 1
    ui.next.disabled = page.page >= pages
    if (items.length) return ui.list.replaceChildren(...items.map(row))
    const empty = el('li', { className: 'pc-empty' }, filtered ? 'No episodes match these filters. ' : 'No episodes yet. Refresh to check the feed again.')
    if (filtered) {
      const clear = el('button', { type: 'button', className: 'pc-link', textContent: 'Clear filters' })
      clear.onclick = () => {
        filters = { page: 1, q: '', unplayed: false }
        ui.search.value = ''
        ui.unplayed.checked = false
        loadEpisodes()
        ui.search.focus()
      }
      empty.append(clear)
    }
    ui.list.replaceChildren(empty)
  }

  function row(ep) {
    const current = track?.id === ep.id
    const playing = current && !ui.audio.paused
    const label = playing ? 'Pause' : current ? 'Play' : ep.finished ? 'Replay' : ep.positionMs > 0 ? 'Resume' : 'Play'
    const title = titleOf(ep)
    const progress = ep.finished
      ? 'Played'
      : ep.positionMs > 0
        ? ep.durationMs ? length(ep.durationMs - ep.positionMs) + ' left' : 'Stopped at ' + length(ep.positionMs)
        : null
    const meta = [day(ep.publishedAt), ep.durationMs ? length(ep.durationMs) : null, progress].filter(Boolean).join(' · ')
    let meter = null
    if (!ep.finished && ep.positionMs > 0 && ep.durationMs) {
      const fill = el('span')
      fill.style.setProperty('--done', Math.min(100, (ep.positionMs / ep.durationMs) * 100) + '%')
      meter = el('span', { className: 'pc-meter', 'aria-hidden': 'true' }, fill)
    }
    const notes = ep.description
    return el(
      'li',
      { className: 'pc-episode' + (current ? ' is-current' : ''), 'data-episode': ep.id },
      el(
        'div',
        { className: 'pc-ep-main' },
        el('h4', { textContent: title }),
        meta || ep.cached ? el('p', { className: 'pc-meta' }, meta || null, ep.cached ? tag('On server') : null) : null,
        meter,
        notes ? el('details', { className: 'pc-notes' }, el('summary', { 'data-action-focus': 'notes', textContent: 'Show notes' }), el('p', { textContent: notes })) : null,
      ),
      el(
        'div',
        { className: 'pc-ep-actions' },
        chip(label, { className: 'pc-chip pc-play', 'data-action': 'play', 'aria-label': `${label}: ${title}` }),
        chip('Played', {
          'data-action': 'played', 'aria-pressed': ep.finished, 'aria-label': `Played: ${title}`,
          title: ep.finished ? 'Mark as unplayed' : 'Mark as played',
        }),
        el('a', {
          className: 'pc-chip', href: base + episodePath(ep.id, '/download'), download: '', textContent: 'Download',
          'data-action-focus': 'download', 'aria-label': `Download: ${title}`,
        }),
      ),
    )
  }

  function repaint(id) {
    const ep = ui && page?.items.find((item) => item.id === id)
    const old = ep && ui.list.querySelector(`[data-episode="${CSS.escape(String(id))}"]`)
    if (!old) return
    const focus = old.contains(document.activeElement) ? document.activeElement : null
    const key = focus?.dataset.action ? `[data-action="${focus.dataset.action}"]` : focus?.dataset.actionFocus ? `[data-action-focus="${focus.dataset.actionFocus}"]` : null
    const open = old.querySelector('details')?.open
    const fresh = row(ep)
    const details = fresh.querySelector('details')
    if (details) details.open = Boolean(open)
    old.replaceWith(fresh)
    if (key) fresh.querySelector(key)?.focus()
  }

  function playEpisode(ep) {
    const { audio } = ui
    if (track?.id === ep.id) {
      if (audio.paused) audio.play().catch(() => {})
      else audio.pause()
      return
    }
    stopTrack(true)
    const show = selected()
    track = trackFor(ep, show.id)
    ui.nowTitle.textContent = track.title
    ui.nowShow.textContent = titleOf(show)
    ui.player.hidden = false
    say(ui.saveStatus, '')
    audio.src = base + episodePath(ep.id, '/stream')
    audio.defaultPlaybackRate = audio.playbackRate = speed
    audio.play().catch(() => {})
    repaint(ep.id)
  }

  function capture() {
    if (!track?.ready || !ui) return
    track.positionMs = Math.round(ui.audio.currentTime * 1000)
  }

  function stopTrack(save) {
    const t = track
    if (!t) return
    capture()
    track = null
    clearInterval(saveTimer)
    ui.audio.pause()
    ui.audio.removeAttribute('src')
    ui.audio.load()
    if (save) queueSave(t)
    else t.dropped = true
    repaint(t.id)
  }

  function queueSave(t = track) {
    if (!t) return saving
    saving = saving.then(() => putProgress(t)).catch(() => {})
    return saving
  }

  async function putProgress(t) {
    if (t.dropped || state.user !== t.user) return
    if (t.conflict) return conflict(t)
    const body = { positionMs: Math.max(0, Math.round(t.positionMs)), finished: t.finished, revision: t.revision }
    if (body.positionMs === t.savedMs && body.finished === t.savedFinished) return
    try {
      const response = await api(episodePath(t.id, '/progress'), { method: 'PUT', ...jsonBody(body) })
      if (response.status === 409) {
        response.body?.cancel().catch(() => {})
        t.conflict = true
        return conflict(t)
      }
      if (!response.ok) throw new Error('save failed')
      const saved = await response.json()
      const before = t.savedFinished
      Object.assign(t, { revision: saved.revision, savedMs: saved.positionMs, savedFinished: saved.finished })
      if (state.user !== t.user || t.dropped) return
      if (ui && t === track) say(ui.saveStatus, '')
      applySaved(t, saved, before)
    } catch {
      if (!t.dropped && state.user === t.user) notify(t, 'Could not save progress.', ['Try again', () => queueSave(t)])
    }
  }

  function conflict(t) {
    notify(t, `“${t.title}” changed on another device. Reload its saved position to continue.`, ['Reload', () => reloadProgress(t)])
  }

  function notify(t, text, action) {
    if (ui && t.user === user) say(t === track ? ui.saveStatus : ui.notice, text, action, true)
  }

  function applySaved(t, saved, before) {
    const show = shows.find((item) => item.id === t.showId)
    if (show && saved.finished !== before) {
      show.unplayed = Math.max(0, show.unplayed + (saved.finished ? -1 : 1))
      if (ui) {
        paintShows()
        if (show.id === selectedId) paintHeader()
      }
    }
    const ep = page?.items.find((item) => item.id === t.id)
    if (!ep) return
    if (filters.unplayed && saved.finished) return loadEpisodes()
    Object.assign(ep, { positionMs: saved.positionMs, finished: saved.finished, revision: saved.revision, updatedAt: saved.updatedAt })
    repaint(ep.id)
  }

  async function reloadProgress(t) {
    const id = session
    try {
      const ep = await apiJson(episodePath(t.id, '/progress'))
      if (stale(id) || t.user !== user) return
      Object.assign(t, {
        revision: ep.revision, positionMs: ep.positionMs, finished: ep.finished,
        savedMs: ep.positionMs, savedFinished: ep.finished, conflict: false,
      })
      if (t === track && t.ready) ui.audio.currentTime = ep.positionMs / 1000
      say(t === track ? ui.saveStatus : ui.notice, 'Progress reloaded.')
      const listed = page?.items.find((item) => item.id === t.id)
      if (listed) {
        Object.assign(listed, ep)
        repaint(ep.id)
      }
      loadShows(true)
    } catch {
      if (!stale(id)) notify(t, 'Could not reload progress.', ['Try again', () => reloadProgress(t)])
    }
  }

  async function togglePlayed(ep, button) {
    const t = track?.id === ep.id ? track : trackFor(ep, selectedId)
    if (t === track) {
      ui.audio.pause()
      capture()
    }
    t.finished = !t.finished
    if (!t.finished) {
      t.positionMs = 0
      if (t === track && t.ready) ui.audio.currentTime = 0
    }
    button.disabled = true
    await queueSave(t)
    button.disabled = false
  }

  function paintAutomation(a) {
    ui.autoButton.hidden = !a
    ui.autoLine.hidden = !a?.intervalHours
    if (!a) {
      if (!ui.autoForm.hidden) closeAutomation()
      return
    }
    const parts = []
    if (a.intervalHours) {
      parts.push(`Automatic downloads ${intervalLabel(a.intervalHours).toLowerCase()}, ${a.maxNew ? 'up to ' + a.maxNew + ' new' : 'check only'}`)
      if (needsPassword(a)) {
        if (a.status !== 'authorization-expired') parts.push('authorization ended')
      } else {
        if (a.nextRun != null) {
          const label = a.nextRun < a.nextCheck ? 'next retry ' : 'next check '
          parts.push(label + (a.nextRun > Date.now() + 60000 ? fromNow(a.nextRun) : 'soon'))
        }
        if (a.expires - Date.now() < RENEW_SOON) parts.push('authorization ends ' + (fromNow(a.expires) ?? 'soon'))
      }
    }
    const status = AUTO_STATUS[a.status]
    ui.autoLine.replaceChildren(parts.join(' · '), ...(status ? [tag(status[0], status[1])] : []))
    if (!ui.autoForm.hidden && !autoBusy) syncAutomationFields()
  }

  function syncAutomationFields() {
    const a = selected()?.automation
    if (!a) return
    const on = ui.autoInterval.value !== '0'
    const required = on && needsPassword(a)
    ui.autoMax.disabled = ui.autoKeep.disabled = !on
    ui.autoPasswordField.hidden = !on
    if (!on) ui.autoPassword.value = ''
    ui.autoPassword.required = required
    ui.autoPasswordHint.textContent = !required
      ? `Optional. Enter it to renew. The current authorization ends ${day(a.expires)}.`
      : a.intervalHours
        ? `Authorization ended. Enter it to renew for ${AUTH_DAYS} days.`
        : `Required to turn this on. Authorizes checks for ${AUTH_DAYS} days.`
  }

  function openAutomation() {
    const a = selected()?.automation
    if (!a) return
    ui.autoInterval.value = String(a.intervalHours)
    ui.autoMax.value = String(a.maxNew)
    ui.autoKeep.value = String(a.keep)
    ui.autoPassword.value = ''
    say(ui.autoStatus, '')
    syncAutomationFields()
    ui.autoForm.hidden = false
    ui.autoButton.setAttribute('aria-expanded', 'true')
    ui.autoInterval.focus()
  }

  function closeAutomation(focus = false) {
    autoSeq += 1
    autoBusy = false
    if (!ui) return
    ui.autoPassword.value = ''
    ui.autoFields.disabled = false
    ui.autoForm.hidden = true
    ui.autoButton.setAttribute('aria-expanded', 'false')
    if (focus) ui.autoButton.focus()
  }

  async function saveAutomation() {
    const show = selected()
    if (!show?.automation || autoBusy) return
    const body = { intervalHours: Number(ui.autoInterval.value), maxNew: Number(ui.autoMax.value), keep: Number(ui.autoKeep.value) }
    if (body.intervalHours && ui.autoPassword.value) body.password = ui.autoPassword.value
    const request = { method: 'PATCH', ...jsonBody(body) }
    ui.autoPassword.value = ''
    const id = session
    const seq = ++autoSeq
    autoBusy = true
    ui.autoFields.disabled = true
    say(ui.autoStatus, 'Saving…')
    try {
      const updated = await apiJson(showPath(show.id, '/automation'), request)
      if (stale(id)) return
      replaceShow(updated)
      if (updated.id === selectedId) paintHeader()
      if (seq !== autoSeq) return
      closeAutomation(true)
      loadEpisodes()
      const a = updated.automation
      say(
        ui.notice,
        a?.intervalHours
          ? `Podcast schedule saved · ${intervalLabel(a.intervalHours).toLowerCase()}` + (authorized(a) ? `, authorized until ${day(a.expires)}.` : '.')
          : 'Automatic downloads off. Episodes already downloaded stay on the server.',
      )
    } catch (error) {
      if (stale(id) || seq !== autoSeq) return
      autoBusy = false
      ui.autoFields.disabled = false
      say(ui.autoStatus, AUTO_ERRORS[error.status] || 'Could not save automatic downloads. Try again.', null, true)
      ;(error.status === 403 && !ui.autoPasswordField.hidden ? ui.autoPassword : ui.autoInterval).focus()
    }
  }

  function replaceShow(show) {
    if (showsCtl) added.set(show.id, show)
    const index = shows.findIndex((item) => item.id === show.id)
    if (index < 0) shows = [show, ...shows]
    else shows[index] = show
    paintShows()
  }

  function showDirectory(on) {
    ui.view.dataset.mode = on ? 'directory' : 'library'
    ui.directory.root.hidden = !on
    ui.body.hidden = ui.addForm.hidden = ui.find.hidden = on
    say(ui.addStatus, '')
    if (on) ui.directory.focus()
    else ui.find.focus()
  }

  function reveal(id) {
    select(id)
    ui.title.focus()
  }

  function openShow(id) {
    showDirectory(false)
    if (shows.some((show) => show.id === id)) return reveal(id)
    opening = id
    ui.showsTitle.focus()
    loadShows()
  }

  function subscribed(show, go) {
    replaceShow(show)
    if (!go) return
    showDirectory(false)
    say(ui.addStatus, `Subscribed to ${titleOf(show)}.`)
    reveal(show.id)
  }

  async function subscribeTo(url) {
    if (!url) return
    const id = session
    ui.subscribe.disabled = true
    say(ui.addStatus, 'Adding podcast…')
    try {
      const show = await apiJson('/enve/podcasts', { method: 'POST', ...jsonBody({ url }) })
      if (stale(id)) return
      ui.feed.value = ''
      replaceShow(show)
      say(ui.addStatus, `Subscribed to ${titleOf(show)}.`)
      select(show.id)
    } catch (error) {
      if (stale(id)) return
      const messages = {
        400: 'Check the feed address.',
        403: 'Use a public HTTPS feed or a host your server allows.',
        409: 'You already follow this podcast.',
        413: 'This feed is larger than 6 MiB.',
        422: 'Use an RSS or Atom feed with audio episodes.',
      }
      say(ui.addStatus, messages[error.status] || 'Could not add this podcast. Try again.', null, true)
    } finally {
      if (!stale(id)) ui.subscribe.disabled = shows.length >= limit
    }
  }

  async function refresh(button) {
    const show = selected()
    const id = session
    button.disabled = true
    say(ui.notice, 'Checking the feed…')
    try {
      const updated = await apiJson(showPath(show.id, '/refresh'), { method: 'POST', ...jsonBody({}) })
      if (stale(id)) return
      replaceShow(updated)
      say(ui.notice, `Feed checked · ${counts(updated)}.`)
      if (selectedId === updated.id) {
        paintHeader()
        loadEpisodes()
      }
    } catch {
      if (!stale(id)) say(ui.notice, 'Could not refresh this feed.', ['Try again', () => refresh(button)])
    } finally {
      button.disabled = false
    }
  }

  async function remove(button) {
    const show = selected()
    if (!confirm(`Remove “${titleOf(show)}”? Its episodes and your listening progress for them will be deleted.`)) return
    const id = session
    button.disabled = true
    try {
      const response = await api(showPath(show.id), { method: 'DELETE' })
      response.body?.cancel().catch(() => {})
      if (!response.ok && response.status !== 404) throw new Error('remove failed')
      if (stale(id)) return
      if (track?.showId === show.id) {
        stopTrack(false)
        ui.player.hidden = true
      }
      if (showsCtl) added.set(show.id, null)
      ui.directory.removed(show.id)
      shows = shows.filter((item) => item.id !== show.id)
      if (selectedId !== show.id) return paintShows()
      episodesCtl?.abort()
      selectedId = null
      page = null
      ui.view.dataset.view = 'shows'
      say(ui.notice, '')
      paintShows()
      paintHeader()
      say(ui.addStatus, `Removed ${titleOf(show)}.`)
      ui.showsTitle.focus()
    } catch {
      if (!stale(id)) say(ui.notice, 'Could not remove this show.', ['Try again', () => remove(button)])
    } finally {
      button.disabled = false
    }
  }

  function open(root) {
    close()
    session += 1
    user = state.user
    if (owner !== user) {
      owner = user
      shows = []
      selectedId = null
      filters = { page: 1, q: '', unplayed: false }
      speed = 1
    }
    listeners = new AbortController()
    build(root)
    ui.search.value = filters.q
    if (shows.length) paintShows()
    paintHeader()
    loadShows()
  }

  function close() {
    session += 1
    showsCtl?.abort()
    episodesCtl?.abort()
    showsCtl = episodesCtl = null
    clearTimeout(searchTimer)
    clearInterval(saveTimer)
    closeAutomation()
    opening = null
    added.clear()
    ui?.directory.destroy()
    listeners?.abort()
    listeners = null
    if (track) {
      capture()
      queueSave(track)
      track = null
    }
    if (ui) {
      ui.feed.value = ''
      ui.audio.pause()
      ui.audio.removeAttribute('src')
      ui.audio.load()
    }
    ui = page = null
  }

  function pause() {
    ui?.audio.pause()
  }

  return { open, close, pause }
}
