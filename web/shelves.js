import { clubLists } from './club-lists.js'
import { highlights, notebookRoute, notebookSwitch } from './highlights.js'

export function shelves({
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
  renderSmartDrawer,
  listening,
  shows,
}) {
  let revision = 0
  const highlightList = highlights({ api, apiJson, jsonBody, state, toast })
  const readingLists = clubLists({ apiJson, jsonBody, state })
  const titles = { queue: 'Up next', listen: 'Listen', notebook: 'Notebook', clubs: 'Book Clubs' }
  const mutate = async (path, method, data) => {
    const response = await api(path, { method, ...(data && jsonBody(data)) })
    if (!response.ok) throw new Error('Save failed')
    return response
  }

  async function editNote(id, title) {
    const form = $('#note-form'),
      editor = $('#note-editor')
    const user = state.user
    try {
      const saved = await apiJson('/books/' + id + '/personal-note')
      if (user !== state.user) return
      $('#note-value').value = saved.note ?? ''
      $('#note-title').textContent = title
      $('#note-error').textContent = ''
      editor.showModal()
      $('#note-value').focus()
      form.onsubmit = async (event) => {
        event.preventDefault()
        $('#note-save').disabled = true
        try {
          const note = $('#note-value').value.trim() || null
          const response = await api('/books/' + id + '/personal-note', {
            method: 'PATCH',
            ...jsonBody({ note, revision: saved.revision }),
          })
          if (!response.ok) {
            $('#note-error').textContent =
              response.status === 409
                ? 'This note changed on another device. Copy your draft and reopen the note.'
                : 'Could not save the note.'
            return
          }
          editor.close()
          if (parseHash().section === 'notebook') showShelf('notebook')
          toast(note ? 'Note saved' : 'Note cleared')
        } catch {
          $('#note-error').textContent = 'Could not reach the library.'
        } finally {
          $('#note-save').disabled = false
        }
      }
    } catch {
      toast('Could not load your note.')
    }
  }
  $('#note-cancel').onclick = () => $('#note-editor').close()

  function button(label, run) {
    const el = document.createElement('button')
    el.className = 'btn btn-ghost btn-small'
    el.textContent = label
    if (run)
      el.onclick = async () => {
        el.disabled = true
        try {
          await run()
        } catch {
          toast('Could not complete the request. Try again.')
        } finally {
          el.disabled = false
        }
      }
    return el
  }
  function link(label, href) {
    const el = document.createElement('a')
    el.href = href
    el.textContent = label
    return el
  }
  async function showShelf(section, offset = 0) {
    const seq = ++revision,
      user = state.user
    const body = $('#extra-body')
    $('#extra-heading').textContent = titles[section]
    body.replaceChildren()
    const stale = () => user !== state.user || parseHash().section !== section || seq !== revision
    if (section === 'listen' && parseHash().podcasts) {
      $('#extra-heading').textContent = 'Podcasts'
      if (user.canUsePodcasts) return shows.open(body)
      body.textContent = 'Podcasts require download permission.'
      return
    }
    if (section === 'listen' && parseHash().history) {
      $('#extra-heading').textContent = 'Listening history'
      return listening.render(body, () => stale() || !parseHash().history)
    }
    const notebook = section === 'notebook' ? notebookRoute() : null
    const lead = section === 'notebook' ? [notebookSwitch(Boolean(notebook))] : []
    body.append(...lead)
    if (notebook) return highlightList.render(body, stale, notebook.trash)
    try {
      if (section === 'clubs') {
        const [list, agenda] = await Promise.all([apiJson('/clubs'), apiJson('/clubs/agenda')])
        if (stale()) return
        const form = document.createElement('form')
        const field = document.createElement('input')
        field.required = true
        field.maxLength = 100
        field.placeholder = 'Club name or invitation code'
        field.setAttribute('aria-label', field.placeholder)
        const create = button('Create club')
        const join = button('Join')
        form.append(field, create, join)
        form.onsubmit = async (event) => {
          event.preventDefault()
          if (create.disabled) return
          create.disabled = join.disabled = true
          const invite = event.submitter === join
          try {
            const entry = await apiJson(invite ? '/clubs/join' : '/clubs', {
              method: 'POST',
              ...jsonBody(invite ? { code: field.value } : { name: field.value }),
            })
            if (!stale()) location.hash = '#/club/' + entry.id
          } catch {
            if (!stale()) toast(invite ? 'Check your invitation code.' : 'Could not create the club.')
          } finally {
            create.disabled = join.disabled = false
          }
        }
        body.append(form)
        const reads = new Map(agenda.map(read => [read.clubId, read]))
        const scheduled = agenda.filter(read => read.startsAt || read.finishBy)
        if (scheduled.length) {
          const heading = document.createElement('h3')
          heading.textContent = 'Agenda'
          body.append(heading)
          const events = scheduled.flatMap(read => {
            const club = list.find(item => item.id === read.clubId)
            if (!club) return []
            const events = []
            if (read.startsAt) events.push({ date: read.startsAt, label: 'Meeting · ' + read.checkpoint + '%' })
            if (read.finishBy) events.push({ date: read.finishBy, label: 'Finish by' })
            return events.map(event => ({ ...event, club, title: read.title }))
          })
          for (const event of events.sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) {
            const row = link(event.label + ' · ' + new Date(event.date).toLocaleString(), '#/club/' + event.club.id)
            row.className = 'room-event'
            const title = document.createElement('strong')
            title.textContent = event.title + ' · ' + event.club.name
            row.append(title)
            body.append(row)
          }
        }
        const heading = document.createElement('h3')
        heading.textContent = list.length ? 'My clubs' : 'Create a club or join with a club invitation.'
        body.append(heading)
        for (const club of list) {
          const row = link(club.name + (club.host ? ' · Host' : ''), '#/club/' + club.id)
          row.className = 'pick'
          const read = reads.get(club.id)
          if (read) {
            const title = document.createElement('strong')
            title.textContent = read.title
            row.append(title)
          }
          body.append(row)
        }
        const tools = readingLists.panel(list, stale)
        if (tools) body.append(tools)
        return
      }
      if (section === 'listen') {
        const history = link('Listening history', '#/listen/history')
        history.className = 'btn btn-small btn-ghost'
        const actions = document.createElement('div')
        actions.className = 'listen-actions'
        actions.append(history)
        if (user.canUsePodcasts) {
          const podcasts = link('Podcasts', '#/listen/podcasts')
          podcasts.className = 'btn btn-small btn-ghost'
          actions.append(podcasts)
        }
        lead.push(actions)
        const [week, hearth, recent] = await Promise.all([
          apiJson('/enve/listening-week?timeZone=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)),
          apiJson('/enve/hearth'),
          apiJson('/books/query', {
            method: 'POST',
            ...jsonBody({ groupEditions: true, pagination: { page: 0, size: 18 }, format: 'AUDIOBOOK' }),
          }),
        ])
        if (stale()) return
        const books = hearth.currentlyReading.books.filter(
          (b) => b.audioPosition && !b.audioPosition.completed,
        )
        const top = document.createElement('div')
        top.className = 'listening'
        if (books.length) top.append(buildHearthCard(books[0], true))
        const panel = document.createElement('section')
        panel.className = 'week'
        const label = document.createElement('small')
        label.textContent = 'Last seven days'
        const total = week.days.reduce((n, d) => n + d.seconds, 0)
        const heading = document.createElement('h3')
        heading.textContent = Math.floor(total / 3600) + 'h ' + Math.floor((total % 3600) / 60) + 'm'
        const chart = document.createElement('div')
        chart.className = 'bars'
        const peak = Math.max(1, ...week.days.map((d) => d.seconds))
        for (const item of week.days) {
          const bar = document.createElement('span')
          const fill = document.createElement('i')
          fill.style.height = (item.seconds / peak) * 100 + '%'
          const day = new Date(item.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short' })
          bar.title = day + ' · ' + Math.floor(item.seconds / 60) + ' min'
          bar.append(fill, day)
          chart.append(bar)
        }
        panel.append(label, heading, chart, actions)
        top.append(panel)
        body.append(top)
        for (const book of books.slice(1)) body.append(buildHearthCard(book, true))
        const title = document.createElement('h3')
        title.textContent = recent.items.length ? 'Recently added' : 'No audiobooks yet'
        const grid = document.createElement('div')
        grid.className = 'card-grid'
        grid.append(...recent.items.map(buildBookCard))
        body.append(title, grid)
        return
      }
      const result = await apiJson('/enve/' + section + '?offset=' + offset)
      if (stale()) return
      if (!result.books.length)
        body.append(
          section === 'queue'
            ? 'Add a book from its details to read it next.'
            : 'Select My notebook on a book to write your first note.',
        )
      for (const [i, book] of result.books.entries()) {
        const row = document.createElement('article')
        row.className = 'saved-row'
        row.append(link(book.title, '#/book/' + book.id))
        if (section === 'notebook') {
          const note = document.createElement('p')
          note.textContent = book.note
          row.append(
            note,
            button('Edit note', () => editNote(book.id, book.title)),
          )
        } else {
          const path = '/enve/queue/' + book.id
          const update = async (order) => {
            if (order) await mutate(path + '/order', 'PUT', { beforeBookId: result.books[i - 1].id })
            else await mutate(path, 'DELETE')
            if (!stale()) showShelf('queue')
          }
          if (i) row.append(button('Move up', () => update(true)))
          row.append(button('Remove', () => update(false)))
        }
        body.append(row)
      }
      if (offset) body.append(button('Previous', () => showShelf(section, offset - 50)))
      if (result.hasMore) body.append(button('Next', () => showShelf(section, offset + 50)))
    } catch {
      if (!stale()) body.replaceChildren(...lead, 'Could not load this shelf. Please try again.')
    }
  }
  async function openMenu() {
    $('#drawer').showModal()
    renderSmartDrawer()
    const folders = $('#folders')
    folders.replaceChildren()
    try {
      const libraries = await apiJson('/libraries')
      for (const folder of [{ id: '', name: 'All books' }, ...libraries]) {
        const anchor = link(folder.name, '#/library/' + folder.id)
        anchor.onclick = () => $('#drawer').close()
        folders.append(anchor)
      }
    } catch {
      folders.textContent = 'Unable to load your libraries.'
    }
  }
  $('#libraries').onclick = $('#menu').onclick = openMenu
  $('#find').onclick = () => {
    location.hash = '#/library'
    requestAnimationFrame(() => $('#library-search').focus())
  }
  $('#home-search').onsubmit = (event) => {
    event.preventDefault()
    state.library.query = $('#home-search input').value.trim()
    $('#library-search').value = state.library.query
    state.library.page = 0
    state.library.format = ''
    location.hash = '#/library'
  }
  $('#formats').onclick = (event) => {
    if (!event.target.matches('button')) return
    state.library.page = 0
    state.library.format = event.target.value
    loadLibrary()
  }
  const root = document.documentElement
  root.dataset.theme = localStorage.getItem('enve-theme') || 'dark'
  $('#theme').onclick = () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'paper' : 'dark'
    localStorage.setItem('enve-theme', root.dataset.theme)
  }
  const shelf = $('#new-books')
  shelf.onscroll = syncShelfButtons
  window.addEventListener('resize', syncShelfButtons)
  for (const [name, sign] of [
    ['prev', -1],
    ['next', 1],
  ]) {
    $('#recent-' + name).onclick = () =>
      shelf.scrollBy({ left: sign * shelf.clientWidth, behavior: 'smooth' })
  }
  return { showShelf, mutate, editNote }
}
