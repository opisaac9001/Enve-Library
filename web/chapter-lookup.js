const REGIONS = ['us', 'uk', 'de', 'fr', 'ca', 'au', 'jp', 'in', 'it', 'es']
const ASIN = /^[A-Z0-9]{10}$/
const PAGE_SIZE = 50

function describeFailure(status) {
  switch (status) {
    case 400: return 'Enter a 10-character ASIN and choose a region.'
    case 403: return 'You no longer have permission to look up chapters for this book.'
    case 404: return 'This audiobook is no longer available to your account.'
    case 409: return 'The chapters changed since you opened the editor. Load the latest chapters, then search again.'
    case 422: return 'Audnexus has no chapters for this ASIN in that region.'
    case 429: return 'Chapter lookup is busy. Wait a moment and try again.'
    case 502: return 'Audnexus is unavailable right now. Try again later.'
    default: return 'Could not look up chapters. Try again.'
  }
}

export function chapterLookupPanel({ el, id, initial, path, apiJson, current, draftCount, totalMs, formatTime, onApply, onConflict }) {
  let controller = null
  let result = null
  let variantIndex = 0
  let page = 0

  const toggle = el('button', {
    type: 'button', className: 'btn btn-ghost btn-small', 'aria-expanded': 'false', 'aria-controls': `${id}-lookup`,
  }, 'Find chapters')

  const asin = el('input', {
    id: `${id}-asin`, type: 'text', value: (initial.asin ?? '').toUpperCase(), maxLength: 10, autocomplete: 'off',
    spellcheck: false, autocapitalize: 'characters', inputMode: 'text', 'aria-describedby': `${id}-lookup-note`,
  })
  const region = el('select', { id: `${id}-region` },
    ...REGIONS.map((code) => el('option', { value: code }, code.toUpperCase())))
  region.value = REGIONS.includes(initial.region) ? initial.region : 'us'
  const search = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Search')
  const status = el('p', { className: 'chapter-lookup-status', role: 'status' })
  const results = el('div', { className: 'chapter-lookup-results', hidden: true })

  const root = el('section', { id: `${id}-lookup`, className: 'chapter-lookup', hidden: true, 'aria-labelledby': `${id}-lookup-title` },
    el('h3', { id: `${id}-lookup-title` }, 'Find chapters'),
    el('p', { id: `${id}-lookup-note`, className: 'chapter-lookup-note' },
      'Search sends the audiobook ASIN and region to Audnexus. Review the draft before saving.'),
    el('div', { className: 'chapter-lookup-query' },
      el('label', { htmlFor: asin.id }, 'ASIN', asin),
      el('label', { htmlFor: region.id }, 'Region', region),
      search),
    status, results)

  function cancelRequest() {
    controller?.abort()
    controller = null
    root.removeAttribute('aria-busy')
    search.removeAttribute('aria-disabled')
  }

  function clearResults() {
    result = null
    variantIndex = 0
    page = 0
    results.hidden = true
    results.replaceChildren()
  }

  function reset() {
    cancelRequest()
    clearResults()
    status.textContent = ''
  }

  function setOpen(open) {
    if (!open) reset()
    root.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    if (open) asin.focus()
    else if (root.contains(document.activeElement)) toggle.focus()
  }

  async function run() {
    if (controller) return
    const value = asin.value.trim().toUpperCase()
    asin.value = value
    if (!ASIN.test(value)) {
      asin.setAttribute('aria-invalid', 'true')
      status.textContent = describeFailure(400)
      asin.focus()
      return
    }
    asin.removeAttribute('aria-invalid')
    cancelRequest()
    clearResults()
    const request = new AbortController()
    controller = request
    root.setAttribute('aria-busy', 'true')
    search.setAttribute('aria-disabled', 'true')
    status.textContent = 'Searching Audnexus…'
    try {
      const body = await apiJson(`${path}/chapters/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asin: value, region: region.value, chapterRevision: current().chapterRevision }),
        signal: request.signal,
      })
      if (controller !== request) return
      cancelRequest()
      result = body
      status.textContent = 'Chapters from Audnexus · ' + body.asin + ' · ' + body.region.toUpperCase()
      renderResults()
    } catch (error) {
      if (controller !== request) return
      cancelRequest()
      status.textContent = describeFailure(error.status)
      if (error.status === 409) onConflict()
    }
  }

  function variantLabel(variant) {
    return variant.trimmed ? 'Without publisher intro & outro' : 'As published'
  }

  function renderResults() {
    const variant = result.variants[variantIndex]
    const count = variant.chapters.length
    const drafted = draftCount()
    const diff = variant.runtimeMs - totalMs()
    const diffText = diff === 0 ? 'same length' : formatTime(Math.abs(diff)) + (diff > 0 ? ' longer' : ' shorter')
    const children = []

    if (result.variants.length > 1) {
      children.push(el('fieldset', { className: 'chapter-lookup-variants' },
        el('legend', { className: 'visually-hidden' }, 'Chapter version'),
        ...result.variants.map((v, i) => {
          const input = el('input', { type: 'radio', name: `${id}-variant`, value: String(i), checked: i === variantIndex })
          return el('label', {}, input, variantLabel(v))
        })))
    }

    children.push(el('p', { className: 'chapter-lookup-meta' },
      `${count} ${count === 1 ? 'chapter' : 'chapters'} · ${formatTime(variant.runtimeMs)} · ${diffText}`))
    if (!variant.canUseTimings) {
      const reason = !result.accurate ? 'Audnexus hasn’t confirmed these times.'
        : Math.abs(diff) > 2000 ? 'This recording differs by more than two seconds.' : 'A chapter starts past the end of this recording.'
      children.push(el('p', { className: 'chapter-lookup-warning' }, reason + ' Check the edition before using any chapter names.'))
    }

    const start = page * PAGE_SIZE
    const shown = variant.chapters.slice(start, start + PAGE_SIZE)
    if (count > PAGE_SIZE) {
      children.push(el('div', { className: 'chapter-lookup-pages' },
        el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'data-page': -1, disabled: !page }, 'Previous'),
        el('span', { role: 'status' }, `${start + 1}–${start + shown.length} of ${count}`),
        el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'data-page': 1, disabled: start + shown.length >= count }, 'Next')))
    }
    children.push(el('ol', { className: 'chapter-lookup-preview', tabIndex: 0, 'aria-label': variantLabel(variant) + ' chapter preview' },
      ...shown.map((c, index) => el('li', {},
        el('span', { className: 'chapter-lookup-title' }, (start + index + 1) + '. ' + c.title),
        el('span', { className: 'chapter-lookup-time' }, formatTime(c.startMs))))))

    const namesFit = count === drafted
    const useAll = el('button', { type: 'button', className: 'btn btn-primary btn-small', 'data-use': 'all', disabled: !variant.canUseTimings }, 'Use names & times')
    const useNames = el('button', { type: 'button', className: 'btn btn-ghost btn-small', 'data-use': 'names', disabled: !namesFit }, 'Use names only')
    if (!namesFit) {
      const reasonId = `${id}-lookup-reason`
      useNames.setAttribute('aria-describedby', reasonId)
      children.push(el('p', { id: reasonId, className: 'chapter-lookup-note' },
        `To use names only, the chapter count must match your draft (${drafted}).`))
    }
    children.push(el('div', { className: 'chapter-lookup-actions' }, useNames, useAll))

    results.replaceChildren(...children)
    results.hidden = false
  }

  results.addEventListener('change', (event) => {
    if (event.target.type !== 'radio') return
    page = 0
    variantIndex = Number(event.target.value)
    renderResults()
    results.querySelector(`input[value="${variantIndex}"]`)?.focus()
  })

  results.addEventListener('click', (event) => {
    const step = event.target.closest('button[data-page]')?.dataset.page
    if (step) {
      page += Number(step)
      renderResults()
      results.querySelector('.chapter-lookup-preview').focus()
      return
    }
    const mode = event.target.closest('button[data-use]')?.dataset.use
    if (mode) onApply(mode, result.variants[variantIndex])
  })

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.target.tagName !== 'INPUT') return
    event.preventDefault()
    if (event.target === asin) run()
  })

  asin.addEventListener('input', () => {
    asin.removeAttribute('aria-invalid')
    reset()
  })
  region.addEventListener('change', reset)
  search.addEventListener('click', run)
  toggle.addEventListener('click', () => setOpen(root.hidden))

  return {
    toggle,
    root,
    close: () => { if (!root.hidden) setOpen(false) },
    reset,
    applied: (message) => {
      reset()
      status.textContent = message
    },
    refresh: () => { if (result) renderResults() },
  }
}
