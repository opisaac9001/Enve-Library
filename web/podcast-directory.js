import { el, plural, titleOf, length, day, say, chip } from './podcast-view.js'

const REGIONS = (
  'AE AG AI AL AM AO AR AT AU AZ BA BB BE BF BG BH BJ BM BN BO BR BS BT BW BY BZ CA CD CG CH CI CL CM CN CO CR CV CY CZ ' +
  'DE DK DM DO DZ EC EE EG ES FI FJ FM FR GA GB GD GE GH GM GR GT GW GY HK HN HR HU ID IE IL IN IQ IS IT JM JO JP KE KG KH ' +
  'KN KR KW KY KZ LA LB LC LK LR LT LU LV LY MA MD ME MG MK ML MM MN MO MR MS MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR ' +
  'NZ OM PA PE PG PH PK PL PT PW PY QA RO RS RU RW SA SB SC SE SG SI SK SL SN SR ST SV SZ TC TD TH TJ TM TN TO TR TT TW TZ ' +
  'UA UG US UY UZ VC VE VG VN VU XK YE ZA ZM ZW'
).split(' ')
const ERRORS = {
  400: 'Check your search and try again.',
  403: 'Podcast search is not available for this account.',
  404: 'These results expired. Search again to continue.',
  409: 'You reached your podcast limit. Remove a show to subscribe to another.',
  413: 'This feed exceeds the 6 MiB limit.',
  422: 'This show’s feed could not be read. Try another show.',
  429: 'Podcast search is busy. Wait a moment and try again.',
  502: 'Apple Podcasts is not responding right now. Try again later.',
}
const NO_RETRY = new Set([400, 403, 409, 413, 422])

function regions() {
  let names
  try { names = new Intl.DisplayNames(undefined, { type: 'region' }) } catch {}
  return REGIONS.map((code) => [code, names?.of(code) || code]).sort((a, b) => a[1].localeCompare(b[1]))
}

const failure = (error) => ERRORS[error?.status] || 'Could not reach podcast search. Try again.'

export function podcastDirectory({ apiJson, jsonBody, atLimit, onOpen, onSubscribed, onBack }) {
  let alive = true
  let query = null
  let results = null
  let preview = null
  let searchCtl = null
  let previewCtl = null
  let searchSeq = 0
  let previewSeq = 0
  const subscribing = new Set()

  const back = chip('← My podcasts')
  const term = el('input', {
    id: 'pd-term', type: 'search', minLength: 2, maxLength: 120, required: true, autocomplete: 'off', spellcheck: false,
    placeholder: 'Show name, topic or publisher', 'aria-describedby': 'pd-privacy',
  })
  const country = el('select', { id: 'pd-country', 'aria-describedby': 'pd-privacy' },
    ...regions().map(([code, name]) => el('option', { value: code, textContent: name })))
  country.value = 'US'
  const submit = el('button', { type: 'submit', className: 'btn btn-primary btn-small', textContent: 'Search' })
  const form = el(
    'form',
    { className: 'pd-form', role: 'search', 'aria-label': 'Find podcasts' },
    el('div', { className: 'pc-field pd-term' }, el('label', { htmlFor: 'pd-term', textContent: 'Search Apple Podcasts' }), term),
    el('div', { className: 'pc-field pd-country' }, el('label', { htmlFor: 'pd-country', textContent: 'Region' }), country),
    submit,
  )
  const privacy = el('p', {
    id: 'pd-privacy', className: 'pc-meta',
    textContent: 'Searching sends your search words and chosen region to Apple. Your library and account details stay on this server.',
  })
  const formStatus = el('p', { className: 'pc-status', role: 'status' })

  const resultsTitle = el('h3', { id: 'pd-results-title', tabIndex: -1, textContent: 'Results' })
  const resultsStatus = el('p', { className: 'pc-status', role: 'status' })
  const list = el('ul', { className: 'pd-list', 'aria-labelledby': 'pd-results-title' })
  const prev = chip('Previous')
  const next = chip('Next')
  const pageLabel = el('span')
  const pager = el('nav', { className: 'pc-pager', 'aria-label': 'Result pages', hidden: true }, prev, pageLabel, next)
  const resultsPane = el(
    'section',
    { className: 'pc-card pd-results', 'aria-labelledby': 'pd-results-title' },
    resultsTitle, resultsStatus, list, pager,
  )

  const toResults = chip('← Results', { className: 'pc-chip pd-to-results' })
  const pvTitle = el('h3', { id: 'pd-preview-title', tabIndex: -1, textContent: 'Preview' })
  const pvAuthor = el('p', { className: 'pd-publisher' })
  const pvMeta = el('p', { className: 'pc-meta' })
  const pvAction = el('div', { className: 'pd-actions' })
  const pvStatus = el('p', { className: 'pc-status', role: 'status' })
  const pvDescription = el('p', { className: 'pd-description' })
  const expand = el('button', { type: 'button', className: 'pc-link', hidden: true })
  function describe(text, full = false) {
    const long = text.length > 240
    pvDescription.textContent = long && !full ? text.slice(0, 240).replace(/\s+\S*$/, '') + '…' : text
    expand.hidden = !long
    expand.textContent = full ? 'Show less' : 'Read more'
    expand.setAttribute('aria-expanded', String(full))
  }
  expand.onclick = () => describe(preview.data.description, expand.getAttribute('aria-expanded') !== 'true')
  const pvEpisodesTitle = el('h4', { id: 'pd-episodes-title', textContent: 'Recent episodes' })
  const pvEpisodes = el('ol', { className: 'pd-episodes', 'aria-labelledby': 'pd-episodes-title' })
  const previewPane = el(
    'section',
    { className: 'pc-card pd-preview', 'aria-labelledby': 'pd-preview-title' },
    el('header', { className: 'pd-preview-head' }, toResults, el('div', { className: 'pc-ep-title' }, pvTitle, pvAuthor, pvMeta)),
    pvAction, pvStatus, pvDescription, expand, pvEpisodesTitle, pvEpisodes,
  )

  const root = el(
    'section',
    { className: 'pd', 'aria-label': 'Find podcasts', 'data-step': 'results', hidden: true },
    el('div', { className: 'pd-head' }, back, el('h2', { className: 'pd-heading', textContent: 'Find podcasts' })),
    form, privacy, formStatus,
    el('div', { className: 'pd-body' }, resultsPane, previewPane),
  )

  const regionName = (code) => country.querySelector(`option[value="${code}"]`)?.textContent || code

  function sayFailure(node, error, retry) {
    if (error?.status === 404) return say(node, failure(error), ['Search again', () => search(query, 1, true)])
    const message = node === pvStatus && error?.status === 502
      ? 'The publisher’s feed is unavailable. Try again later.' : failure(error)
    say(node, message, NO_RETRY.has(error?.status) ? null : ['Try again', retry], true)
  }

  function setStep(step, focus) {
    root.dataset.step = step
    focus?.focus()
  }

  function search(q, page, focusResults = false) {
    if (!alive || !q) return
    searchCtl?.abort()
    const ctl = (searchCtl = new AbortController())
    const seq = ++searchSeq
    query = q
    clearPreview()
    list.inert = true
    submit.disabled = prev.disabled = next.disabled = true
    list.setAttribute('aria-busy', 'true')
    list.classList.add('is-loading')
    say(formStatus, '')
    say(resultsStatus, 'Searching Apple Podcasts…')
    apiJson('/enve/podcasts/search', { method: 'POST', signal: ctl.signal, ...jsonBody({ term: q.term, country: q.country, page }) })
      .then((result) => {
        if (!alive || seq !== searchSeq) return
        results = result
        paintResults()
        if (focusResults) resultsTitle.focus()
      })
      .catch((error) => {
        if (!alive || seq !== searchSeq || ctl.signal.aborted) return
        sayFailure(resultsStatus, error, () => search(q, page, focusResults))
        if (page === 1) {
          results = null
          list.replaceChildren()
          pager.hidden = true
        } else paintPager()
      })
      .finally(() => {
        if (!alive || seq !== searchSeq) return
        list.inert = false
        submit.disabled = false
        list.removeAttribute('aria-busy')
        list.classList.remove('is-loading')
      })
  }

  function paintPager() {
    if (!results) return
    const pages = Math.max(1, Math.ceil(results.total / results.pageSize))
    pager.hidden = pages < 2
    pageLabel.textContent = `Page ${results.page} of ${pages}`
    prev.disabled = results.page <= 1
    next.disabled = results.page >= pages
  }

  function paintResults() {
    const { items, total, page, pageSize } = results
    paintPager()
    if (!items.length) {
      say(resultsStatus, '')
      list.replaceChildren(el('li', {
        className: 'pc-empty',
        textContent: `No shows found for “${query.term}” in ${regionName(query.country)}. Try other words or another region.`,
      }))
      return
    }
    const first = (page - 1) * pageSize + 1
    say(resultsStatus, `${first.toLocaleString()}–${(first + items.length - 1).toLocaleString()} of ${plural(total, 'show')} in ${regionName(query.country)}`)
    list.replaceChildren(...items.map(resultRow))
  }

  function resultRow(item) {
    const title = titleOf(item)
    const meta = [
      item.episodes != null ? plural(item.episodes, 'episode') + ' listed' : null,
      item.updatedAt ? 'Updated ' + day(item.updatedAt) : null,
    ].filter(Boolean).join(' · ')
    const action = item.showId != null
      ? chip('Open', { className: 'pc-chip pc-play', 'aria-label': `Open ${title}` })
      : chip('Preview', { 'aria-label': `Preview ${title}`, 'data-choice': item.choice })
    action.onclick = () => (item.showId != null ? onOpen(item.showId) : openPreview(item))
    return el(
      'li',
      { className: 'pd-item' + (preview?.item === item ? ' is-current' : ''), 'aria-current': preview?.item === item ? 'true' : null },
      el(
        'div',
        { className: 'pd-item-main' },
        item.genre ? el('p', { className: 'pd-genre', textContent: item.genre }) : null,
        el('h4', { className: 'pd-title', textContent: title }),
        item.author ? el('p', { className: 'pd-publisher', textContent: item.author }) : null,
        meta || item.explicit || item.showId != null
          ? el('p', { className: 'pc-meta pd-tags' }, meta || null,
            item.explicit ? el('span', { className: 'pc-tag', textContent: 'Explicit' }) : null,
            item.showId != null ? el('span', { className: 'pc-tag', textContent: 'Subscribed' }) : null)
          : null,
      ),
      action,
    )
  }

  function clearPreview() {
    previewCtl?.abort()
    previewSeq += 1
    preview = null
    pvEpisodes.removeAttribute('aria-busy')
    pvTitle.textContent = 'Preview'
    pvAuthor.textContent = pvMeta.textContent = ''
    describe('')
    pvAction.replaceChildren()
    pvEpisodes.replaceChildren()
    pvEpisodesTitle.hidden = true
    say(pvStatus, 'Choose a show to preview its details and recent episodes.')
    root.dataset.step = 'results'
  }

  function openPreview(item) {
    if (!alive) return
    previewCtl?.abort()
    const ctl = (previewCtl = new AbortController())
    const seq = ++previewSeq
    preview = { item, data: null }
    paintResults()
    pvTitle.textContent = titleOf(item)
    pvAuthor.textContent = item.author || ''
    pvMeta.textContent = ''
    describe('')
    pvAction.replaceChildren()
    pvEpisodes.replaceChildren()
    pvEpisodesTitle.hidden = true
    pvEpisodes.setAttribute('aria-busy', 'true')
    say(pvStatus, 'Loading preview…')
    setStep('preview', pvTitle)
    apiJson('/enve/podcasts/preview', { method: 'POST', signal: ctl.signal, ...jsonBody({ choice: item.choice }) })
      .then((data) => {
        if (!alive || seq !== previewSeq) return
        preview.data = data
        if (data.showId != null) item.showId = data.showId
        paintPreview()
      })
      .catch((error) => {
        if (!alive || seq !== previewSeq || ctl.signal.aborted) return
        sayFailure(pvStatus, error, () => openPreview(item))
      })
      .finally(() => {
        if (alive && seq === previewSeq) pvEpisodes.removeAttribute('aria-busy')
      })
  }

  function paintPreview() {
    const { item, data } = preview
    pvTitle.textContent = titleOf(data)
    pvAuthor.textContent = data.author || ''
    pvMeta.replaceChildren(
      [item.genre, plural(data.total, 'episode') + ' in the feed'].filter(Boolean).join(' · '),
      ...(item.explicit ? [' ', el('span', { className: 'pc-tag', textContent: 'Explicit' })] : []),
    )
    describe(data.description || '')
    pvEpisodesTitle.hidden = !data.episodes.length
    pvEpisodes.replaceChildren(...data.episodes.map((ep) => el(
      'li',
      {},
      el('span', { className: 'pd-ep-title', textContent: titleOf(ep) }),
      el('span', { className: 'pc-meta', textContent: [day(ep.publishedAt), ep.durationMs ? length(ep.durationMs) : null].filter(Boolean).join(' · ') }),
    )))
    paintAction()
  }

  function paintAction() {
    const { item, data } = preview
    const title = titleOf(data)
    say(pvStatus, '')
    if (item.showId != null) {
      const open = el('button', { type: 'button', className: 'btn btn-primary btn-small', textContent: 'Open show' })
      open.onclick = () => onOpen(item.showId)
      pvAction.replaceChildren(open, el('span', { className: 'pc-meta', textContent: 'Already in your podcasts.' }))
      return
    }
    const busy = subscribing.has(item.choice)
    const button = el('button', {
      type: 'button', className: 'btn btn-primary btn-small', textContent: busy ? 'Subscribing…' : 'Subscribe',
      disabled: busy || atLimit(), 'aria-label': `Subscribe to ${title}`,
    })
    button.onclick = () => subscribe(item)
    pvAction.replaceChildren(button)
    if (atLimit()) say(pvStatus, ERRORS[409], null, true)
  }

  async function subscribe(item) {
    if (!alive || subscribing.has(item.choice) || preview?.item !== item || !preview.data) return
    subscribing.add(item.choice)
    paintAction()
    say(pvStatus, 'Subscribing…')
    try {
      const show = await apiJson('/enve/podcasts', { method: 'POST', ...jsonBody({ choice: item.choice }) })
      if (!alive) return
      item.showId = show.id
      const current = !root.hidden && root.dataset.step === 'preview' && preview?.item === item
      for (const match of results?.items ?? []) if (match.choice === item.choice) match.showId = show.id
      if (results) paintResults()
      onSubscribed(show, current)
    } catch (error) {
      subscribing.delete(item.choice)
      if (!alive || preview?.item !== item || !preview.data) return
      paintAction()
      sayFailure(pvStatus, error, () => subscribe(item))
      pvAction.querySelector('button')?.focus()
      return
    }
    subscribing.delete(item.choice)
    if (alive && preview?.data && preview.item === item) paintAction()
  }

  form.onsubmit = (event) => {
    event.preventDefault()
    const text = term.value.trim()
    if (text.length < 2 || text.length > 120) {
      say(formStatus, 'Enter 2 to 120 characters to search.', null, true)
      term.focus()
      return
    }
    const code = country.value.toUpperCase()
    if (!/^[A-Z]{2}$/.test(code)) return
    search({ term: text, country: code }, 1)
  }
  prev.onclick = () => results && search(query, results.page - 1, true)
  next.onclick = () => results && search(query, results.page + 1, true)
  toResults.onclick = () => {
    const choice = preview?.item.choice
    setStep('results', (choice && list.querySelector(`[data-choice="${CSS.escape(choice)}"]`)) || resultsTitle)
  }
  back.onclick = onBack
  clearPreview()
  say(resultsStatus, 'Search by show name, topic or publisher.')

  return {
    root,
    focus: () => (form.getClientRects().length ? term : pvTitle).focus(),
    removed(id) {
      if (!results) return
      for (const item of results.items) if (item.showId === id) delete item.showId
      if (preview?.data && preview.item.showId == null) paintAction()
      paintResults()
    },
    refresh() {
      const button = preview?.data && preview.item.showId == null && !subscribing.has(preview.item.choice) && pvAction.querySelector('button')
      if (button && button.disabled !== atLimit()) paintAction()
    },
    destroy() {
      alive = false
      searchCtl?.abort()
      previewCtl?.abort()
      searchCtl = previewCtl = null
      query = results = preview = null
      subscribing.clear()
      term.value = ''
      root.remove()
    },
  }
}
