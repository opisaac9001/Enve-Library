import { canPlace, passagePlacement, readerHref } from './highlight-placement.js'
import { canSync, highlightSync } from './highlight-sync.js'

const PAGE_SIZE = 20
const NOTE_LIMIT = 4000
const HEX = /^#[0-9a-f]{6}$/i
const ORIGINS = { web: 'Web reader', kobo: 'Kobo', koreader: 'KOReader', enve: 'Enve app', imported: 'Imported' }
const SORTS = {
  newest: ['createdAt', 'desc', 'Newest first'],
  oldest: ['createdAt', 'asc', 'Oldest first'],
  book: ['book', 'asc', 'By book'],
}
const HIGHLIGHTS = '#/notebook?section=highlights'

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's')

function shortDate(iso) {
  const date = new Date(iso)
  const options = { month: 'short', day: 'numeric' }
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric'
  return date.toLocaleDateString(undefined, options)
}

export function notebookRoute() {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '')
  if (params.get('section') !== 'highlights') return null
  return { trash: params.get('status') === 'trashed' }
}

export function notebookSwitch(highlightsActive) {
  const nav = el('nav', 'nb-switch')
  nav.setAttribute('aria-label', 'Notebook sections')
  for (const [label, href, active] of [
    ['Notes', '#/notebook', !highlightsActive],
    ['Highlights', HIGHLIGHTS, highlightsActive],
  ]) {
    const link = el('a', null, label)
    link.href = href
    if (active) link.setAttribute('aria-current', 'page')
    nav.append(link)
  }
  return nav
}

export function highlights({ api, apiJson, jsonBody, state, toast }) {
  let owner, filters
  const placement = passagePlacement({ apiJson, jsonBody })
  const sync = highlightSync({ apiJson, jsonBody, state })

  function current() {
    if (owner !== state.user) {
      owner = state.user
      filters = { search: '', hasNote: false, needsReview: false, origin: '', sort: 'newest', page: 1, trash: false }
    }
    return filters
  }

  function render(body, stale, trash) {
    const f = current()
    if (f.trash !== trash) {
      f.trash = trash
      f.page = 1
    }
    const selected = new Set()
    let seq = 0
    let items = []
    let total = 0
    let typing

    const query = (paged) => {
      const [sortBy, sortDir] = SORTS[f.sort]
      const params = new URLSearchParams({ status: f.trash ? 'trashed' : 'active', sortBy, sortDir })
      if (f.search) params.set('search', f.search)
      if (f.hasNote) params.set('hasNote', 'true')
      if (f.needsReview) params.set('needsReview', 'true')
      if (f.origin) params.set('origins', f.origin)
      if (paged) {
        params.set('page', f.page)
        params.set('pageSize', PAGE_SIZE)
      }
      return params
    }

    function control(label, run, className = 'hl-act') {
      const button = el('button', className, label)
      button.type = 'button'
      button.onclick = async () => {
        button.disabled = true
        try {
          await run()
        } catch {
          if (!stale()) toast('Could not complete the request. Try again.')
        } finally {
          button.disabled = false
        }
      }
      return button
    }

    const root = el('section', 'hl' + (f.trash ? ' is-trash' : ''))
    root.setAttribute('aria-label', f.trash ? 'Highlights trash' : 'Highlights')

    if (f.trash) {
      const head = el('div', 'hl-trash-head')
      const back = el('a', 'hl-act', '← Highlights')
      back.href = HIGHLIGHTS
      head.append(el('p', null, 'Trash · restore highlights or delete them forever.'), back)
      root.append(head)
    }

    const tools = el('div', 'hl-tools')
    tools.setAttribute('role', 'search')
    const search = el('input')
    search.type = 'search'
    search.maxLength = 200
    search.value = f.search
    search.placeholder = 'Search highlights, notes, titles, authors'
    search.setAttribute('aria-label', 'Search highlights')
    const refilter = () => {
      f.page = 1
      load()
    }
    const applySearch = () => {
      clearTimeout(typing)
      const value = search.value.trim()
      if (value === f.search || stale()) return
      f.search = value
      refilter()
    }
    search.oninput = () => {
      clearTimeout(typing)
      typing = setTimeout(applySearch, 300)
    }
    search.onkeydown = (event) => {
      if (event.key === 'Enter') applySearch()
    }

    const toggle = (label, key) => {
      const chip = el('button', 'hl-chip', label)
      chip.type = 'button'
      chip.setAttribute('aria-pressed', String(f[key]))
      chip.onclick = () => {
        f[key] = !f[key]
        chip.setAttribute('aria-pressed', String(f[key]))
        refilter()
      }
      return chip
    }
    const noted = toggle('With notes', 'hasNote')
    const review = toggle('Needs review', 'needsReview')

    const select = (label, options, value, apply) => {
      const field = el('select', 'hl-select')
      field.setAttribute('aria-label', label)
      for (const [key, text] of options) field.append(new Option(text, key, false, key === value))
      field.onchange = () => {
        apply(field.value)
        refilter()
      }
      return field
    }
    const origin = select('Source', [['', 'All sources'], ...Object.entries(ORIGINS)], f.origin, (v) => (f.origin = v))
    const sort = select(
      'Sort',
      Object.entries(SORTS).map(([key, [, , text]]) => [key, text]),
      f.sort,
      (v) => (f.sort = v),
    )

    const exporter = el('details', 'hl-export')
    const exportLabel = el('summary', 'hl-chip', 'Export')
    const menu = el('div', 'hl-menu')
    for (const [format, label] of [
      ['md', 'Markdown'],
      ['csv', 'CSV'],
      ['json', 'JSON'],
    ]) {
      menu.append(
        control(
          label,
          async () => {
            exporter.open = false
            const response = await api('/annotations/export?' + query(false) + '&format=' + format)
            if (!response.ok) throw new Error('export failed')
            const blob = await response.blob()
            if (stale()) return
            const url = URL.createObjectURL(blob)
            const link = el('a')
            link.href = url
            link.download = 'enve-highlights-' + new Date().toISOString().slice(0, 10) + '.' + format
            document.body.append(link)
            link.click()
            link.remove()
            setTimeout(() => URL.revokeObjectURL(url), 1000)
          },
          'hl-menu-item',
        ),
      )
    }
    exporter.append(exportLabel, menu)
    exportLabel.onclick = (event) => {
      if (!total) event.preventDefault()
    }
    exporter.ontoggle = () => {
      if (exporter.open) menu.firstElementChild.focus()
    }
    exporter.onkeydown = (event) => {
      if (event.key === 'Escape' && exporter.open) {
        exporter.open = false
        exportLabel.focus()
      }
    }

    tools.append(search, noted, review, origin, sort, exporter)
    if (!f.trash) {
      const trashLink = el('a', 'hl-act hl-trash-link', 'Trash')
      trashLink.href = HIGHLIGHTS + '&status=trashed'
      tools.append(trashLink)
    }

    const summary = el('p', 'hl-summary')
    summary.tabIndex = -1
    summary.setAttribute('aria-live', 'polite')

    const bar = el('div', 'hl-bar')
    bar.hidden = true
    const pickAll = el('input')
    pickAll.type = 'checkbox'
    const pickAllLabel = el('label', 'hl-pick-all')
    pickAllLabel.append(pickAll, el('span', null, 'Select page'))
    const count = el('span', 'hl-count')
    count.setAttribute('aria-live', 'polite')
    const actions = el('div', 'hl-bar-actions')
    if (f.trash)
      actions.append(
        control('Restore', () => move([...selected], 'restore')),
        control('Delete forever', () => purge([...selected]), 'hl-act is-danger'),
      )
    else actions.append(control('Move to trash', () => move([...selected], 'trash')))
    actions.append(control('Clear', () => clearSelection()))
    bar.append(pickAllLabel, count, actions)

    const list = el('div', 'hl-list')
    list.append(el('p', 'hl-status', 'Loading highlights…'))

    const pager = el('nav', 'pager')
    pager.setAttribute('aria-label', 'Highlight pages')
    const turn = (label, step) => {
      const button = el('button', 'btn btn-ghost btn-small', label)
      button.type = 'button'
      button.onclick = async () => {
        f.page += step
        await load()
        if (!stale()) summary.scrollIntoView({ block: 'start', behavior: 'smooth' })
      }
      return button
    }
    const prev = turn('Previous', -1)
    const pageLabel = el('span', 'pager-label')
    const next = turn('Next', 1)
    pager.append(prev, pageLabel, next)
    pager.hidden = true

    root.append(tools, summary, bar, list, pager)
    body.append(root)

    function syncSelection() {
      const picked = items.filter((item) => selected.has(item.id)).length
      pickAll.checked = picked > 0 && picked === items.length
      pickAll.indeterminate = picked > 0 && picked < items.length
      bar.classList.toggle('has-selection', picked > 0)
      actions.hidden = picked === 0
      count.textContent = picked ? picked + ' selected' : ''
      const nodes = list.querySelectorAll('.hl-entry')
      items.forEach((item, i) => {
        const on = selected.has(item.id)
        nodes[i].classList.toggle('is-selected', on)
        nodes[i].querySelector('.hl-pick input').checked = on
      })
    }
    function clearSelection() {
      selected.clear()
      syncSelection()
    }
    pickAll.onchange = () => {
      for (const item of items) {
        if (pickAll.checked) selected.add(item.id)
        else selected.delete(item.id)
      }
      syncSelection()
    }

    async function move(ids, action) {
      const { affected } = await apiJson('/annotations/bulk', { method: 'POST', ...jsonBody({ ids, action }) })
      if (stale()) return
      toast(plural(affected, 'highlight') + (action === 'trash' ? ' moved to trash' : ' restored'))
      await load()
      summary.focus()
    }

    async function purge(ids) {
      if (!confirm('Delete ' + plural(ids.length, 'highlight') + ' forever? This cannot be undone.')) return
      let failed = 0
      for (const id of ids) {
        const response = await api('/annotations/' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => null)
        if (stale()) return
        if (!response?.ok) failed++
      }
      toast(failed ? 'Could not delete ' + plural(failed, 'highlight') + '.' : plural(ids.length, 'highlight') + ' deleted')
      await load()
      summary.focus()
    }

    function editNote(item, slot, trigger) {
      const form = el('form', 'hl-note-form')
      const field = el('textarea')
      field.value = item.note ?? ''
      field.rows = 3
      field.maxLength = NOTE_LIMIT
      field.setAttribute('aria-label', 'Note for highlight from ' + item.bookTitle)
      const error = el('p', 'hl-error')
      error.setAttribute('role', 'alert')
      const save = el('button', 'btn btn-primary btn-small', 'Save')
      const cancel = el('button', 'btn btn-ghost btn-small', 'Cancel')
      cancel.type = 'button'
      const row = el('div', 'hl-note-actions')
      row.append(save, cancel)
      form.append(field, error, row)
      const close = () => {
        form.replaceWith(slot)
        trigger.hidden = false
        trigger.focus()
      }
      cancel.onclick = close
      field.onkeydown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) form.requestSubmit()
      }
      form.onsubmit = async (event) => {
        event.preventDefault()
        if (save.disabled) return
        const started = seq
        save.disabled = true
        cancel.disabled = true
        error.textContent = ''
        try {
          const note = field.value.trim() || null
          const response = await api(
            '/books/' + encodeURIComponent(item.bookId) + '/annotations/' + encodeURIComponent(item.id),
            { method: 'PATCH', ...jsonBody({ note, expectedUpdatedAt: item.updatedAt }) },
          )
          if (stale() || seq !== started) return
          if (!response.ok) {
            error.textContent =
              response.status === 409
                ? 'This highlight changed on another device. Copy your draft, then reload.'
                : 'Could not save the note.'
            return
          }
          await load()
          if (stale()) return
          const index = items.findIndex((row) => row.id === item.id)
          const toggle = list.querySelectorAll('.hl-note-toggle')[index]
          ;(toggle ?? summary).focus({ preventScroll: true })
          toast(note ? 'Note saved' : 'Note removed')
        } catch {
          if (!stale()) error.textContent = 'Could not reach the library.'
        } finally {
          save.disabled = false
          cancel.disabled = false
        }
      }
      trigger.hidden = true
      slot.replaceWith(form)
      field.focus()
      field.setSelectionRange(field.value.length, field.value.length)
    }

    function entry(item) {
      const card = el('article', 'hl-entry')
      if (HEX.test(item.color ?? '')) card.style.setProperty('--hl', item.color)

      const pick = el('label', 'hl-pick')
      const box = el('input')
      box.type = 'checkbox'
      box.checked = selected.has(item.id)
      box.onchange = () => {
        if (box.checked) selected.add(item.id)
        else selected.delete(item.id)
        syncSelection()
      }
      pick.append(box, el('span', 'visually-hidden', 'Select highlight from ' + item.bookTitle))

      const quote = el('blockquote', 'hl-quote')
      quote.append(el('span', 'hl-text' + (item.style === 'underline' ? ' is-underline' : ''), item.text))

      const source = el('p', 'hl-source')
      const title = el('a', null, item.bookTitle || 'Untitled')
      title.href = '#/book/' + encodeURIComponent(item.bookId)
      source.append(title)
      for (const part of [item.author, item.chapterTitle]) if (part) source.append(el('span', null, part))

      const slot = el('div', 'hl-note')
      if (item.note) slot.append(el('p', null, item.note))

      const meta = el('footer', 'hl-meta')
      const when = el('time', null, shortDate(f.trash && item.deletedAt ? item.deletedAt : item.createdAt))
      when.dateTime = f.trash && item.deletedAt ? item.deletedAt : item.createdAt
      const facts = el('span', 'hl-facts')
      if (f.trash) facts.append('Trashed ')
      facts.append(when, ' · ' + (ORIGINS[item.origin] ?? item.origin))
      if (item.origin === 'imported' && !item.locator && item.page == null) facts.append(' · Location needs review')
      else if (item.positionStatus && item.positionStatus !== 'exact') facts.append(' · Location approximate')

      const acts = el('span', 'hl-acts')
      if (f.trash) {
        acts.append(
          control('Restore', () => move([item.id], 'restore')),
          control('Delete forever', () => purge([item.id]), 'hl-act is-danger'),
        )
      } else {
        const open = el('a', 'hl-act', 'Open in reader')
        open.href = readerHref(item)
        const toggle = el('button', 'hl-act hl-note-toggle', item.note ? 'Edit note' : 'Add note')
        toggle.type = 'button'
        toggle.onclick = () => editNote(item, slot, toggle)
        const discard = control('Trash', () => move([item.id], 'trash'))
        discard.setAttribute('aria-label', 'Move highlight to trash')
        if (item.locator?.href || item.page != null) acts.append(open)
        if (canPlace(item)) acts.append(finder(item))
        if (canSync(item)) acts.append(syncDetails(item))
        acts.append(toggle, discard)
      }
      meta.append(facts, acts)

      const main = el('div', 'hl-main')
      main.append(quote, source, slot, meta)
      card.append(main, pick)
      return card
    }

    function finder(item) {
      const button = el('button', 'hl-act hl-find', 'Find passage')
      button.type = 'button'
      button.setAttribute('aria-label', 'Find passage for highlight from ' + (item.bookTitle || 'Untitled'))
      button.onclick = () =>
        placement.open(item, {
          stale,
          onAttached: () => load(),
          onConflict: (message) => {
            toast(message)
            load()
          },
          restoreFocus: () => {
            if (stale()) return
            const target = button.isConnected ? button : summary
            target.focus({ preventScroll: true })
          },
        })
      return button
    }

    function syncDetails(item) {
      const button = el('button', 'hl-act hl-sync', 'Sync details')
      button.type = 'button'
      button.setAttribute('aria-haspopup', 'dialog')
      button.setAttribute('aria-label', 'Sync details for highlight from ' + (item.bookTitle || 'Untitled'))
      button.onclick = () =>
        sync.open(item, {
          stale,
          onGone: () => {
            if (!stale()) load().then(() => stale() || summary.focus())
          },
          restoreFocus: () => {
            if (stale()) return
            const target = button.isConnected ? button : summary
            target.focus({ preventScroll: true })
          },
        })
      return button
    }

    function empty(heading, text) {
      const box = el('div', 'empty hl-empty')
      box.append(el('h3', null, heading), el('p', null, text))
      return box
    }

    async function load() {
      const run = ++seq
      selected.clear()
      list.inert = true
      pager.inert = true
      bar.hidden = true
      exporter.open = false
      list.setAttribute('aria-busy', 'true')
      try {
        const result = await apiJson('/annotations?' + query(true))
        if (run !== seq || stale()) return
        total = result.total
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
        if (!result.items.length && f.page > pages) {
          f.page = pages
          return load()
        }
        items = result.items
        const filtered = f.search || f.hasNote || f.needsReview || f.origin
        summary.textContent = f.trash
          ? plural(total, 'highlight') + ' in trash'
          : [
              plural(total, 'highlight'),
              plural(result.stats.books, 'book'),
              result.stats.withNotes + ' with notes',
            ].join(' · ')
        exportLabel.setAttribute('aria-disabled', String(total === 0))
        exporter.classList.toggle('is-disabled', total === 0)
        if (items.length) list.replaceChildren(...items.map(entry))
        else if (f.needsReview && !f.search && !f.hasNote && !f.origin && !f.trash)
          list.replaceChildren(empty('Nothing needs review', 'Every highlight here has an exact location.'))
        else if (filtered) list.replaceChildren(empty('Nothing matches', 'Try another search or clear the filters.'))
        else if (f.trash) list.replaceChildren(empty('Trash is empty', 'Highlights you remove land here until you restore or delete them.'))
        else
          list.replaceChildren(
            empty('No highlights yet', 'Select a passage while reading to keep it here, with or without a note.'),
          )
        bar.hidden = !items.length
        pager.hidden = pages === 1
        pageLabel.textContent = 'Page ' + f.page + ' of ' + pages
        prev.disabled = f.page <= 1
        next.disabled = f.page >= pages
        syncSelection()
      } catch {
        if (run !== seq || stale()) return
        const retry = el('button', 'btn btn-ghost btn-small', 'Try again')
        retry.type = 'button'
        retry.onclick = load
        const box = el('p', 'hl-status', 'Could not load your highlights. ')
        box.append(retry)
        list.replaceChildren(box)
        bar.hidden = pager.hidden = true
      } finally {
        if (run === seq) {
          list.removeAttribute('aria-busy')
          list.inert = false
          pager.inert = false
        }
      }
    }

    return load()
  }

  return { render }
}
