import { ratingFields, ratingLines, ratingText } from './provider-ratings.js'
const FIELD_LABELS = {
  ...ratingFields,
  title: 'Title',
  subtitle: 'Subtitle',
  description: 'Description',
  publisher: 'Publisher',
  publishedDate: 'Published',
  language: 'Language',
  pageCount: 'Pages',
  seriesName: 'Series',
  seriesNumber: 'Volume number',
  seriesTotal: 'Books in series',
  categories: 'Categories',
  tags: 'Tags',
  isbn10: 'ISBN-10',
  isbn13: 'ISBN-13',
  openlibraryId: 'Open Library ID',
  applebooksId: 'Apple Books ID',
  googleId: 'Google Books ID',
  audibleId: 'Audible ASIN',
  authors: 'Authors',
  narrator: 'Narrators',
  cover: 'Cover',
  audiobookCover: 'Audiobook cover',
}
const LIST_KEYS = new Set(['categories', 'tags', 'authors', 'narrator'])
const NUMBER_KEYS = new Set(['pageCount', 'seriesNumber', 'seriesTotal'])
const CODE_KEYS = new Set(['isbn10', 'isbn13', 'openlibraryId', 'applebooksId', 'googleId', 'audibleId'])
const COVER_KEYS = new Set(['cover', 'audiobookCover'])
const STORE = 'enve.book-match:'

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter(Boolean))
  return node
}

const empty = (value) => value == null || value === '' || (Array.isArray(value) && !value.length)
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
function idKinds(provider) {
  if (provider === 'Audible') return ['ASIN']
  if (provider === 'AppleBooks') return ['AppleId']
  return provider === 'GoogleBooks' ? ['GoogleId', 'ISBN'] : ['ISBN']
}

const ID_RULES = {
  ISBN: { label: 'ISBN', noun: 'ISBN', valid: /^(\d{9}[\dX]|\d{13})$/,
    placeholder: 'ISBN-10 or ISBN-13', pattern: '[0-9Xx \\-]{10,17}', title: 'A 10- or 13-digit ISBN' },
  ASIN: { label: 'ASIN', noun: 'ASIN', valid: /^[A-Z0-9]{10}$/,
    placeholder: 'B0…', pattern: '\\s*[A-Za-z0-9]{10}\\s*', title: 'A 10-character ASIN' },
  AppleId: { label: 'Apple Books ID', noun: 'Apple Books ID', valid: /^[1-9]\d{0,17}$/,
    placeholder: 'Digits only', pattern: '\\s*[1-9][0-9]{0,17}\\s*', title: 'An Apple Books ID of 1 to 18 digits' },
  GoogleId: { label: 'Volume ID', noun: 'Google Books volume ID', valid: /^[A-Za-z0-9_-]{1,80}$/,
    placeholder: 'Volume ID', pattern: '\\s*[A-Za-z0-9_\\-]{1,80}\\s*', title: 'A Google Books volume ID of up to 80 letters, digits, underscores or hyphens' },
}
const clean = (kind, value) => kind === 'ISBN' || kind === 'ASIN' ? value.replace(/[\s-]/g, '').toUpperCase() : value.trim()

const text = (kind, value) => kind === 'list' ? [value ?? []].flat().join('\n') : String(value ?? '')

function validId(kind, value) {
  return ID_RULES[kind].valid.test(clean(kind, value))
}

function duration(minutes) {
  if (minutes > 0 && minutes < 1) return Math.max(1, Math.round(minutes * 60)) + ' sec'
  const total = Math.round(minutes)
  const hours = Math.floor(total / 60)
  return hours ? `${hours} h ${total % 60} min` : `${total} min`
}

function show(value) {
  if (empty(value)) return el('span', { className: 'bm-unset', textContent: 'Not set' })
  if (Array.isArray(value)) return el('span', { className: 'bm-list' }, ...value.map((item) => el('span', { textContent: item })))
  return String(value)
}

function kindOf(key, value) {
  if (COVER_KEYS.has(key)) return 'cover'
  if (Array.isArray(value) || LIST_KEYS.has(key)) return 'list'
  if (typeof value === 'number' || NUMBER_KEYS.has(key)) return 'number'
  return key === 'description' ? 'long' : 'text'
}

function runtime(localMs, minutes, source) {
  if (!minutes) return null
  if (!localMs) return el('p', { className: 'bm-runtime' }, el('span', {}, `${source} `, el('strong', { textContent: duration(minutes) })))
  const local = localMs / 60000
  const gap = minutes - local
  const ratio = Math.abs(gap) / local
  const tone = ratio <= 0.02 ? ' is-match' : Math.abs(gap) > 2 ? ' is-warn' : ''
  const verdict = Math.round(local) === Math.round(minutes) ? 'Same length'
    : `${duration(Math.abs(gap))} ${gap > 0 ? 'longer' : 'shorter'}${ratio >= 0.1 ? ' · may be a different recording' : ''}`
  return el('p', { className: 'bm-runtime' + tone },
    el('span', {}, 'Here ', el('strong', { textContent: duration(local) })),
    el('span', {}, `${source} `, el('strong', { textContent: duration(minutes) })),
    el('span', { className: 'bm-verdict', textContent: verdict }))
}

export function bookMatch({ apiJson, jsonBody, base, toast, onSaved, getAccountId }) {
  const dialog = document.querySelector('#book-match')
  const heading = el('h2', { id: 'book-match-title', textContent: 'Match metadata' })
  const closeButton = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Close' })
  const subject = el('p', { className: 'bm-subject' })
  const steps = el('ol', { className: 'bm-steps' }, el('li', { textContent: 'Find the edition' }), el('li', { textContent: 'Review fields' }))
  const body = el('div', { className: 'bm-body' })
  const status = el('p', { className: 'bm-status', tabIndex: -1 })
  const actions = el('div', { className: 'dialog-actions' })
  const footer = el('div', { className: 'bm-footer' }, status, actions)

  const provider = el('select', { id: 'bm-provider' })
  const titleMode = el('label', {}, el('input', { type: 'radio', name: 'bm-mode', value: 'title' }), el('span', { textContent: 'Title & author' }))
  const legend = el('legend', { textContent: 'Search by' })
  const modes = el('fieldset', { className: 'bm-modes' }, legend, titleMode)
  const identifier = el('input', { type: 'text', id: 'bm-identifier', autocomplete: 'off', spellcheck: false, className: 'bm-code' })
  const idName = el('span')
  const idField = el('label', { className: 'bm-input bm-wide', htmlFor: identifier.id }, idName, identifier)
  const title = el('input', { type: 'text', maxLength: 200, id: 'bm-title', autocomplete: 'off' })
  const author = el('input', { type: 'text', maxLength: 200, id: 'bm-author', autocomplete: 'off' })
  const hint = el('p', { className: 'bm-hint bm-wide' })
  const searchButton = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Search' })
  const form = el('form', { className: 'bm-search' },
    el('label', { className: 'bm-input', htmlFor: provider.id }, el('span', { textContent: 'Source' }), provider),
    modes, idField,
    el('label', { className: 'bm-input', htmlFor: title.id }, el('span', { textContent: 'Title' }), title),
    el('label', { className: 'bm-input', htmlFor: author.id }, el('span', { textContent: 'Author' }), author),
    el('div', { className: 'bm-search-row bm-wide' }, hint, searchButton))
  const results = el('section', { className: 'bm-results' })
  results.setAttribute('aria-label', 'Editions')

  const button = (text, onclick, style) => el('button', { type: 'button', className: `btn btn-${style}`, textContent: text, onclick })
  const backButton = button('Back to results', backToResults, 'ghost')
  const againButton = button('Search again', searchAgain, 'ghost')
  const applyButton = button('Apply', apply, 'primary')
  const rereviewButton = button('Review again', () => startReview(chosen), 'primary')
  const countText = el('p', { className: 'bm-count' })

  status.setAttribute('role', 'status')
  dialog.setAttribute('aria-labelledby', heading.id)
  dialog.replaceChildren(el('div', { className: 'admin-heading' }, heading, closeButton), subject, steps, body, footer)

  const thumbnails = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue
      thumbnails.unobserve(target)
      target.src = target.dataset.src
    }
  }, { root: dialog, rootMargin: '80px' })

  let book
  let info
  let found
  let chosen
  let review
  let entries = []
  let controller
  let busy = false
  let applying = false
  let stale = false
  let step = 'search'
  let mode = 'title'
  let scope = ''
  let saved = { provider: '', unchecked: [] }
  const memory = { ISBN: '', ASIN: '', AppleId: '', GoogleId: '' }

  const path = () => '/books/' + encodeURIComponent(book.id) + '/match'
  const sourceLabel = () => info.providers.find(({ id }) => id === provider.value)?.label ?? provider.value
  const selected = () => entries.filter((entry) => entry.box.checked && !entry.locked)
  const ready = () => mode === 'title' ? Boolean(title.value.trim()) : validId(mode, identifier.value)

  function recall() {
    let stored
    try {
      stored = scope && JSON.parse(localStorage.getItem(scope))
    } catch {}
    return {
      provider: typeof stored?.provider === 'string' ? stored.provider : '',
      unchecked: Array.isArray(stored?.unchecked) ? stored.unchecked.filter((key) => Object.hasOwn(FIELD_LABELS, key)) : [],
    }
  }

  function remember(patch) {
    if (!scope) return
    try {
      localStorage.setItem(scope, JSON.stringify({ ...recall(), ...patch }))
    } catch {}
  }

  function say(text, focus) {
    status.textContent = text
    if (focus) status.focus()
  }

  function explain(error, fallback) {
    if (error.name === 'TypeError') return 'The connection dropped. Check your network and try again.'
    if (error.status === 403) return 'You don’t have permission to change this book’s metadata.'
    if (error.status === 400) return step === 'review' ? 'Check the selected values, dates and identifiers.' : 'Check your search terms or identifier.'
    if (error.status === 404) return 'This book or match is unavailable. Reopen the book and search again.'
    if (error.status === 429) return 'The metadata source is limiting requests. Wait a moment and try again.'
    return fallback
  }

  async function call(suffix, options, pending) {
    controller?.abort()
    const request = controller = new AbortController()
    busy = true
    say(pending)
    sync()
    try {
      const data = await apiJson(path() + suffix, { ...options, signal: request.signal })
      return request.signal.aborted ? {} : { data }
    } catch (error) {
      return request.signal.aborted ? {} : { error }
    } finally {
      if (!request.signal.aborted) {
        busy = false
        sync()
      }
    }
  }

  function sync() {
    for (const control of body.querySelectorAll('button, input, select, textarea')) {
      control.disabled = busy || control.dataset.locked === 'true'
    }
    closeButton.disabled = applying
    body.setAttribute('aria-busy', String(busy))
    footer.classList.toggle('is-plain', step !== 'review')
    actions.hidden = step !== 'review'
    applyButton.hidden = stale
    rereviewButton.hidden = !stale
    for (const control of actions.children) control.disabled = busy
    if (step === 'review') refresh()
  }

  function setStep(next) {
    releaseThumbnails()
    step = next
    const index = next === 'review' ? 1 : 0
    steps.children[1 - index].removeAttribute('aria-current')
    steps.children[index].setAttribute('aria-current', 'step')
    body.replaceChildren(...(next === 'search' ? [form, results] : next === 'review' ? [renderReview()] : []))
    actions.replaceChildren(...(next === 'review' ? [backButton, againButton, applyButton, rereviewButton] : []))
    dialog.scrollTop = 0
    sync()
  }

  function applyProvider() {
    const kinds = idKinds(provider.value)
    modes.replaceChildren(legend, ...kinds.map((kind) => el('label', {},
      el('input', { type: 'radio', name: 'bm-mode', value: kind }), el('span', { textContent: ID_RULES[kind].label }))), titleMode)
    mode = kinds.find((kind) => validId(kind, memory[kind])) ?? 'title'
    renderMode()
  }

  function renderMode() {
    const kinds = idKinds(provider.value)
    const rule = ID_RULES[mode]
    const source = sourceLabel()
    for (const input of modes.querySelectorAll('input')) input.checked = input.value === mode
    if (rule) {
      identifier.value = memory[mode]
      identifier.placeholder = rule.placeholder
      identifier.pattern = rule.pattern
      identifier.title = rule.title
      idName.textContent = rule.noun
    }
    idField.hidden = !rule
    identifier.required = Boolean(rule)
    identifier.dataset.locked = String(!rule)
    identifier.disabled = !rule
    title.parentElement.hidden = author.parentElement.hidden = Boolean(rule)
    title.required = !rule
    hint.textContent = rule ? `Looks up this ${rule.noun} on ${source}. Switch to title and author to find other editions.`
      : `Searches ${source} by title and author. Choose ${kinds.map((kind) => ID_RULES[kind].label).join(' or ')} to look up one exact edition.`
  }

  function details(item) {
    const listen = item.minutes && !info.audio ? `Audiobook · ${duration(item.minutes)}` : null
    const series = item.seriesName && (item.seriesNumber != null ? `${item.seriesName} #${item.seriesNumber}` : item.seriesName)
    const facts = [series, item.publisher, item.publishedDate, item.language,
      item.pageCount && `${item.pageCount} pages`, listen, item.hasCover && step === 'review' && 'Cover available'].filter(Boolean)
    const ids = [item.isbn13 && `ISBN ${item.isbn13}`, item.audibleId && `ASIN ${item.audibleId}`,
      item.applebooksId && `Apple ${item.applebooksId}`, item.googleId && `Google ${item.googleId}`].filter(Boolean)
    return [
      item.subtitle && el('p', { className: 'bm-result-subtitle', textContent: item.subtitle }),
      item.authors?.length && el('p', { className: 'bm-by', textContent: 'by ' + item.authors.join(', ') }),
      item.narrator?.length && el('p', { className: 'bm-by', textContent: 'Narrated by ' + item.narrator.join(', ') }),
      facts.length && el('p', { className: 'bm-facts', textContent: facts.join(' · ') }),
      ...ratingLines(item).map(textContent => el('p', { className: 'bm-facts', textContent })),
      info.audio && runtime(info.durationMs, item.minutes, found.label),
      ids.length && el('p', { className: 'bm-ids', textContent: ids.join(' · ') }),
    ]
  }

  function notes(item) {
    return item.warnings.filter(text => !item.minutes || !/^\d+ min (longer|shorter)$/.test(text))
  }

  function card(item) {
    const timed = info.durationMs && item.minutes
    const scoreLabel = timed || item.evidence.some(label => /ISBN|ASIN| ID$/.test(label)) ? 'match' : 'text match'
    const chips = [
      el('li', { className: 'bm-chip' + (item.confidence >= 0.95 && !item.warnings.length ? ' is-good' : ''),
        textContent: Math.round(item.confidence * 100) + '% ' + scoreLabel }),
      chosen?.index === item.index && el('li', { className: 'bm-chip', textContent: 'Last reviewed' }),
      ...item.evidence.map((text) => el('li', { className: 'bm-chip is-good', textContent: text })),
      ...notes(item).map((text) => el('li', { className: 'bm-chip is-warn', textContent: text })),
    ].filter(Boolean)
    const choose = button('Review', () => startReview(item), 'primary btn-small bm-choose')
    choose.setAttribute('aria-label', `Review fields from ${item.title}`)
    const node = el('li', { className: 'bm-result' + (item.warnings.length ? ' has-warning' : '') },
      el('div', { className: 'bm-result-main' },
        el('h4', { className: 'bm-result-title', textContent: item.title }),
        ...details(item),
        chips.length && el('ul', { className: 'bm-chips' }, ...chips)),
      choose)
    if (item.hasCover) {
      const image = el('img', { className: 'bm-thumbnail', alt: '', decoding: 'async' })
      image.dataset.src = base + path() + '/thumbnail/' + found.search + '/' + item.index
      image.onerror = () => image.remove()
      node.prepend(image)
      thumbnails.observe(image)
    }
    node.dataset.index = String(item.index)
    return node
  }

  function releaseThumbnails() {
    thumbnails.disconnect()
    for (const image of results.querySelectorAll('img[src]')) {
      image.onerror = null
      image.removeAttribute('src')
    }
  }

  function renderResults() {
    releaseThumbnails()
    if (!found) return results.replaceChildren()
    const { items, fallback, label } = found
    results.replaceChildren(...[
      el('h3', { className: 'bm-results-head', textContent: items.length ? `${plural(items.length, 'edition')} from ${label}` : `No editions from ${label}` }),
      fallback && el('p', { className: 'bm-note is-warn', textContent: `No results for the original search. Showing a broader title search.` }),
      !items.length && el('p', { className: 'bm-empty', textContent: 'Try a shorter title without the subtitle, remove the author, or search another source.' }),
      items.length && el('ol', { className: 'bm-result-list' }, ...items.map(card)),
    ].filter(Boolean))
  }

  function editor(kind, key, value) {
    const id = 'bm-field-' + key
    if (kind === 'list') {
      const area = el('textarea', { id, rows: Math.min(Math.max(value?.length ?? 0, 2), 6), value: text(kind, value) })
      area.setAttribute('aria-describedby', 'bm-list-hint')
      return area
    }
    if (kind === 'number') {
      return el('input', { id, type: 'number', min: '0', step: key === 'seriesNumber' ? 'any' : '1', inputMode: 'decimal', value: value ?? '' })
    }
    if (kind === 'long') return el('textarea', { id, rows: 6, value: value ?? '' })
    return el('input', { id, type: 'text', value: value ?? '', spellcheck: !CODE_KEYS.has(key), className: CODE_KEYS.has(key) ? 'bm-code' : '' })
  }

  function read(kind, control) {
    if (kind === 'list') return control.value.split('\n').map((line) => line.trim()).filter(Boolean)
    if (kind === 'number') return control.valueAsNumber
    return control.value.trim()
  }

  function figure(src, caption, onFail) {
    const image = el('img', { src, alt: caption, loading: 'lazy', decoding: 'async' })
    const node = el('figure', {}, image, el('figcaption', { textContent: caption }))
    image.addEventListener('error', () => {
      image.replaceWith(el('span', { className: 'bm-cover-missing', textContent: 'Preview unavailable' }))
      onFail?.()
    }, { once: true })
    return node
  }

  function coverValues(entry, current) {
    const lock = () => {
      entry.locked = true
      entry.box.checked = false
      entry.box.dataset.locked = 'true'
      entry.box.disabled = true
      refresh()
    }
    const figures = el('div', { className: 'bm-covers' + (entry.key === 'audiobookCover' ? ' is-square' : '') },
      current != null && figure(`${base}/books/${encodeURIComponent(book.id)}/cover`, `Now · ${current}`),
      figure(`${base}${path()}/cover/${encodeURIComponent(review.review)}`, 'New cover', lock))
    return figures
  }

  function fieldRow(field) {
    const { key, current, value } = field
    const kind = kindOf(key, value)
    const name = FIELD_LABELS[key] ?? key
    const initial = field.selected && !saved.unchecked.includes(key)
    const box = el('input', { type: 'checkbox', checked: initial, value: key })
    const badge = empty(current) ? 'New' : kind === 'cover' ? 'Replace'
      : JSON.stringify(current) === JSON.stringify(value) ? 'Same' : 'Changed'
    const entry = { key, kind, box, current, initial, locked: false, touched: false }
    box.addEventListener('change', () => { entry.touched = true })
    const head = el('label', { className: 'bm-field-name' }, box, el('span', { textContent: name }),
      el('span', { className: `bm-badge is-${badge.toLowerCase()}`, textContent: badge }))
    entries.push(entry)
    if (kind === 'cover') {
      entry.read = () => true
      return el('li', { className: 'bm-field' }, head, coverValues(entry, current))
    }
    if (Object.hasOwn(ratingFields, key)) {
      entry.read = () => value
      return el('li', { className: 'bm-field' }, head,
        el('dl', { className: 'bm-values' },
          el('div', { className: 'bm-current' }, el('dt', { textContent: 'Now' }),
            el('dd', { textContent: ratingText(key, current) || 'Not set' })),
          el('div', { className: 'bm-proposed' }, el('dt', { textContent: 'New' }),
            el('dd', { textContent: ratingText(key, value) }))))
    }
    const control = editor(kind, key, value)
    const proposed = control.value
    control.setAttribute('aria-label', 'New ' + name)
    entry.control = control
    entry.read = () => read(kind, control)
    const restore = button('Use match', () => {
      control.value = proposed
      box.checked = entry.initial
      settle(`${name} restored to the match.`)
    }, 'ghost btn-small bm-restore')
    restore.hidden = true
    restore.setAttribute('aria-label', `Use match for ${name}`)
    const settle = (message) => {
      restore.hidden = control.value === proposed
      refresh()
      control.focus()
      say(message)
    }
    control.addEventListener('input', () => {
      box.checked = true
      restore.hidden = control.value === proposed
      refresh()
    })
    let now = show(current)
    if (!empty(current)) {
      now = el('button', { type: 'button', className: 'bm-use-current', onclick() {
        control.value = text(kind, current)
        box.checked = false
        entry.touched = true
        settle(`${name} set to the current value and unchecked.`)
      } }, now, el('span', { className: 'bm-use-hint', textContent: 'Use current' }))
      now.setAttribute('aria-label', kind === 'long' ? `Use current ${name}`
        : `Use current ${name}: ${text(kind, current).replaceAll('\n', ', ')}`)
    }
    return el('li', { className: 'bm-field' }, head,
      el('dl', { className: 'bm-values' },
        el('div', { className: 'bm-current' }, el('dt', { textContent: 'Now' }),
          el('dd', { className: kind === 'long' ? 'bm-long' : '' }, now)),
        el('div', { className: 'bm-proposed' }, el('dt', {}, el('label', { htmlFor: control.id, textContent: 'New' }), restore),
          el('dd', {}, control))))
  }

  function pick(test) {
    for (const entry of entries) {
      if (entry.locked) continue
      entry.box.checked = test(entry)
      entry.touched = true
    }
    refresh()
  }

  function refresh() {
    const count = selected().length
    for (const entry of entries) if (entry.control) entry.control.required = entry.box.checked
    countText.textContent = `${count} of ${plural(entries.length, 'field')} selected`
    applyButton.textContent = count ? `Apply ${plural(count, 'field')}` : 'Apply'
    applyButton.disabled = busy || !count
  }

  function renderReview() {
    entries = []
    const rows = review.fields.map(fieldRow)
    const warnings = notes(chosen)
    if (review.warnings.length) warnings.push('Check the edition before selecting fields.')
    const list = el('ul', { className: 'bm-fields' }, ...rows)
    list.addEventListener('change', refresh)
    return el('div', { className: 'bm-review' },
      el('div', { className: 'bm-chosen' },
        el('p', { className: 'bm-chosen-label', textContent: `Chosen edition · ${found.label}` }),
        el('h3', { className: 'bm-result-title', textContent: chosen.title }),
        ...details(chosen)),
      review.coverUnavailable && el('p', { className: 'bm-note is-warn', textContent: 'The new cover could not be loaded. You can still review the text.' }),
      warnings.length && el('ul', { className: 'bm-note is-warn bm-warnings' },
        ...warnings.map((text) => el('li', { textContent: text }))),
      rows.length ? el('div', { className: 'bm-toolbar' }, countText,
        el('div', { className: 'bm-toolbar-buttons' },
          button('Select all', () => pick(() => true), 'ghost btn-small'),
          button('Select none', () => pick(() => false), 'ghost btn-small'),
          button('Fill missing', () => pick((entry) => empty(entry.current)), 'ghost btn-small')))
        : el('p', { className: 'bm-empty', textContent: 'This edition has nothing new for this book.' }),
      rows.length && el('p', { id: 'bm-list-hint', className: 'bm-hint', textContent: 'Lists take one entry per line. Edits tick the field automatically.' }),
      list)
  }

  async function load() {
    setStep('loading')
    const { data, error } = await call('', {}, 'Loading match options…')
    if (error) return say(explain(error, 'Could not load match options.'), true)
    if (!data) return
    info = data
    subject.textContent = [info.title, info.author].filter(Boolean).join(' · ')
    const account = getAccountId?.()
    scope = account != null && info.libraryId != null
      ? STORE + JSON.stringify([String(account), String(info.libraryId), info.audio ? 'audio' : 'ebook']) : ''
    saved = recall()
    if (!info.providers.length) {
      body.replaceChildren(el('p', { className: 'bm-note', textContent: 'No metadata sources are enabled. An administrator can turn on Audible, Google Books, Apple Books, Open Library or a metadata plugin in the metadata settings, then try again.' }))
      return say('')
    }
    provider.replaceChildren(...info.providers.map(({ id, label }) => el('option', { value: id, textContent: label })))
    const enabled = (id) => info.providers.some((source) => source.id === id)
    provider.value = enabled(saved.provider) ? saved.provider
      : info.audio && enabled('Audible') ? 'Audible' : info.providers[0].id
    memory.ISBN = info.isbn ?? ''
    memory.ASIN = info.asin ?? ''
    memory.AppleId = info.applebooksId ?? ''
    memory.GoogleId = info.googleId ?? ''
    title.value = info.title ?? ''
    author.value = info.author ?? ''
    applyProvider()
    setStep('search')
    say('')
    if (ready()) search()
  }

  async function search(event) {
    event?.preventDefault()
    if (busy) return
    const code = mode === 'title' ? '' : clean(mode, identifier.value)
    const label = sourceLabel()
    const query = {
      provider: provider.value,
      title: title.value.trim(),
      author: author.value.trim(),
      identifier: mode === 'GoogleId' ? '' : code,
      ...(mode === 'GoogleId' && { volumeId: code }),
    }
    if (found?.items.length && found.reuseUntil > Date.now() && found.query === JSON.stringify(query)) {
      results.querySelector('.bm-results-head').scrollIntoView({ block: 'nearest' })
      return
    }
    const { data, error } = await call('/search', { method: 'POST', ...jsonBody(query) }, `Searching ${label}…`)
    if (error) return say(explain(error, 'The search failed.'), true)
    if (!data) return
    remember({ provider: query.provider })
    found = { ...data, label, query: JSON.stringify(query), reuseUntil: Date.now() + 30000 }
    chosen = undefined
    renderResults()
    say(data.items.length ? `Found ${plural(data.items.length, 'edition')}.` : 'No editions found.')
  }

  async function startReview(item) {
    if (busy) return
    chosen = item
    stale = false
    const { data, error } = await call('/review', { method: 'POST', ...jsonBody({ search: found.search, index: item.index }) },
      `Loading fields from “${item.title}”…`)
    if (error) {
      if (error.status === 409 || error.status === 404) {
        found = undefined
        if (step !== 'search') setStep('search')
        renderResults()
        return say('These results expired. Search again to compare fresh editions.', true)
      }
      return say(explain(error, 'Could not load this edition.'), true)
    }
    if (!data) return
    review = data
    setStep('review')
    say(review.fields.length ? `Review ${plural(review.fields.length, 'field')} from ${found.label}.` : '')
  }

  async function apply() {
    if (busy) return
    const picked = selected()
    if (!picked.length) return
    const invalid = picked.find((entry) => entry.control && !entry.control.checkValidity())
    if (invalid) return invalid.control.reportValidity()
    const target = book
    const fields = Object.fromEntries(picked.map((entry) => [entry.key, entry.read()]))
    applying = true
    const { data, error } = await call('/apply', { method: 'POST', ...jsonBody({ review: review.review, fields }) },
      `Applying ${plural(picked.length, 'field')}…`)
    applying = false
    if (error) {
      stale = error.status === 409
      sync()
      return say(stale ? 'This book changed after the review opened. Review the edition again to compare against the latest values.'
        : explain(error, 'Could not apply these fields.'), true)
    }
    if (!data) return
    const unchecked = new Set(recall().unchecked)
    for (const entry of entries) if (entry.touched && !entry.locked) unchecked[entry.box.checked ? 'delete' : 'add'](entry.key)
    remember({ unchecked: [...unchecked] })
    const count = data.updated.length
    toast(count ? `Updated ${plural(count, 'field')} from ${found.label}.` : 'Nothing needed updating.')
    onSaved(target.id)
    dialog.close()
  }

  function backToResults() {
    setStep('search')
    renderResults()
    say('')
    const target = results.querySelector(`[data-index="${chosen.index}"] .bm-choose`)
    target?.scrollIntoView({ block: 'center' })
    target?.focus({ preventScroll: true })
  }

  function searchAgain() {
    setStep('search')
    renderResults()
    say('')
    const field = mode === 'title' ? title : identifier
    field.focus()
    field.select()
  }

  function reset() {
    releaseThumbnails()
    controller?.abort()
    controller = undefined
    busy = applying = stale = false
    book = info = found = chosen = review = undefined
    scope = ''
    saved = { provider: '', unchecked: [] }
    entries = []
    results.replaceChildren()
    body.replaceChildren()
    actions.replaceChildren()
    status.textContent = ''
  }

  form.addEventListener('submit', search)
  form.addEventListener('input', () => {
    if (!found) return
    found = chosen = undefined
    renderResults()
    say('')
  })
  provider.addEventListener('change', applyProvider)
  identifier.addEventListener('input', () => {
    memory[mode] = identifier.value
  })
  modes.addEventListener('change', () => {
    mode = modes.querySelector('input:checked').value
    renderMode()
    if (mode !== 'title' && !identifier.value) identifier.focus()
  })
  closeButton.onclick = () => dialog.close()
  dialog.addEventListener('cancel', (event) => {
    if (applying) event.preventDefault()
  })
  dialog.addEventListener('close', () => { if (!dialog.open) reset() })

  return {
    open(target) {
      reset()
      book = target
      subject.textContent = target.title ?? ''
      if (!dialog.open) dialog.showModal()
      load()
    },
    close() {
      if (dialog.open) dialog.close()
      else reset()
    },
  }
}
