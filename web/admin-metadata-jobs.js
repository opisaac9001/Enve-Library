import { ratingFields, ratingText } from './provider-ratings.js'
const base = '/enve/admin/metadata/jobs'
const active = new Set(['queued', 'running', 'cancelling'])
const retryable = new Set(['failed', 'completed', 'cancelled'])
const labels = { ...ratingFields, categories: 'Genres', isbn13: 'ISBN-13', isbn10: 'ISBN-10', openlibraryId: 'Open Library ID', applebooksId: 'Apple Books ID',
  googleId: 'Google Books ID', audibleId: 'Audible ASIN', narrator: 'Narrators',
  seriesName: 'Series', seriesNumber: 'Volume number', seriesTotal: 'Books in series', publisher: 'Publisher', authors: 'Authors', genres: 'Genres', tags: 'Tags',
  title: 'Title', subtitle: 'Subtitle', description: 'Description', cover: 'Cover', audiobookCover: 'Audiobook cover' }
const artwork = new Set(['cover', 'audiobookCover'])

const reviewReasons = {
  uncertain: 'Confirm the edition before applying changes.',
  credits: 'The title or author differs from the catalog.',
  narrator: 'The narrator credits differ.',
  duration: 'The recording lengths differ.',
  recording: 'The performance could not be confirmed.',
  titleOnly: 'Only the title matched.',
  isbn: 'The provider did not confirm the ISBN.',
  tie: 'Several editions matched equally well.',
  unavailable: 'A provider did not respond successfully.',
  authors: 'The providers disagree on the first author.',
  customCover: 'The new artwork would replace a custom cover.',
}

export const providerLabels = { OpenLibrary: 'Open Library', GoodReads: 'Goodreads', AppleBooks: 'Apple Books', Audible: 'Audible',
  GoogleBooks: 'Google Books', Comicvine: 'Comic Vine', Ranobedb: 'RanobeDB' }

export const providerFit = {
  OpenLibrary: { single: true, tag: 'single books only',
    summary: 'Individual book lookups only. Library refreshes and automatic matching skip it.' },
  AppleBooks: { summary: 'Works with individual books, library refreshes and automatic matching.' },
  Audible: { kinds: ['AUDIOBOOK'], books: 'audiobooks', tag: 'audiobooks only',
    summary: 'Matches audiobooks by ASIN or by title and author. Can add narrators, series and publisher during manual and automatic refreshes.' },
  GoogleBooks: { kinds: ['EPUB', 'PDF'], books: 'EPUB and PDF books', tag: 'EPUB and PDF only',
    summary: 'Matches EPUBs and PDFs by Google Books ID, ISBN or title and author during manual and automatic refreshes.' },
}

export function fieldName(key) {
  return labels[key] ?? key.replace(/^[a-z]/, (letter) => letter.toUpperCase()).replace(/([a-z])([A-Z])/g, '$1 $2')
}

function usable(row) {
  return Boolean(row?.active) && row.configured !== false
}

function sourceLabel(id, providers) {
  return providers?.find((row) => row.id === id)?.label ?? providerLabels[id] ?? id
}

function coverSources(saved) {
  const { coverMode, coverOrder, allowCoverSearch } = saved.settings
  return coverMode === 'off' ? []
    : coverOrder.filter((id) => saved.choices.coverProviders.includes(id) && (id !== 'OpenLibrary' || allowCoverSearch))
}

export function eligibleSources(saved, single) {
  const ids = new Set([...Object.entries(saved.settings.fieldOrder)
    .flatMap(([field, order]) => saved.settings.enabledFields[field] ? order : []), ...coverSources(saved)])
  return saved.providers.filter((row) => usable(row) && ids.has(row.id) && (single || !providerFit[row.id]?.single))
}

function display(value, key) {
  if (Object.hasOwn(ratingFields, key)) return ratingText(key, value) || 'Empty'
  const text = Array.isArray(value) ? value.join(', ') : String(value ?? '')
  if (!text) return 'Empty'
  return text.length > 240 ? text.slice(0, 240) + '…' : text
}

export function adminMetadataJobs({ $, call, policy, unsaved }) {
  const section = $('#admin-metadata-jobs')
  const start = $('#admin-metadata-start')
  const reload = $('#admin-metadata-jobs-reload')
  const status = $('#admin-metadata-jobs-status')
  const list = $('#admin-metadata-job-list')
  const details = $('#admin-metadata-job-detail')
  const unchecked = new Map()
  const cooldowns = new Set()
  let signal, names, selected, busy, available, book, timer, shown, snapshot, standalone
  let page = 0
  let renders = 0

  function button(label, action, style = 'ghost', key) {
    const element = document.createElement('button')
    element.className = 'btn btn-' + style
    element.type = 'button'
    element.textContent = label
    element.onclick = action
    if (key) element.dataset.focus = key
    return element
  }

  async function conflict(job, current, error) {
    if (error.status !== 409) throw error
    const next = await call(base + '/' + job.id)
    if (current.aborted) return
    renderDetail(next)
    status.textContent = error.message
  }

  function target(job) {
    if (job.target.bookId) return job.target.bookId === book?.id && book.title ? book.title : 'Book ' + job.target.bookId
    const library = names.get(job.target.libraryId) ?? 'Library ' + job.target.libraryId
    return job.quick ? 'Quick Match · ' + sourceLabel(job.quick.provider, policy()?.providers) + ' · ' + library : library
  }

  function progress(job) {
    const { total, completed, applied, failed, unmatched } = job.progress
    const counts = Object.entries({ applied, failed, unmatched }).filter(([, count]) => count).map(([name, count]) => `${count} ${name}`)
    return [...(job.scheduled ? ['Scheduled'] : []), job.status.charAt(0).toUpperCase() + job.status.slice(1), ...(total ? [`${completed} of ${total}`] : []), ...counts].join(' · ')
  }

  function jobLabel(job) {
    const waiting = job.waiting ?? job.proposals?.remaining
    const review = waiting ? ` · ${waiting} awaiting review` : ''
    return `${target(job)} · ${progress(job)}${review} · ${new Date(job.createdAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}`
  }

  function renderProgress() {
    start.disabled = busy || !available
    reload.disabled = busy
  }

  function coverPreview(job, proposal, field, providers, input) {
    const id = encodeURIComponent(proposal.bookId)
    const current = proposal.current?.[field]
    const source = proposal.sources?.[field]
    const pair = document.createElement('div')
    pair.className = 'metadata-cover-compare'
    pair.classList.toggle('is-square', field === 'audiobookCover')
    const frames = [
      ...(current ? [['Current cover', 'Now · ' + current, `/api/v1/books/${id}/cover${field === 'audiobookCover' ? '?kind=audio' : ''}`]] : []),
      ['Proposed cover', source ? 'New · ' + sourceLabel(source, providers) : 'New artwork',
        `/api/v1/enve/admin/metadata/jobs/${encodeURIComponent(job.id)}/covers/${id}`],
    ]
    pair.append(...frames.map(([alt, caption, src]) => {
      const figure = document.createElement('figure')
      const image = document.createElement('img')
      const text = document.createElement('figcaption')
      image.loading = 'lazy'
      image.decoding = 'async'
      image.alt = alt
      image.onerror = () => {
        const missing = document.createElement('span')
        missing.className = 'metadata-cover-missing'
        missing.textContent = 'Preview unavailable'
        image.replaceWith(missing)
        if (alt === 'Proposed cover' && input.isConnected) {
          input.checked = false
          input.disabled = true
          input.dispatchEvent(new Event('change', { bubbles: true }))
        }
      }
      image.src = src
      text.textContent = caption
      figure.append(image, text)
      return figure
    }))
    return pair
  }

  function renderProposal(job, proposal) {
    const item = document.createElement('fieldset')
    const title = document.createElement('legend')
    title.textContent = proposal.candidate.title || proposal.current?.title || 'Book ' + proposal.bookId
    const link = document.createElement('a')
    link.href = '/#/book/' + proposal.bookId
    link.target = '_blank'
    link.rel = 'noopener'
    link.textContent = 'Open current book'
    link.dataset.focus = proposal.proposalId + ':open'
    item.append(title, link)
    const providers = policy()?.providers
    const sources = [...new Set(Object.values(proposal.sources ?? {}))].map((id) => sourceLabel(id, providers))
    if (sources.length) {
      const origin = document.createElement('p')
      origin.textContent = (proposal.uncertain ? 'Check this match · ' : 'Found by ') + sources.join(', ')
      const reasons = (proposal.reasons ?? []).map(key => reviewReasons[key]).filter(Boolean)
      if (reasons.length) {
        const note = document.createElement('small')
        note.textContent = reasons.join(' ')
        origin.append(note)
      }
      for (const edition of proposal.editions ?? []) {
        const facts = document.createElement('small')
        const lengths = edition.minutes && edition.durationMs
          ? (edition.durationMs < 60000 ? 'Under 1 min' : Math.round(edition.durationMs / 60000) + ' min') + ' locally, ' + edition.minutes + ' min on Audible' : ''
        facts.textContent = [edition.title, edition.authors?.join(', '), edition.id, lengths,
          edition.narrator?.length && 'Read by ' + edition.narrator.join(', ')].filter(Boolean).join(' · ')
        origin.append(facts)
      }
      item.append(origin)
    }
    const skipped = unchecked.get(proposal.proposalId) ?? new Set()
    for (const [field, value] of Object.entries(proposal.candidate)) {
      const label = document.createElement('label')
      const input = document.createElement('input')
      const name = document.createElement('strong')
      const detail = document.createElement('small')
      input.type = 'checkbox'
      input.checked = !skipped.has(field) && (unchecked.has(proposal.proposalId) ||
        !artwork.has(field) || !proposal.reasons?.includes('customCover'))
      input.value = field
      input.dataset.focus = proposal.proposalId + ':' + field
      name.textContent = fieldName(field)
      const source = proposal.sources?.[field]
      detail.textContent = `Current value · ${display(proposal.current?.[field] ?? (artwork.has(field) ? 'No cover' : ''), field)}` +
        (source && sources.length > 1 ? ` · From ${sourceLabel(source, providers)}` : '')
      detail.hidden = !proposal.current
      const content = document.createElement('span')
      content.append(name, ' · ' + display(value, field), detail)
      label.append(input, content)
      item.append(label)
      if (standalone && artwork.has(field)) item.append(coverPreview(job, proposal, field, providers, input))
      const full = document.createElement('details')
      full.dataset.focus = proposal.proposalId + ':full:' + field
      for (const [prefix, raw] of Object.hasOwn(ratingFields, field) ? [] : [['Proposed', value], ['Current', proposal.current?.[field]]]) {
        const text = Array.isArray(raw) ? raw.join(', ') : String(raw ?? '')
        if (text.length <= 240) continue
        const line = document.createElement('p')
        line.textContent = prefix + ' · ' + text
        full.append(line)
      }
      if (full.childElementCount) {
        const summary = document.createElement('summary')
        summary.textContent = 'Read full ' + fieldName(field).toLowerCase()
        summary.dataset.focus = full.dataset.focus + ':summary'
        full.prepend(summary)
        item.append(full)
      }
    }
    const review = (decision, fields) => run(async (current) => {
      const body = { proposalId: proposal.proposalId, decision, ...(fields && { fields }) }
      let next
      try {
        next = await call(base + '/' + job.id + '/review', 'POST', body)
      } catch (error) {
        return conflict(job, current, error)
      }
      if (current.aborted) return
      unchecked.delete(proposal.proposalId)
      renderDetail(next)
      await refresh()
    })
    const reject = button('Dismiss match', () => review('reject'), 'ghost', proposal.proposalId + ':reject')
    if (Object.keys(proposal.candidate).length) {
      const accept = button('Apply selected fields', () =>
        review('accept', [...item.querySelectorAll('input:checked')].map(({ value }) => value)), 'primary', proposal.proposalId + ':accept')
      item.onchange = () => {
        unchecked.set(proposal.proposalId, new Set([...item.querySelectorAll('input:not(:checked)')].map(({ value }) => value)))
        accept.disabled = !item.querySelector('input:checked')
      }
      accept.disabled = !item.querySelector('input:checked')
      item.append(accept, reject)
    } else item.append(reject)
    return item
  }

  function titles(count) {
    return count === 1 ? '1 title' : count + ' titles'
  }

  function retryLookups(job, entry) {
    if (unsaved()) {
      status.textContent = 'Save or discard the library setting changes before retrying.'
      return
    }
    const { remaining, items } = job.recovery
    const more = entry ? 0 : remaining - items.length
    const partial = entry ? entry.partial : job.recovery.partial
    const message = [entry ? 'Retry the metadata lookup for this title?' : `Retry metadata lookups for ${titles(remaining)}?`, '',
      ...(entry ? [entry] : items).map((row) => '• ' + (row.title || 'Book ' + row.bookId)), ...(more ? [`and ${more} more`] : []), '',
      'Only the sources that failed will be contacted. New matches will wait for your review.',
      ...(partial ? ['Partial matches still awaiting review for these titles will be replaced.'] : []),
      'Books changed since this refresh will be skipped.'].join('\n')
    if (!window.confirm(message)) return
    run(async (current) => {
      let next
      try {
        next = await call(base + '/' + job.id + '/retry', 'POST', entry ? { bookId: entry.bookId } : {})
      } catch (error) {
        return conflict(job, current, error)
      }
      if (current.aborted) return
      await openJob(next)
    })
  }

  function clearCooldowns() {
    for (const timeout of cooldowns) clearTimeout(timeout)
    cooldowns.clear()
  }

  function retryDelay(button, container, retryAt) {
    const wait = Date.parse(retryAt) - Date.now()
    if (!(wait > 0)) return
    const note = document.createElement('small')
    note.id = 'admin-metadata-wait-' + button.dataset.focus
    note.textContent = 'Available after ' + new Date(retryAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })
    button.disabled = true
    button.setAttribute('aria-describedby', note.id)
    container.append(note)
    const timeout = setTimeout(() => {
      button.disabled = false
      button.removeAttribute('aria-describedby')
      note.remove()
      cooldowns.delete(timeout)
    }, wait)
    cooldowns.add(timeout)
  }

  function renderRecovery(job) {
    const { remaining, items, partial, retryAt } = job.recovery
    const allowed = retryable.has(job.status)
    const box = document.createElement('section')
    const heading = document.createElement('h5')
    box.className = 'metadata-recovery'
    heading.id = 'admin-metadata-recovery-title'
    heading.textContent = 'Unfinished lookups'
    box.setAttribute('aria-labelledby', heading.id)
    const summary = document.createElement('p')
    summary.textContent = titles(remaining) + (remaining === 1 ? ' needs' : ' need') + ' another lookup.'
    if (partial) summary.textContent += ' Applying or dismissing a partial match removes that title from this list.'
    const rows = document.createElement('ul')
    rows.append(...items.map((entry) => {
      const row = document.createElement('li')
      const text = document.createElement('span')
      const name = document.createElement('strong')
      const note = document.createElement('small')
      name.textContent = entry.title || 'Book ' + entry.bookId
      note.textContent = [entry.providers.join(', '), ...(entry.partial ? ['Partial match awaiting review'] : [])].filter(Boolean).join(' · ')
      text.append(name, note)
      row.append(text)
      if (allowed && remaining > 1) {
        const single = button('Retry', () => retryLookups(job, entry), 'ghost', 'retry:' + entry.bookId)
        single.setAttribute('aria-label', 'Retry ' + name.textContent)
        row.append(single)
        retryDelay(single, text, entry.retryAt)
      }
      return row
    }))
    box.append(heading, summary, rows)
    if (remaining > items.length) {
      const more = document.createElement('p')
      more.textContent = `And ${remaining - items.length} more`
      box.append(more)
    }
    if (!allowed) return box
    const all = button(remaining > 1 ? `Retry all ${remaining}` : 'Retry lookup', () => retryLookups(job), 'primary', 'retry:all')
    box.append(all)
    retryDelay(all, box, retryAt)
    return box
  }

  function poll(job) {
    timer = setTimeout(async () => {
      if (signal.aborted || selected !== job.id) return
      if (busy) return poll(job)
      const current = signal
      const seen = renders
      let next
      try {
        next = await call(base + '/' + job.id)
      } catch (error) {
        if (!current.aborted && seen === renders) status.textContent = error.message
        return
      }
      if (current.aborted || selected !== job.id || seen !== renders) return
      if (busy || JSON.stringify(next) === snapshot) return poll(job)
      renderDetail(next)
    }, 1800)
  }

  function renderDetail(job) {
    clearTimeout(timer)
    clearCooldowns()
    const same = !details.hidden && shown === job.id
    const focused = same && details.contains(document.activeElement) ? document.activeElement.dataset.focus ?? '' : undefined
    const open = new Set(same ? [...details.querySelectorAll('details[open]')].map((element) => element.dataset.focus) : [])
    renders++
    shown = job.id
    snapshot = JSON.stringify(job)
    const selectedButton = list.querySelector('[aria-current="true"]')
    if (selectedButton && selected === job.id) selectedButton.textContent = jobLabel(job)
    details.replaceChildren()
    details.hidden = false
    const heading = document.createElement('h4')
    heading.tabIndex = -1
    heading.textContent = `${target(job)} · ${progress(job)}`
    details.append(heading)
    if (job.message) {
      const message = document.createElement('p')
      message.textContent = job.message
      details.append(message)
    }
    if (active.has(job.status) && job.status !== 'cancelling') details.append(button('Cancel refresh', () =>
      run(async (current) => {
        const next = await call(base + '/' + job.id + '/cancel', 'POST', {})
        if (current.aborted) return
        renderDetail(next)
        await refresh()
      }), 'ghost', 'cancel'))
    if (job.recovery?.remaining) details.append(renderRecovery(job))
    const count = document.createElement('p')
    count.textContent = job.proposals.remaining ? `${job.proposals.remaining} awaiting review` : 'No matches awaiting review.'
    details.append(count, ...job.proposals.items.map((proposal) => renderProposal(job, proposal)))
    for (const element of details.querySelectorAll('details')) element.open = open.has(element.dataset.focus)
    if (focused !== undefined) {
      const restore = focused && details.querySelector(`[data-focus="${CSS.escape(focused)}"]`)
      if (restore && !restore.disabled) restore.focus({ preventScroll: true })
      else heading.focus()
    }
    if (active.has(job.status) && standalone) poll(job)
  }

  async function refresh() {
    const current = signal
    const result = await call(page ? base + '?page=' + page : base)
    if (current.aborted) return
    list.replaceChildren(...result.items.map((job) => {
      const item = document.createElement('li')
      const label = jobLabel(job)
      const open = button(label, () => run(async () => {
        const detail = await call(base + '/' + job.id)
        if (current.aborted) return
        if (selected !== job.id) unchecked.clear()
        selected = job.id
        for (const entry of list.querySelectorAll('button')) entry.removeAttribute('aria-current')
        open.setAttribute('aria-current', 'true')
        renderDetail(detail)
        details.querySelector('h4').focus()
      }))
      if (job.id === selected) open.setAttribute('aria-current', 'true')
      item.append(open)
      return item
    }))
    if (result.more || page) {
      const pager = document.createElement('li')
      const move = delta => run(async () => {
        page += delta
        selected = undefined
        clearTimeout(timer)
        clearCooldowns()
        details.hidden = true
        unchecked.clear()
        await refresh()
      })
      if (page) pager.append(button('Newer jobs', () => move(-1)))
      if (result.more) pager.append(button('Older jobs', () => move(1)))
      list.append(pager)
    }
    if (!result.items.length) status.textContent = 'No metadata refresh jobs yet.'
  }

  async function run(action) {
    if (busy) return
    const current = signal
    busy = true
    renderProgress()
    status.textContent = ''
    try {
      await action(current)
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    } finally {
      if (!current.aborted) {
        busy = false
        renderProgress()
      }
    }
  }

  async function openJob(job) {
    const current = signal
    selected = job.id
    page = 0
    unchecked.clear()
    status.textContent = 'Metadata refresh queued.'
    await refresh()
    if (current.aborted || !standalone || selected !== job.id) return
    const detail = await call(base + '/' + job.id)
    if (current.aborted || selected !== job.id) return
    status.textContent = ''
    renderDetail(detail)
    details.querySelector('h4').focus()
  }

  start.onclick = () => {
    const saved = policy()
    if (!saved) return
    if (unsaved()) {
      status.textContent = 'Save or discard the library setting changes before refreshing.'
      return
    }
    const label = book?.title ?? saved.library.name
    const subject = book ? { bookId: book.id } : { libraryId: saved.library.id }
    let plan = ''
    if (saved.standalone) {
      const sources = eligibleSources(saved, Boolean(book))
      const kinds = Array.isArray(book?.files) ? new Set(book.files.map(({ kind }) => kind)) : undefined
      const fitting = kinds ? sources.filter(({ id }) => providerFit[id]?.kinds?.some((kind) => kinds.has(kind)) ?? true) : sources
      if (!fitting.length) {
        status.textContent = !book
          ? 'A library refresh needs Apple Books, Audible, Google Books or a search plugin turned on and added to this library’s field priorities or cover sources. Open Library only looks up individual books.'
          : sources.length
            ? `None of this library’s providers can look up ${label}. Audible only looks up audiobooks and Google Books only EPUB and PDF books.`
            : 'Turn on a provider and add it to this library’s field priorities or cover sources.'
        return
      }
      const limits = book ? [] : fitting.filter(({ id }) => providerFit[id]?.books)
        .map(({ id }) => `${sourceLabel(id, saved.providers)} only looks up ${providerFit[id].books}.`)
      const existing = $('#admin-metadata-replace').selectedOptions[0]?.text
      const covers = coverSources(saved).filter((id) => fitting.some((row) => row.id === id))
        .map((id) => sourceLabel(id, saved.providers))
      plan = ['', 'Use ' + fitting.map(({ id }) => sourceLabel(id, saved.providers)).join(', ') + '.', ...limits,
        ...(existing ? [existing + '.'] : []),
        ...(covers.length ? [`${saved.settings.coverMode === 'replace' ? 'Add or replace' : 'Add missing'} covers from ${covers.join(', ')}.`] : [])].join('\n')
    }
    const message = saved.settings.reviewBeforeApply
      ? `Look up metadata for ${label} using the saved library settings? Matches will wait for your review.`
      : saved.standalone
        ? `Refresh ${book ? label : 'eligible books in ' + label}? Confident matches will be applied automatically without review. Uncertain matches will wait for review.`
        : `Refresh ${label}? Grimmory will apply changes automatically using the saved settings.`
    if (!window.confirm(message + plan)) return
    run(async (current) => {
      const job = await call(base, 'POST', { ...subject, revision: saved.revision })
      if (current.aborted) return
      await openJob(job)
    })
  }
  reload.onclick = () => run(async (current) => {
    await refresh()
    if (!current.aborted && selected) {
      const job = await call(base + '/' + selected)
      if (!current.aborted) renderDetail(job)
    }
  })

  return {
    openJob,
    show(current, libraries, targetBook, native, job) {
      standalone = native
      signal = current
      book = targetBook
      start.textContent = book ? 'Refresh this book' : 'Refresh selected library'
      names = new Map(libraries.map(({ id, name }) => [id, name]))
      selected = undefined
      page = 0
      busy = false
      unchecked.clear()
      section.hidden = false
      run(job ? () => openJob(job) : refresh)
    },
    clearBook() { book = undefined; start.textContent = 'Refresh selected library' },
    setStartAvailable(enabled) { available = enabled; renderProgress() },
    clear() { clearTimeout(timer); clearCooldowns(); section.hidden = details.hidden = true; unchecked.clear(); list.replaceChildren(); details.replaceChildren() },
  }
}
