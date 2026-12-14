import { clubControls } from './club-controls.js'

function element(tag, text, className) {
  const item = document.createElement(tag)
  if (text) item.textContent = text
  if (className) item.className = className
  return item
}

function checkpointName(value) {
  return value === 0 ? 'The beginning' : value === 100 ? 'The end' : value + '%'
}

export function clubRoom({ $, apiJson, api, jsonBody, state, toast, parseHash }) {
  const status = $('#room-status')
  const progress = $('#progress')
  const comment = $('#comment')
  const archive = $('#room-archive')
  const ballot = $('#room-ballot')
  const people = $('#room-people')
  let active

  function close() {
    active?.abort()
    active = null
    for (const id of ['room-management', 'room-history', 'room-actions', 'meeting', 'posts'])
      $('#' + id).replaceChildren()
    for (const id of ['pick-title', 'room-name', 'room-status', 'comment-label', 'read-stage'])
      $('#' + id).textContent = ''
    $('#pick-title').removeAttribute('href')
    $('#current-room').removeAttribute('href')
    $('#discussion').hidden = ballot.hidden = archive.hidden = true
    people.hidden = true
    people.open = ballot.open = archive.open = false
    archive.ontoggle = null
    progress.onchange = $('#post').onsubmit = $('#room-finish').onclick = $('#room-refresh').onclick = null
    comment.value = ''
    progress.value = '0'
  }

  async function open(route, draft) {
    close()
    active = new AbortController()
    const { signal } = active
    const user = state.user
    const base = '/clubs/' + route.id
    const href = '#/club/' + route.id
    const stale = () => {
      const current = parseHash()
      return signal.aborted || user !== state.user || current.view !== 'club' ||
        current.id !== route.id || current.archive !== route.archive
    }
    const get = path => apiJson(path, { signal })
    let room, pick, saving = false
    function reload() {
      if (stale()) return
      return open(route, { pickId: pick?.id, progress: pick?.progress, text: comment.value, ballot: ballot.open, people: people.open })
    }

    $('#room-refresh').disabled = false
    $('#room-refresh').onclick = reload
    status.textContent = 'Opening club…'
    try {
      room = await get(base)
      if (stale()) return
      $('#room-name').textContent = room.name
      pick = route.archive ? await get(base + '/archive/' + route.archive) : room.current
      if (stale()) return
    } catch {
      if (stale()) return
      status.textContent = route.archive ? 'This past read is unavailable.' : 'Unable to open this club.'
      if (route.archive) {
        const back = element('a', 'Back to club', 'btn btn-ghost')
        back.href = href
        status.append(' ', back)
      }
      return
    }
    status.textContent = (room.host ? 'Host · ' : '') + room.readers + (room.readers === 1 ? ' reader' : ' readers')
    if (!pick) status.textContent += room.restricted ? ' · This title is unavailable to you.' : ' · No current read'

    async function post(action, body) {
      if (saving || stale()) return
      saving = true
      $('#room-refresh').disabled = true
      try {
        const result = await api(base + '/' + action, { method: 'POST', ...jsonBody(body), signal })
        if (stale()) return
        if (!result.ok) throw Object.assign(new Error(), { status: result.status })
        if (action === 'invite') return await result.json()
        if (action === 'leave') {
          location.hash = '#/clubs'
          return
        }
        if (action === 'discuss') comment.value = ''
        await reload()
      } finally {
        saving = false
        if (!stale()) $('#room-refresh').disabled = false
      }
    }

    function bind(button, action, message = 'Could not save this change. Refresh and try again.') {
      button.onclick = async () => {
        if (stale() || button.disabled || saving) return
        button.disabled = true
        try {
          await action()
        } catch (error) {
          if (!stale()) toast(error.status === 409 ? 'The club has changed. Refresh to see the latest details.' : message)
        } finally {
          if (!stale()) button.disabled = false
        }
      }
      return button
    }

    function button(label, action, message) {
      const control = element('button', label, 'btn btn-ghost btn-small')
      control.type = 'button'
      return bind(control, action, message)
    }

    function pages(container, initial, path, render, older) {
      const previous = []
      let page = initial
      const show = () => {
        container.replaceChildren()
        render(page, container)
        const nav = element('div', '', 'room-nav')
        if (previous.length) nav.append(button('Newer', async () => {
          const before = previous.at(-1)
          const next = await get(path + before)
          if (stale()) return
          page = { ...next, before }
          previous.pop()
          show()
        }, 'Could not load the newer entries.'))
        if (page.next) nav.append(button(older, async () => {
          const next = await get(path + page.next)
          if (stale()) return
          previous.push(page.before || Number.MAX_SAFE_INTEGER)
          page = { ...next, before: page.next }
          show()
        }, 'Could not load the older entries.'))
        if (nav.childElementCount) container.append(nav)
      }
      show()
    }

    function history() {
      const list = $('#room-history')
      archive.hidden = false
      archive.ontoggle = async () => {
        if (stale() || !archive.open || list.childNodes.length) return
        list.textContent = 'Loading past reads…'
        try {
          const first = await get(base + '/archive')
          if (stale()) return
          pages(list, first, base + '/archive?before=', ({ picks, next }, box) => {
            if (!picks.length) box.textContent = next ? 'No accessible reads on this page.' : 'No past reads available.'
            for (const item of picks) {
              const link = element('a', item.title, 'pick')
              link.href = href + '/archive/' + item.id
              link.append(element('span', 'Finished ' + new Date(item.closedAt).toLocaleDateString()))
              box.append(link)
            }
          }, 'Older reads')
        } catch {
          if (stale()) return
          list.replaceChildren()
          archive.open = false
          toast('Unable to open past reads. Try again.')
        }
      }
    }

    function nominations() {
      ballot.hidden = false
      ballot.open = draft && draft.pickId === pick?.id ? draft.ballot : !room.current && !room.restricted
      const panel = $('#room-actions')
      const search = element('input')
      search.type = 'search'
      search.placeholder = 'Find a book to nominate'
      search.setAttribute('aria-label', search.placeholder)
      const results = element('div')
      const find = button('Search', async () => {
        const query = search.value.trim()
        if (!query) return
        results.textContent = ''
        const hits = await get('/books/search?limit=10&q=' + encodeURIComponent(query))
        if (stale() || query !== search.value.trim()) return
        if (!hits.length) results.textContent = 'No matches'
        for (const hit of hits) {
          const line = element('div', '', 'room-candidate')
          line.append(element('span', hit.title), button('Nominate', () => post('nominate', { bookId: hit.id })))
          results.append(line)
        }
      }, 'Could not search the library.')
      search.oninput = () => results.replaceChildren()
      search.onkeydown = event => { if (event.key === 'Enter') find.click() }
      panel.append(search, find, results)
      const canStart = room.host && !room.current && !room.restricted
      const finish = element('input')
      if (canStart && room.ballot.length) {
        finish.type = 'date'
        finish.id = 'room-deadline'
        const label = element('label', 'Finish by (optional)')
        label.htmlFor = finish.id
        panel.append(label, finish)
      }
      for (const item of room.ballot) {
        const row = element('div', '', 'room-candidate')
        const link = element('a', item.title)
        link.href = '#/book/' + item.bookId
        row.append(link, button((item.mine ? 'Undo vote' : 'Vote') + ' · ' + item.votes,
          () => post('vote', { pickId: item.id, expectedVote: item.mine })))
        if (canStart) row.append(button('Start reading', () => {
          if (!finish.reportValidity()) return
          const finishBy = finish.value ? new Date(finish.value + 'T23:59:59').toISOString() : null
          return post('start', { pickId: item.id, expectedCurrentPickId: null, finishBy })
        }))
        panel.append(row)
      }
    }

    function conversation() {
      const container = $('#posts')
      const levels = [...new Set(pick.posts.map(entry => entry.checkpoint))].sort((a, b) => b - a)
      if (!levels.length) container.append(element('p', 'No posts through this checkpoint.', 'view-sub'))
      for (const level of levels) {
        const entries = pick.posts.filter(entry => entry.checkpoint === level)
        const next = pick.olderCheckpoints.includes(level) ? entries.at(-1).id : null
        const thread = element('section')
        container.append(element('h3', checkpointName(level)), thread)
        pages(thread, { posts: entries, next }, base + '/reads/' + pick.id + '/posts?checkpoint=' + level + '&before=',
          ({ posts }, box) => {
            if (!posts.length) box.textContent = 'No more posts.'
            for (const entry of posts) {
              const article = element('article')
              const byline = element('div', '', 'room-nav')
              byline.append(element('strong', entry.author), element('time', new Date(entry.postedAt).toLocaleString()))
              if (!route.archive && (entry.mine || room.host)) byline.append(button('Remove', () => {
                if (confirm('Remove this post from the discussion?'))
                  return post('remove-post', { pickId: pick.id, messageId: entry.id })
              }))
              article.append(byline, element('p', entry.body))
              box.append(article)
            }
          }, 'Older posts')
      }
    }

    if (!route.archive) {
      people.querySelector('summary').textContent = room.host ? 'Members and invitations' : 'Club membership'
      people.hidden = false
      people.open = draft && draft.pickId === pick?.id ? draft.people : room.host && room.readers === 1 && !pick
      clubControls({ room, management: $('#room-management'), meeting: $('#meeting'), apiJson: get, post, stale, toast })
      nominations()
    }
    history()
    if (!pick) return
    $('#discussion').hidden = false
    $('#pick-title').textContent = pick.title
    $('#pick-title').href = '#/book/' + pick.bookId
    $('#read-stage').textContent = route.archive ? 'Past read · ' + checkpointName(pick.progress) : 'Reading together'
    $('#current-room').hidden = !route.archive
    $('#current-room').href = href
    $('#post').hidden = $('.room-progress').hidden = Boolean(route.archive)
    $('#room-finish').hidden = Boolean(route.archive) || !room.host
    conversation()
    if (route.archive) return
    $('#room-finish').disabled = false
    bind($('#room-finish'), () => {
      if (confirm('Finish this read and archive its discussion?')) return post('finish', { pickId: pick.id })
    })
    if (draft?.pickId === pick.id && draft.progress === pick.progress) comment.value = draft.text
    $('#comment-label').textContent = 'Share at ' + pick.progress + '%'
    progress.value = String(pick.progress)
    const submit = $('#post button')
    submit.disabled = progress.disabled = false
    async function share(action, fields) {
      if (stale() || saving) return
      submit.disabled = progress.disabled = true
      try {
        await post(action, { pickId: pick.id, expectedProgress: pick.progress, ...fields })
      } catch {
        if (!stale()) {
          progress.value = String(pick.progress)
          toast('Unable to save. Check your connection and refresh the discussion.')
        }
      } finally {
        if (!stale()) submit.disabled = progress.disabled = false
      }
    }
    progress.onchange = () => {
      if (comment.value && !confirm('Change checkpoint and discard this draft?')) {
        progress.value = String(pick.progress)
        return
      }
      share('checkpoint', { checkpoint: Number(progress.value) })
    }
    $('#post').onsubmit = event => {
      event.preventDefault()
      if (comment.value.trim()) share('discuss', { checkpoint: pick.progress, body: comment.value.trim() })
    }
  }

  return { open, close }
}

