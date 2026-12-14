import { control, labelled, size } from './acquisition-controls.js'
import { trackAssembly } from './acquisition-tracks.js'

const base = '/enve/acquisition'
const adminBase = '/enve/admin/acquisition'
const editions = { ebook: 'Ebook', audiobook: 'Audiobook' }
const moments = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

function row(title, description) {
  const item = document.createElement('li')
  const text = document.createElement('div')
  const heading = document.createElement('strong')
  const detail = document.createElement('small')
  heading.textContent = title
  detail.textContent = description
  text.append(heading, detail)
  item.append(text)
  return item
}

function describe(item) {
  const progress = item.status === 'downloading' && item.progress != null ? Math.round(item.progress * 100) + '%' : ''
  const release = item.release?.title !== item.title ? item.release?.title : ''
  return [editions[item.kind], item.destinationName, item.indexer, release,
    item.message, progress].filter(Boolean).join(' · ')
}

function details(release) {
  const published = release.publishedAt && new Date(release.publishedAt)
  return [
    release.format?.toUpperCase(),
    size(release.bytes),
    release.seeders != null && release.seeders + (release.seeders === 1 ? ' seeder' : ' seeders'),
    published && !isNaN(published) && new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(published),
  ].filter(Boolean)
}

function cancelPrompt(item) {
  const message = 'Cancel the request for ' + item.title + '? This applies to every reader following it.'
  if (item.status === 'awaiting_approval' || item.status === 'queued') return message
  return message + (item.directDownload
    ? ' Enve clears its staged download.' : ' Files already saved by the downloader stay in place.')
}

function replacePrompt(item, label) {
  return 'Start attempt ' + (item.attempt + 1) + ' for “' + item.title + '” using “' + label + '”? '
    + 'This updates the request for every reader following it. Files saved by an external downloader stay in place.'
}

function cancelButton(item, action) {
  const button = control('Cancel request', action, 'ghost')
  button.classList.add('cancel-request')
  button.setAttribute('aria-label', 'Cancel request for ' + item.title)
  return button
}

export function acquisitionRequests({ $, call, close }) {
  const section = $('#acquisition')
  const form = $('#acquisition-search')
  const provider = $('#acquisition-indexer')
  const kind = $('#acquisition-kind')
  const library = $('#acquisition-library')
  const target = $('#acquisition-target')
  const query = $('#acquisition-query')
  const status = $('#acquisition-status')
  const matches = $('#acquisition-results')
  const history = $('#acquisition-history')
  const kindPick = $('#acquisition-kind-pick')
  const libraryPick = $('#acquisition-library-pick')
  const libraryLabel = $('label[for="acquisition-library"]')
  let reload, scope, busy, announcement, lastHistory
  let destinations = [], session = 0, targets = 0

  function chosen() {
    return destinations.find(({ destinationId }) => String(destinationId) === library.value)
  }

  function viewTarget() {
    const options = destinations.filter(item => item.kind === kind.value)
    library.replaceChildren(...options.map(({ destinationId, name }) => new Option(name, destinationId)))
    const preferred = options.find(item => item.preferred) ?? options[0]
    if (preferred) library.value = String(preferred.destinationId)
    kindPick.hidden = kind.options.length < 2
    libraryPick.hidden = options.length < 2
    libraryLabel.textContent = editions[kind.value] + ' library'
    target.hidden = !preferred || !libraryPick.hidden
    target.textContent = preferred
      ? (kindPick.hidden ? editions[kind.value] + ' · adds to ' : 'Adds to ') + preferred.name : ''
  }

  function invalidate() {
    targets++
    matches.replaceChildren()
    status.textContent = ''
  }

  function reset() {
    session++
    invalidate()
    clearInterval(reload)
    destinations = []
    kind.replaceChildren()
    library.replaceChildren()
    target.textContent = ''
    target.hidden = true
    history.replaceChildren()
    lastHistory = announcement = undefined
  }
  const dialog = section.closest('dialog')
  dialog.addEventListener('close', () => { if (!dialog.open) reset() })

  function viewHistory(items) {
    if (announcement) {
      const latest = items.find(({ id }) => id === announcement.id)
      if (latest && latest.message !== announcement.message) {
        if (status.textContent === announcement.message + '.') status.textContent = ''
        announcement = undefined
      }
    }
    const snapshot = JSON.stringify(items)
    if (lastHistory === snapshot) return
    lastHistory = snapshot
    history.replaceChildren(...items.map((item) => {
      const entry = row(item.title, describe(item))
      if (item.bookId) {
        const link = document.createElement('a')
        link.href = '/#/book/' + item.bookId
        link.className = 'btn btn-ghost'
        link.textContent = 'Open book'
        link.onclick = close
        entry.append(link)
      }
      if (item.canCancel) {
        const button = cancelButton(item, () => cancel(item, button))
        entry.append(button)
      }
      return entry
    }))
    if (!history.children.length) history.append(row('No library requests yet.', ''))
  }

  function cancel(item, button) {
    if (busy || !window.confirm(cancelPrompt(item))) return
    button.disabled = true
    run(async (current, ticket) => {
      let result
      try {
        result = await call(base + '/requests/' + item.id + '/cancel', {}, current)
      } catch (error) {
        if (button.isConnected) {
          button.disabled = false
          button.focus()
        }
        throw error
      }
      if (stale(current, ticket)) return
      announcement = result.request
      status.textContent = result.request.message + '.'
      history.tabIndex = -1
      history.focus()
      await refresh(current, ticket).catch(() => {})
    })
  }

  const stale = (current, ticket) => current.signal.aborted || ticket !== session

  async function refresh(current, ticket = session) {
    const data = await call(base, undefined, current)
    if (stale(current, ticket) || section.hidden || !data.enabled) return
    viewHistory(data.requests)
  }

  async function run(task) {
    if (busy) return
    busy = true
    const current = scope
    const ticket = session
    for (const input of form.elements) input.disabled = true
    status.textContent = ''
    announcement = undefined
    try {
      await task(current, ticket)
    } catch (error) {
      if (!stale(current, ticket)) status.textContent = error.message
    } finally {
      if (!current.signal.aborted) {
        busy = false
        for (const input of form.elements) input.disabled = false
      }
    }
  }

  provider.onchange = library.onchange = invalidate
  kind.onchange = () => { invalidate(); viewTarget() }
  form.onsubmit = (event) => {
    event.preventDefault()
    const value = query.value.trim()
    const destination = chosen()
    if (!value || !destination) return
    invalidate()
    const search = targets
    run(async (current, ticket) => {
      status.textContent = 'Searching the indexer…'
      const result = await call(base + '/search', {
        indexerId: provider.value, kind: destination.kind, destinationId: destination.destinationId, query: value,
      }, current)
      if (stale(current, ticket) || search !== targets) return
      status.textContent = result.matches.length ? '' : 'No matching editions.'
      for (const item of result.matches) {
        const format = item.format?.toUpperCase()
        const label = format ? item.title + ' (' + format + ')' : item.title
        const option = row(item.title, details(item).join(' · '))
        const button = control('Request this edition', () => {
          if (busy || search !== targets || !window.confirm('Request ' + label + ' into ' + destination.name + '?')) return
          run(async (active, ticket) => {
            const result = await call(base + '/requests', { candidateId: item.id }, active)
            if (stale(active, ticket)) return
            option.remove()
            announcement = result.request
            status.textContent = result.request.message + '.'
            await refresh(active, ticket)
          })
        })
        button.setAttribute('aria-label', 'Request edition ' + label + ' into ' + destination.name)
        option.append(button)
        matches.append(option)
      }
    })
  }

  return {
    async show(current, suggestion, preferredKind) {
      scope = current
      busy = false
      reset()
      const ticket = session
      form.reset()
      query.value = suggestion.slice(0, query.maxLength)
      for (const input of form.elements) input.disabled = false
      section.hidden = true
      const data = await call(base, undefined, current)
      if (stale(current, ticket) || !data.enabled) return false
      provider.replaceChildren(...data.sources.map(({ id, name }) => new Option(name, id)))
      destinations = data.destinations
      const kinds = [...new Set(destinations.map(item => item.kind))]
      kind.replaceChildren(...kinds.map(value => new Option(editions[value], value)))
      if (kinds.includes(preferredKind)) kind.value = preferredKind
      viewTarget()
      form.hidden = !kinds.length
      if (form.hidden) status.textContent = 'No request destinations are available for your libraries.'
      section.hidden = false
      viewHistory(data.requests)
      reload = setInterval(() => refresh(current, ticket).catch(() => {}), 5000)
      current.signal.addEventListener('abort', () => clearInterval(reload), { once: true })
      return true
    },
  }
}

function destinationEditor({ $, call }) {
  const panel = $('#admin-destinations')
  const form = $('#admin-destinations-form')
  const groups = $('#admin-destinations-kinds')
  const note = $('#admin-destinations-status')
  const save = form.querySelector('[type="submit"]')
  const discard = $('#admin-destinations-discard')
  const reload = $('#admin-destinations-reload')
  const fields = new Map()
  let scope, request, revision, conflict = false, saving = false, saved = [], draft = [], ticket = 0

  const copy = (items) => items.map(item => ({ ...item }))
  const body = (items) => items.map(({ destinationId, enabled, preferred }) =>
    ({ destinationId, enabled, preferred: enabled && preferred }))
  const dirty = () => JSON.stringify(body(draft)) !== JSON.stringify(body(saved))
  const peers = (item) => draft.filter(other => other.kind === item.kind)

  function view() {
    for (const [item, field] of fields) {
      field.toggle.checked = item.enabled
      field.toggle.disabled = saving
      field.preferred.checked = item.enabled && item.preferred
      field.preferred.disabled = saving || !item.enabled
      field.state.textContent = item.enabled ? 'Taking requests' : 'Paused'
    }
    const changed = dirty()
    save.disabled = saving || !!request || conflict || revision == null || !changed
    discard.hidden = !changed
    discard.disabled = saving
  }

  function entry(item) {
    const line = document.createElement('div')
    line.className = 'destination-row'
    const open = document.createElement('label')
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    const text = document.createElement('span')
    const name = document.createElement('strong')
    name.textContent = item.name
    const state = document.createElement('small')
    text.append(name, state)
    open.append(toggle, text)
    const pick = document.createElement('label')
    pick.className = 'destination-default'
    const preferred = document.createElement('input')
    preferred.type = 'radio'
    preferred.name = 'admin-destination-default-' + item.kind
    preferred.setAttribute('aria-label', 'Default ' + editions[item.kind].toLowerCase() + ' library for ' + item.name)
    pick.append(preferred, 'Default')
    toggle.onchange = () => {
      item.enabled = toggle.checked
      const group = peers(item)
      if (!item.enabled && item.preferred) {
        item.preferred = false
        const next = group.find(other => other.enabled)
        if (next) next.preferred = true
      }
      if (item.enabled && !group.some(other => other.enabled && other.preferred)) {
        for (const other of group) other.preferred = other === item
      }
      note.textContent = ''
      view()
    }
    preferred.onchange = () => {
      for (const other of peers(item)) other.preferred = other === item
      note.textContent = ''
      view()
    }
    fields.set(item, { toggle, preferred, state })
    line.append(open, pick)
    return line
  }

  function render() {
    fields.clear()
    const kinds = [...new Set(draft.map(item => item.kind))]
    groups.replaceChildren(...kinds.map((kind) => {
      const set = document.createElement('fieldset')
      set.className = 'file-group'
      const legend = document.createElement('legend')
      legend.textContent = editions[kind]
      set.append(legend, ...draft.filter(item => item.kind === kind).map(entry))
      return set
    }))
    view()
  }

  function apply(result) {
    revision = result.revision
    saved = copy(result.destinations)
    draft = copy(saved)
    conflict = false
    reload.hidden = true
    render()
  }

  function begin() {
    const owner = scope
    const mine = ++ticket
    request?.abort()
    request = new AbortController()
    return { signal: request.signal, stale: () => mine !== ticket || owner !== scope || !!owner?.aborted }
  }

  function settle() {
    request = undefined
    form.removeAttribute('aria-busy')
  }

  function empty() {
    ticket++
    request?.abort()
    request = revision = undefined
    conflict = saving = false
    saved = draft = []
    fields.clear()
    groups.replaceChildren()
    note.textContent = ''
    reload.hidden = true
    form.removeAttribute('aria-busy')
    view()
  }

  async function load() {
    empty()
    const { signal, stale } = begin()
    note.textContent = 'Loading destinations…'
    form.setAttribute('aria-busy', 'true')
    view()
    try {
      const result = await call(adminBase + '/destinations', 'GET', undefined, signal)
      if (stale()) return
      settle()
      apply(result)
      note.textContent = result.destinations.length ? '' : 'No destinations are configured.'
    } catch (error) {
      if (stale()) return
      settle()
      note.textContent = error.message
      reload.hidden = false
      view()
    }
  }

  function collapse() {
    if (panel.open) panel.open = false
    empty()
  }

  panel.querySelector('summary').onclick = (event) => {
    if (saving || panel.open && dirty() && !window.confirm('Discard unsaved destination changes?')) event.preventDefault()
  }
  panel.ontoggle = () => panel.open ? load() : empty()
  reload.onclick = () => { if (!saving) load() }
  discard.onclick = () => {
    if (saving) return
    draft = copy(saved)
    note.textContent = ''
    render()
  }

  form.onsubmit = async (event) => {
    event.preventDefault()
    if (save.disabled) return
    const missing = [...new Set(draft.map(item => item.kind))].find(kind => {
      const open = draft.filter(item => item.kind === kind && item.enabled)
      return open.length && open.filter(item => item.preferred).length !== 1
    })
    if (missing) {
      note.textContent = 'Choose a default ' + editions[missing].toLowerCase() + ' library.'
      return
    }
    const { signal, stale } = begin()
    saving = true
    note.textContent = 'Saving destinations…'
    form.setAttribute('aria-busy', 'true')
    view()
    try {
      const result = await call(adminBase + '/destinations', 'PUT', { revision, destinations: body(draft) }, signal)
      if (stale()) return
      saving = false
      settle()
      apply(result)
      note.textContent = 'Destinations saved.'
      note.tabIndex = -1
      note.focus()
    } catch (error) {
      if (stale()) return
      saving = false
      settle()
      if (error.status === 409) {
        conflict = true
        reload.hidden = false
        note.textContent = error.message
      } else note.textContent = error.message
      view()
      if (conflict) reload.focus()
      else save.focus()
    }
  }

  return {
    show(current, allowed) {
      if (scope !== current) collapse()
      scope = current
      panel.hidden = !allowed
      if (!allowed) collapse()
    },
    clear() {
      scope = undefined
      collapse()
      panel.hidden = true
    },
  }
}

export function adminAcquisition({ $, call }) {
  const editor = destinationEditor({ $, call })
  const section = $('#admin-acquisition')
  const status = $('#admin-acquisition-status')
  const list = $('#admin-acquisition-list')
  const errors = $('#admin-acquisition-errors')
  const problems = $('#admin-acquisition-problems')
  const transfers = $('#admin-acquisition-transfers')
  const transferList = $('#admin-acquisition-transfer-list')
  const recent = $('#admin-acquisition-recent')
  const recentList = $('#admin-acquisition-recent-list')
  let transferPoll
  let busy = false
  let active, panels = 0, refreshSequence = 0

  function closePicker() {
    if (!active) return
    active.search?.abort()
    active.panel.remove()
    active.toggle.setAttribute('aria-expanded', 'false')
    active.toggle.removeAttribute('aria-controls')
    active = undefined
  }

  function togglePanel(toggle, entry, build) {
    if (busy) return
    const open = active?.toggle === toggle
    closePicker()
    if (open) return
    const panel = build()
    active = panel.state
    entry.append(active.panel)
    toggle.setAttribute('aria-expanded', 'true')
    toggle.setAttribute('aria-controls', active.panel.id)
    panel.open()
  }

  function fileReview(item, current, toggle, choose) {
    const id = 'admin-files-' + ++panels
    const state = { toggle }
    const edition = editions[item.kind]?.toLowerCase() ?? 'book'
    const form = state.panel = document.createElement('form')
    form.className = 'release-picker file-review'
    form.id = id
    form.tabIndex = -1
    form.setAttribute('aria-label', 'Choose the file to import for ' + item.title)
    const intro = document.createElement('p')
    intro.textContent = 'Choose one complete ' + edition + ' to import.'
    let destination
    const groups = document.createElement('div')
    groups.className = 'file-review-groups'
    const unsupported = document.createElement('div')
    const note = document.createElement('p')
    note.setAttribute('role', 'status')
    const submit = control('Import this file', null)
    submit.type = 'submit'
    const assembly = trackAssembly(id, (text) => { note.textContent = text }, view)
    const next = control('Review order', () => assembly.next())
    const create = control('Create audiobook', null)
    create.type = 'submit'
    const back = control('Back to track selection', () => assembly.back(), 'ghost')
    const retry = control('Load files again', () => load(), 'ghost')
    const actions = document.createElement('div')
    actions.className = 'dialog-actions'
    actions.append(submit, next, create, back, retry, control('Close', () => { closePicker(); toggle.focus() }, 'ghost'))
    const modes = document.createElement('fieldset')
    modes.className = 'file-group file-modes'
    const modeLegend = document.createElement('legend')
    modeLegend.textContent = 'How to import'
    const single = mode('One file', 'Import a single complete ' + edition + ' file.')
    const combine = mode('Combine tracks', 'Join tracks you select, in an order you review, into one chaptered M4B.')
    modes.append(modeLegend, single.parentElement, combine.parentElement)
    form.append(intro, modes, groups, assembly.panel, unsupported, note, actions)
    groups.addEventListener('change', () => { note.textContent = '' })
    modes.addEventListener('change', () => {
      assembly.panel.hidden = !combine.checked
      note.textContent = ''
      view()
    })
    let files = new Map()

    const lock = (locked) => { for (const field of form.querySelectorAll('button, input')) field.disabled = locked }
    const combining = () => !assembly.panel.hidden

    function mode(title, detail) {
      const option = document.createElement('label')
      option.className = 'file-choice'
      const input = document.createElement('input')
      input.type = 'radio'
      input.name = id + '-mode'
      const text = document.createElement('span')
      const name = document.createElement('strong')
      name.textContent = title
      const meta = document.createElement('small')
      meta.textContent = detail
      text.append(name, meta)
      option.append(input, text)
      return input
    }

    function view() {
      const tracks = combining()
      const reviewing = tracks && assembly.reviewing()
      groups.hidden = tracks
      for (const input of groups.querySelectorAll('input')) input.required = !tracks
      submit.hidden = tracks || !files.size
      next.hidden = !tracks || reviewing
      create.hidden = back.hidden = !reviewing
    }

    function choice(file) {
      const option = document.createElement('label')
      option.className = 'file-choice'
      const input = document.createElement('input')
      input.type = 'radio'
      input.name = id + '-file'
      input.value = file.id
      input.required = true
      const text = document.createElement('span')
      const name = document.createElement('strong')
      name.textContent = file.name
      const meta = document.createElement('small')
      meta.textContent = [file.format?.toUpperCase(), size(file.bytes), file.folder && 'In ' + file.folder]
        .filter(Boolean).join(' · ')
      text.append(name, meta)
      option.append(input, text)
      return option
    }

    function render(found, archives, tracks, keep) {
      files = new Map(found.map((file) => [file.id, file]))
      const combinable = tracks?.length >= 2
      const restored = combinable ? assembly.load(tracks, item.title, keep) : ''
      modes.hidden = !combinable || !found.length
      assembly.panel.hidden = !combinable || !!found.length && !keep
      single.checked = !combining()
      combine.checked = combining()
      intro.textContent = (combinable ? 'Import one audiobook' : 'Choose one complete ' + edition + ' to import')
        + (destination ? ' into ' + destination : '') + '.'
      const sets = new Map()
      for (const file of found) {
        const key = file.archive ?? ''
        sets.set(key, [...sets.get(key) ?? [], file])
      }
      groups.replaceChildren(...[...sets].sort(([a], [b]) => Number(!!a) - Number(!!b)).map(([archive, entries]) => {
        const group = document.createElement('fieldset')
        group.className = archive ? 'file-group file-group-archive' : 'file-group'
        const legend = document.createElement('legend')
        legend.textContent = archive ? 'ZIP archive · ' + archive : 'Download folder'
        group.append(legend, ...entries.map(choice))
        return group
      }))
      if (archives.length) {
        const heading = document.createElement('p')
        heading.textContent = 'Archives without selectable files'
        const names = document.createElement('ul')
        names.className = 'admin-list'
        names.replaceChildren(...archives.map(({ name, format, message }) =>
          row(name, message ?? format?.toUpperCase() ?? '')))
        unsupported.replaceChildren(heading, names)
      }
      view()
      const also = combinable ? ' You can also combine ' + tracks.length + ' tracks into one ' + edition + '.' : ''
      note.textContent = restored || (found.length === 1 ? '1 file can be imported.' + also
        : found.length ? found.length + ' files can be imported.' + also
        : combinable ? 'No single ' + edition + ' file was found, but ' + tracks.length + ' tracks can be combined.'
        : 'No ' + edition + ' files were found in the finished download.'
          + (item.canRecheck ? ' You can recheck the request instead.' : ''))
      return restored
    }

    async function load(notice, keep) {
      state.search?.abort()
      const request = state.search = new AbortController()
      const stale = () => current.aborted || active !== state || state.search !== request
      files = new Map()
      groups.replaceChildren()
      unsupported.replaceChildren()
      modes.hidden = assembly.panel.hidden = true
      view()
      submit.hidden = retry.hidden = true
      note.textContent = 'Checking the finished download…'
      form.setAttribute('aria-busy', 'true')
      try {
        const result = await call(adminBase + '/' + item.id + '/files', 'GET', undefined, request.signal)
        if (stale()) return
        destination = result.destination
        const restored = render(result.files, result.unsupportedArchives, result.tracks, keep)
        if (notice) note.textContent = [notice, restored].filter(Boolean).join(' ')
        if (document.activeElement === form) {
          ;(combining() && (keep || modes.hidden) ? assembly.focusTarget()
            : modes.hidden ? groups.querySelector('input') : modes.querySelector(':checked'))?.focus()
        }
      } catch (error) {
        if (stale()) return
        if (error.code === 'ACQUISITION_ALREADY_REVIEWED') return await show(current, error.message)
        note.textContent = error.message
        retry.hidden = false
      } finally {
        if (!stale()) {
          state.search = undefined
          form.removeAttribute('aria-busy')
        }
      }
    }

    function assemble() {
      const body = assembly.body()
      if (!body) return
      const count = body.trackIds.length
      if (!window.confirm('Combine ' + count + ' tracks (' + size(assembly.bytes()) + ') into one ' + edition
        + ' titled “' + body.title + '”' + (destination ? ' and import it into ' + destination : '')
        + '? Chapters follow the order you reviewed.')) return
      lock(true)
      note.textContent = 'Combining ' + count + ' tracks into one ' + edition + '…'
      choose(body, (error) => {
        if (active !== state) {
          status.textContent = error.message
          return
        }
        lock(false)
        if (error.status >= 400 && error.status < 500) {
          const keep = assembly.keep()
          form.focus()
          load(error.message, keep)
        } else {
          assembly.sync()
          note.textContent = error.message
          create.focus()
        }
      })
    }

    form.onsubmit = (event) => {
      event.preventDefault()
      if (busy || state.search || active !== state) return
      if (combining()) return assembly.reviewing() ? assemble() : assembly.next()
      const picked = groups.querySelector('input:checked')
      const file = picked && files.get(picked.value)
      if (!file) return
      if (!window.confirm('Import ' + file.name + (destination ? ' into ' + destination : '') + '?')) return
      lock(true)
      note.textContent = 'Importing the selected file…'
      choose({ candidateId: file.id }, (error) => {
        if (active !== state) {
          status.textContent = error.message
          return
        }
        lock(false)
        if (error.status >= 400 && error.status < 500) {
          form.focus()
          load(error.message)
        } else {
          note.textContent = error.message
          picked.focus()
        }
      })
    }

    return { state, open: () => { form.focus(); load() } }
  }

  function picker(item, sources, current, toggle, approve, replacing = false) {
    const id = 'admin-release-' + ++panels
    const state = { toggle }
    const form = state.panel = document.createElement('form')
    form.className = 'release-picker'
    form.id = id
    form.setAttribute('aria-label', (replacing ? 'Replace the release for ' : 'Find a different release for ') + item.title)
    const requested = document.createElement('small')
    requested.textContent = ['Requested format · ' + editions[item.kind],
      replacing && 'Attempt ' + item.attempt, replacing && item.release?.title].filter(Boolean).join(' · ')
    const source = document.createElement('select')
    source.id = id + '-source'
    source.replaceChildren(...sources.map(({ id, name }) => new Option(name, id)))
    if (sources.some(({ id }) => id === item.indexerId)) source.value = item.indexerId
    const terms = document.createElement('input')
    terms.id = id + '-query'
    terms.maxLength = 160
    terms.required = true
    terms.value = item.title.slice(0, terms.maxLength)
    const actions = document.createElement('div')
    actions.className = 'dialog-actions'
    const search = control('Search releases', null)
    search.type = 'submit'
    actions.append(search, control('Close', () => { closePicker(); toggle.focus() }, 'ghost'))
    const note = document.createElement('p')
    note.setAttribute('role', 'status')
    const results = document.createElement('ul')
    results.className = 'admin-list'
    form.append(requested, labelled('Source', source), source, labelled('Search terms', terms), terms, actions, note, results)

    const lock = (locked) => { for (const field of form.querySelectorAll('button, input, select')) field.disabled = locked }

    function clearResults() {
      state.search?.abort()
      state.search = undefined
      form.removeAttribute('aria-busy')
      results.replaceChildren()
      note.textContent = ''
    }
    terms.addEventListener('input', clearResults)
    source.addEventListener('change', clearResults)

    function option(match, name) {
      const label = match.format ? match.title + ' (' + match.format.toUpperCase() + ')' : match.title
      const entry = row(match.title, ['From ' + name, ...details(match)].join(' · '))
      const choose = control(replacing ? 'Start new transfer' : 'Approve with this release', () => {
        if (busy || active !== state || !window.confirm(replacing ? replacePrompt(item, label)
          : 'Approve ' + item.title + ' and download ' + label + '?')) return
        lock(true)
        note.textContent = replacing ? 'Starting a new transfer…' : 'Approving with the selected release…'
        approve(match.id, (error) => {
          if (active !== state) {
            status.textContent = error.message
            return
          }
          lock(false)
          if (error.status >= 400 && error.status < 500) {
            results.replaceChildren()
            terms.focus()
          } else choose.focus()
          note.textContent = error.message
        })
      })
      choose.setAttribute('aria-label', (replacing ? 'Start a new transfer of ' : 'Approve ') + item.title
        + ' with release ' + label)
      entry.append(choose)
      return entry
    }

    form.onsubmit = async (event) => {
      event.preventDefault()
      const query = terms.value.trim()
      if (!query || busy || state.search) return
      const request = state.search = new AbortController()
      const stale = () => current.aborted || active !== state || state.search !== request
      const name = source.selectedOptions[0].text
      results.replaceChildren()
      note.textContent = 'Searching ' + name + '…'
      form.setAttribute('aria-busy', 'true')
      try {
        const { matches } = await call(adminBase + '/' + item.id + '/releases', 'POST',
          { indexerId: source.value, query, revision: replacing ? item.revision : undefined }, request.signal)
        if (stale()) return
        note.textContent = !matches.length ? 'No releases found on ' + name + '. Try other search terms or another source.'
          : matches.length === 1 ? '1 release from ' + name + '.' : matches.length + ' releases from ' + name + '.'
        results.replaceChildren(...matches.map((match) => option(match, name)))
      } catch (error) {
        if (!stale()) {
          if (error.code === 'ACQUISITION_ALREADY_REVIEWED') await show(current, error.message)
          else note.textContent = error.message
        }
      } finally {
        if (!stale()) {
          state.search = undefined
          form.removeAttribute('aria-busy')
        }
      }
    }

    return { state, open: () => terms.focus() }
  }

  function historyPanel(item, current, toggle) {
    const state = { toggle }
    const panel = state.panel = document.createElement('section')
    panel.className = 'release-picker request-history'
    panel.id = 'admin-history-' + ++panels
    panel.tabIndex = -1
    panel.setAttribute('aria-label', 'History for ' + item.title)
    const events = document.createElement('ol')
    events.className = 'admin-list'
    const note = document.createElement('p')
    note.setAttribute('role', 'status')
    const older = control('Show older', () => load(), 'ghost')
    older.hidden = true
    const actions = document.createElement('div')
    actions.className = 'dialog-actions'
    actions.append(older, control('Close', () => { closePicker(); toggle.focus() }, 'ghost'))
    panel.append(events, note, actions)
    const attempt = (event) => JSON.stringify([event.attempt, event.indexer, event.release?.title, event.release?.format])
    let before, last

    function entry(event) {
      const line = row(event.message || event.status.replaceAll('_', ' '), '')
      const when = document.createElement('time')
      when.dateTime = event.at
      when.textContent = moments.format(new Date(event.at))
      line.querySelector('small').append(when)
      if (!last || attempt(last) !== attempt(event)) {
        const release = document.createElement('small')
        release.className = 'history-attempt'
        release.textContent = ['Attempt ' + event.attempt, event.release?.title, ...details(event.release ?? {}),
          event.indexer && 'via ' + event.indexer].filter(Boolean).join(' · ')
        line.firstChild.append(release)
      }
      line.tabIndex = -1
      last = event
      return line
    }

    async function load() {
      state.search?.abort()
      const request = state.search = new AbortController()
      const stale = () => current.aborted || active !== state || state.search !== request
      const resumed = document.activeElement === older
      note.textContent = 'Loading history…'
      panel.setAttribute('aria-busy', 'true')
      try {
        const result = await call(adminBase + '/' + item.id + '/history' + (before == null ? '' : '?before=' + before),
          'GET', undefined, request.signal)
        if (stale()) return
        const added = result.events.map(entry)
        events.append(...added)
        before = result.nextBefore
        older.textContent = 'Show older'
        older.hidden = before == null
        note.textContent = !events.children.length ? 'No history recorded yet.'
          : resumed ? 'Showing ' + events.children.length + ' events.' : ''
        if (resumed && older.hidden) added[0]?.focus()
      } catch (error) {
        if (stale()) return
        note.textContent = error.message
        older.textContent = 'Try again'
        older.hidden = false
      } finally {
        if (!stale()) {
          state.search = undefined
          panel.removeAttribute('aria-busy')
        }
      }
    }

    return { state, open: () => { panel.focus(); load() } }
  }

  async function show(current, message = '') {
    const sequence = ++refreshSequence
    clearInterval(transferPoll)
    try {
      const data = await call(adminBase)
      if (current.aborted || sequence !== refreshSequence) return
      closePicker()
      section.hidden = !data.enabled
      editor.show(current, data.enabled && data.canManageDestinations === true)
      if (!data.enabled) return
      status.textContent = message || (data.requests.length ? '' : 'No library requests awaiting approval.')
      let attentionSnapshot, snapshot, recentSnapshot, polling
      const requestRow = (item) =>
        row(item.title, [describe(item), item.attempt > 1 && 'Attempt ' + item.attempt].filter(Boolean).join(' · '))
      function recovery(item, entry, actions) {
        if (item.canReplaceRelease && data.sources.length) {
          const replace = (candidateId, report) =>
            update(adminBase + '/' + item.id + '/replace', { candidateId, revision: item.revision }, report, entry)
          const find = control('Replace release',
            () => togglePanel(find, entry, () => picker(item, data.sources, current, find, replace, true)), 'ghost')
          find.setAttribute('aria-expanded', 'false')
          find.setAttribute('aria-label', 'Replace the release for ' + item.title)
          actions.append(find)
        }
        const history = control('History', () => togglePanel(history, entry, () => historyPanel(item, current, history)), 'ghost')
        history.setAttribute('aria-expanded', 'false')
        history.setAttribute('aria-label', 'History for ' + item.title)
        actions.append(history)
      }
      function renderAttention(items) {
        const next = JSON.stringify(items)
        if (next === attentionSnapshot) return
        attentionSnapshot = next
        problems.hidden = !items.length
        errors.replaceChildren(...items.map(item => {
          const entry = requestRow(item)
          const actions = document.createElement('div')
          actions.className = 'dialog-actions'
          if (item.canChooseFile) {
            const choose = (body, report) => update(adminBase + '/' + item.id + '/files', body, report, entry)
            const review = control('Choose file',
              () => togglePanel(review, entry, () => fileReview(item, current, review, choose)))
            review.setAttribute('aria-expanded', 'false')
            review.setAttribute('aria-label', 'Choose the file to import for ' + item.title)
            actions.append(review)
          }
          if (item.canRetryImport) {
            const retry = control('Retry import', () => {
              if (busy || !window.confirm('Retry the import for ' + item.title
                + '? Enve scans the selected library. If it cannot find a matching book, it will try the upload once more.')) return
              return update(adminBase + '/' + item.id + '/retry-import', {}, undefined, entry)
            }, item.canChooseFile ? 'ghost' : 'primary')
            retry.setAttribute('aria-label', 'Retry the import for ' + item.title)
            actions.append(retry)
          }
          if (item.canRecheck) actions.append(control('Recheck request', () => update(adminBase + '/' + item.id + '/recheck', {}), 'ghost'))
          if (item.canCancel) actions.append(cancelControl(item, entry))
          recovery(item, entry, actions)
          entry.append(actions)
          return entry
        }))
      }
      function renderTransfers(items) {
        if (items.every(item => item.status === 'cancelled')) clearInterval(transferPoll)
        const next = JSON.stringify(items)
        if (next === snapshot) return
        if (snapshot && status.textContent === message) status.textContent = ''
        snapshot = next
        transfers.hidden = !items.length
        transferList.replaceChildren(...items.map(item => {
          const entry = requestRow(item)
          const actions = document.createElement('div')
          actions.className = 'dialog-actions'
          if (item.canCancel) actions.append(cancelControl(item, entry))
          recovery(item, entry, actions)
          entry.append(actions)
          return entry
        }))
      }
      function renderRecent(items) {
        const next = JSON.stringify(items)
        if (next === recentSnapshot) return
        recentSnapshot = next
        recent.hidden = !items.length
        recentList.replaceChildren(...items.map(item => {
          const entry = requestRow(item)
          const actions = document.createElement('div')
          actions.className = 'dialog-actions'
          recovery(item, entry, actions)
          entry.append(actions)
          return entry
        }))
      }
      renderAttention(data.attention)
      renderTransfers(data.transfers)
      renderRecent(data.recent)
      if (data.transfers.some(item => item.status !== 'cancelled')) transferPoll = setInterval(async () => {
        if (current.aborted) return clearInterval(transferPoll)
        if (polling || busy || active || transferList.contains(document.activeElement) && document.activeElement !== transferList) return
        polling = true
        try {
          const latest = await call(adminBase)
          if (!current.aborted && sequence === refreshSequence && !busy && !active) {
            if (!errors.contains(document.activeElement)) renderAttention(latest.attention)
            if (!recentList.contains(document.activeElement)) renderRecent(latest.recent)
            renderTransfers(latest.transfers)
          }
        } catch {} finally {
          polling = false
        }
      }, 5000)
      list.replaceChildren(...data.requests.map((item) => {
        const entry = requestRow(item)
        if (item.release) {
          const summary = details(item.release).join(' · ')
          if (summary) {
            const metadata = document.createElement('small')
            metadata.textContent = summary
            entry.firstChild.append(metadata)
          }
        }
        const actions = document.createElement('div')
        actions.className = 'dialog-actions'
        for (const [decision, label, style] of [
          ['approve', 'Approve library request', 'primary'], ['reject', 'Decline library request', 'ghost'],
        ]) {
          actions.append(control(label, () => {
            const named = item.release ? item.title + ' using ' + item.release.title : item.title
            if (busy || (decision === 'approve' && !window.confirm('Start the download for ' + named + '?'))) return
            return update(adminBase + '/' + item.id + '/review', { decision })
          }, style))
        }
        if (data.sources.length) {
          const approve = (candidateId, report) =>
            update(adminBase + '/' + item.id + '/review', { decision: 'approve', candidateId }, report, entry)
          const find = control('Find a different release',
            () => togglePanel(find, entry, () => picker(item, data.sources, current, find, approve)), 'ghost')
          find.setAttribute('aria-expanded', 'false')
          find.setAttribute('aria-label', 'Find a different release for ' + item.title)
          actions.append(find)
        }
        recovery(item, entry, actions)
        entry.append(actions)
        return entry
      }))
    } catch (error) {
      if (!current.aborted && sequence === refreshSequence) status.textContent = error.message
    }

    function cancelControl(item, entry) {
      return cancelButton(item, () => {
        if (busy || !window.confirm(cancelPrompt(item))) return
        return update(base + '/requests/' + item.id + '/cancel', {}, undefined, entry)
      })
    }

    async function update(path, body, report = (error) => { status.textContent = error.message }, entry) {
      if (busy) return
      busy = true
      try {
        const result = await call(path, 'POST', body)
        if (!current.aborted) {
          const container = entry?.parentElement
          if (entry) {
            closePicker()
            entry.remove()
            container.tabIndex = -1
            container.focus()
          }
          await show(current, result.request.status === 'cancelling' ? 'Cancellation requested.' : result.request.message + '.')
          if (container?.closest('[hidden]') && !current.aborted) {
            status.tabIndex = -1
            status.focus()
          }
        }
      } catch (error) {
        if (!current.aborted) {
          if (error.code === 'ACQUISITION_ALREADY_REVIEWED') await show(current, error.message)
          else report(error)
        }
      } finally {
        busy = false
      }
    }
  }

  return {
    show,
    clear() {
      clearInterval(transferPoll)
      refreshSequence++
      closePicker()
      editor.clear()
      section.hidden = true
      list.replaceChildren()
      errors.replaceChildren()
      transferList.replaceChildren()
      recentList.replaceChildren()
    },
  }
}
