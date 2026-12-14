import { control, labelled, size } from './acquisition-controls.js'

const trackLimit = 500
const trackBytes = 6 * 1024 ** 3

function paragraph(className, text = '') {
  const node = document.createElement('p')
  node.className = className
  node.textContent = text
  return node
}

function checkbox() {
  const input = document.createElement('input')
  input.type = 'checkbox'
  return input
}

export function trackAssembly(id, say, stepped) {
  const tracks = new Map()
  let natural = [], selected = new Set(), order = [], picked, confirmed = false

  const place = (track) => [track.archive && 'ZIP archive · ' + track.archive, track.folder || (!track.archive && 'Download folder')]
    .filter(Boolean).join(' / ')
  const weigh = keys => [...keys].reduce((sum, key) => sum + tracks.get(key).bytes, 0)
  const plural = (count) => count + (count === 1 ? ' track' : ' tracks')
  const downloadOrder = () => natural.filter((key) => selected.has(key))
  const custom = () => downloadOrder().some((key, pos) => order[pos] !== key)

  const selectHeading = paragraph('track-heading', 'Step 1 of 2 · Select tracks')
  selectHeading.id = id + '-select-heading'
  const tally = paragraph('track-tally')
  tally.setAttribute('aria-live', 'polite')
  const folders = document.createElement('div')
  folders.className = 'track-folders'
  const bulk = document.createElement('div')
  bulk.className = 'dialog-actions'
  bulk.append(control('Select all', () => selectAll(true), 'ghost'), control('Select none', () => selectAll(false), 'ghost'))
  const choosing = document.createElement('div')
  choosing.className = 'track-step'
  choosing.setAttribute('role', 'group')
  choosing.setAttribute('aria-labelledby', selectHeading.id)
  choosing.append(selectHeading, paragraph('track-hint', 'Choose the recordings for this book across folders and discs.'), bulk, tally, folders)

  const orderHeading = paragraph('track-heading', 'Step 2 of 2 · Name and order')
  orderHeading.id = id + '-order-heading'
  const title = document.createElement('input')
  title.id = id + '-title'
  title.maxLength = 200
  title.autocomplete = 'off'
  title.setAttribute('aria-required', 'true')
  const titleError = paragraph('track-error')
  titleError.id = id + '-title-error'
  title.setAttribute('aria-describedby', titleError.id)
  const facts = paragraph('track-facts')
  const hint = paragraph('track-hint', 'Select a track, then move it with the buttons or Alt+Up and Alt+Down.')
  hint.id = id + '-order-hint'
  const pickedText = paragraph('track-picked')
  const first = control('To first', () => step(first, 0), 'ghost')
  const up = control('Move up', () => step(up, position() - 1), 'ghost')
  const down = control('Move down', () => step(down, position() + 1), 'ghost')
  const last = control('To last', () => step(last, order.length - 1), 'ghost')
  const buttons = document.createElement('div')
  buttons.className = 'dialog-actions'
  buttons.append(first, up, down, last)
  const mover = document.createElement('div')
  mover.className = 'track-move'
  mover.setAttribute('role', 'group')
  mover.setAttribute('aria-label', 'Move the selected track')
  const jump = document.createElement('div')
  jump.className = 'dialog-actions track-jump'
  const target = document.createElement('input')
  target.id = id + '-position'
  target.inputMode = 'numeric'
  target.maxLength = 3
  target.placeholder = '1'
  const go = control('Go to', () => jumpTo(false), 'ghost')
  const moveHere = control('Move here', () => jumpTo(true), 'ghost')
  jump.append(labelled('Position', target), target, go, moveHere)
  mover.append(pickedText, buttons, jump)
  target.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      jumpTo(false)
    }
  })
  const rows = document.createElement('ol')
  rows.className = 'track-order'
  rows.setAttribute('aria-label', 'Playback order')
  rows.setAttribute('aria-describedby', hint.id)
  const restore = control('Restore download order', () => {
    order = downloadOrder()
    draw()
    reveal(Math.max(0, position()), true)
    changed('Restored the download order.')
  }, 'ghost')
  const confirm = checkbox()
  confirm.id = id + '-confirm'
  const confirmLabel = document.createElement('label')
  confirmLabel.className = 'track-confirm'
  confirmLabel.htmlFor = confirm.id
  const confirmText = document.createElement('span')
  confirmLabel.append(confirm, confirmText)
  const footer = document.createElement('div')
  footer.className = 'track-order-footer'
  footer.append(restore, confirmLabel)
  const reviewing = document.createElement('div')
  reviewing.className = 'track-step'
  reviewing.hidden = true
  reviewing.setAttribute('role', 'group')
  reviewing.setAttribute('aria-labelledby', orderHeading.id)
  reviewing.append(orderHeading, labelled('Audiobook title', title), title, titleError, facts, hint, mover, rows, footer)

  const panel = document.createElement('div')
  panel.className = 'track-assembly'
  panel.hidden = true
  panel.append(choosing, reviewing)

  function renderFolders() {
    const sets = new Map()
    for (const [key, track] of tracks) {
      const where = place(track)
      if (!sets.has(where)) sets.set(where, [])
      sets.get(where).push(key)
    }
    folders.replaceChildren(...[...sets].map(([where, keys]) => {
      const set = document.createElement('fieldset')
      set.className = tracks.get(keys[0]).archive ? 'file-group file-group-archive' : 'file-group'
      const legend = document.createElement('legend')
      const all = checkbox()
      all.dataset.group = ''
      const heading = document.createElement('label')
      heading.className = 'track-folder'
      heading.append(all, where + ' · ' + plural(keys.length))
      legend.append(heading)
      set.append(legend, ...keys.map((key) => {
        const track = tracks.get(key)
        const option = document.createElement('label')
        option.className = 'file-choice'
        const input = checkbox()
        input.dataset.track = key
        input.checked = selected.has(key)
        const text = document.createElement('span')
        const name = document.createElement('strong')
        name.textContent = track.name
        const meta = document.createElement('small')
        meta.textContent = [track.format?.toUpperCase(), size(track.bytes)].filter(Boolean).join(' · ')
        text.append(name, meta)
        option.append(input, text)
        return option
      }))
      return set
    }))
    syncFolders()
  }

  function syncFolders() {
    for (const set of folders.children) {
      const boxes = [...set.querySelectorAll('[data-track]')]
      const on = boxes.filter((box) => box.checked).length
      const all = set.querySelector('[data-group]')
      all.checked = on === boxes.length
      all.indeterminate = on > 0 && on < boxes.length
    }
    const bytes = weigh(selected)
    const over = selected.size > trackLimit || bytes > trackBytes
    tally.textContent = (selected.size ? selected.size + ' of ' + plural(tracks.size) + ' selected · ' + size(bytes)
      : 'No tracks selected · ' + tracks.size + ' available')
      + (selected.size > trackLimit ? ' · Over the ' + trackLimit + '-track limit' : '')
      + (bytes > trackBytes ? ' · Over the 6 GiB limit' : '')
    tally.classList.toggle('is-over', over)
  }

  function selectAll(on) {
    selected = on ? new Set(tracks.keys()) : new Set()
    for (const box of folders.querySelectorAll('[data-track]')) box.checked = on
    say('')
    syncFolders()
  }

  folders.addEventListener('change', ({ target }) => {
    const boxes = 'group' in target.dataset ? target.closest('fieldset').querySelectorAll('[data-track]') : [target]
    for (const box of boxes) {
      box.checked = target.checked
      if (box.checked) selected.add(box.dataset.track)
      else selected.delete(box.dataset.track)
    }
    say('')
    syncFolders()
  })

  function showStep(review) {
    choosing.hidden = review
    reviewing.hidden = !review
    stepped()
  }

  function next() {
    const bytes = weigh(selected)
    const problem = selected.size < 2 ? 'Select at least 2 tracks to combine.'
      : selected.size > trackLimit ? 'Select ' + trackLimit + ' tracks or fewer. ' + selected.size + ' are selected.'
      : bytes > trackBytes ? 'Select 6 GiB or less. The selected tracks total ' + size(bytes) + '.'
      : ''
    if (problem) {
      say(problem)
      return (folders.querySelector('[data-track]:checked') ?? folders.querySelector('input'))?.focus()
    }
    const previous = order.join('\n')
    const kept = order.filter((key) => selected.has(key))
    const keptSet = new Set(kept)
    const reordered = kept.length > 1 && natural.filter((key) => keptSet.has(key)).some((key, pos) => kept[pos] !== key)
    const added = downloadOrder().filter((key) => !keptSet.has(key))
    order = reordered ? [...kept, ...added] : downloadOrder()
    if (order.join('\n') !== previous) confirmed = false
    if (!order.includes(picked)) picked = undefined
    draw()
    showStep(true)
    say(reordered && added.length ? 'Your order was kept. ' + plural(added.length) + ' added at the end.' : '')
    title.focus()
  }

  function back() {
    showStep(false)
    say('')
    const firstSelected = folders.querySelector('[data-track]:checked')
    ;(firstSelected ?? folders.querySelector('input'))?.focus()
  }

  const position = () => order.indexOf(picked)
  const rowAt = (pos) => rows.children[pos]?.firstElementChild

  function sync() {
    const pos = position()
    const bytes = weigh(order)
    const sources = new Set(order.map((key) => place(tracks.get(key)))).size
    facts.textContent = [plural(order.length), size(bytes), sources > 1 && 'from ' + sources + ' folders'].filter(Boolean).join(' · ')
    pickedText.textContent = pos < 0 ? 'No track selected.'
      : 'Track ' + (pos + 1) + ' of ' + order.length + ' · ' + tracks.get(picked).name
    first.disabled = up.disabled = pos <= 0
    down.disabled = last.disabled = pos < 0 || pos === order.length - 1
    jump.hidden = order.length <= 5
    moveHere.disabled = pos < 0
    restore.disabled = !custom()
    confirm.checked = confirmed
    confirmText.textContent = 'The order of these ' + plural(order.length) + ' is correct'
  }

  function draw() {
    const focusable = order.includes(picked) ? picked : order[0]
    const was = new Map(downloadOrder().map((key, pos) => [key, pos]))
    const sources = new Set(order.map((key) => place(tracks.get(key)))).size
    rows.replaceChildren(...order.map((key, pos) => {
      const track = tracks.get(key)
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'track-row'
      row.dataset.pos = pos
      row.tabIndex = key === focusable ? 0 : -1
      row.setAttribute('aria-pressed', String(key === picked))
      const number = document.createElement('span')
      number.className = 'track-pos'
      number.textContent = pos + 1
      const name = document.createElement('span')
      name.textContent = track.name
      const meta = document.createElement('span')
      meta.className = 'track-meta'
      meta.textContent = [sources > 1 && place(track), size(track.bytes), was.get(key) !== pos && 'was ' + (was.get(key) + 1)]
        .filter(Boolean).join(' · ')
      row.append(number, name, meta)
      const entry = document.createElement('li')
      entry.append(row)
      return entry
    }))
    sync()
  }

  function select(pos) {
    picked = order[pos]
    for (const row of rows.querySelectorAll('.track-row')) {
      const on = Number(row.dataset.pos) === pos
      row.setAttribute('aria-pressed', String(on))
      row.tabIndex = on ? 0 : -1
    }
    sync()
  }

  function reveal(pos, focus) {
    const row = rowAt(pos)
    row.scrollIntoView({ block: 'nearest' })
    if (focus) row.focus()
  }

  function changed(text) {
    const was = confirmed
    confirmed = false
    sync()
    say(text + (was ? ' Confirm the order again before creating the audiobook.' : ''))
  }

  function move(to, focus) {
    const from = position()
    if (from < 0) return
    if (from === to) return reveal(to, focus)
    order.splice(to, 0, order.splice(from, 1)[0])
    draw()
    reveal(to, focus)
    changed('Moved ' + tracks.get(picked).name + ' to position ' + (to + 1) + ' of ' + order.length + '.')
  }

  function jumpTo(moving) {
    const pos = Number(target.value) - 1
    if (!/^\d+$/.test(target.value) || pos < 0 || pos >= order.length) {
      say('Enter a position from 1 to ' + order.length + '.')
      target.select()
      return
    }
    if (moving) move(pos, true)
    else {
      select(pos)
      reveal(pos, true)
    }
  }

  function step(button, to) {
    move(to, false)
    if (button.disabled) rowAt(position()).focus()
  }

  rows.addEventListener('click', (event) => {
    const row = event.target.closest('.track-row')
    if (row) select(Number(row.dataset.pos))
  })
  rows.addEventListener('keydown', (event) => {
    const row = event.target.closest('.track-row')
    const pos = Number(row?.dataset.pos)
    const index = { ArrowUp: pos - 1, ArrowDown: pos + 1, Home: 0, End: order.length - 1 }[event.key]
    if (!row || index === undefined || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    const to = Math.max(0, Math.min(order.length - 1, index))
    if (event.altKey) {
      select(pos)
      return move(to, true)
    }
    select(to)
    reveal(to, true)
  })
  confirm.addEventListener('change', () => {
    confirmed = confirm.checked
    say(confirmed ? 'Track order confirmed.' : 'Confirm the track order before creating the audiobook.')
  })
  title.addEventListener('input', () => {
    titleError.textContent = ''
    title.removeAttribute('aria-invalid')
  })

  return {
    panel,
    next,
    back,
    sync,
    reviewing: () => !reviewing.hidden,
    focusTarget: () => reviewing.hidden ? folders.querySelector('input') : title,
    bytes: () => weigh(order),
    keep: () => ({ order: [...order], title: title.value }),
    load(list, name, keep) {
      tracks.clear()
      for (const track of list) tracks.set(String(track.id), track)
      natural = [...tracks.keys()]
      order = keep?.order.filter((key) => tracks.has(key)) ?? []
      selected = new Set(order)
      picked = undefined
      confirmed = false
      title.value = keep?.title ?? name.slice(0, title.maxLength)
      titleError.textContent = ''
      title.removeAttribute('aria-invalid')
      renderFolders()
      const intact = !!keep && order.length === keep.order.length && order.length >= 2
      if (intact) draw()
      choosing.hidden = intact
      reviewing.hidden = !intact
      return keep && !intact ? 'Some selected tracks are no longer in the download. Check the selection again.' : ''
    },
    body() {
      const name = title.value.trim()
      const problem = !name ? 'Enter a title for the audiobook.' : ''
      titleError.textContent = problem
      if (problem) {
        title.setAttribute('aria-invalid', 'true')
        say(problem)
        return title.focus()
      }
      if (!confirmed) {
        say('Check the track order, then confirm it before creating the audiobook.')
        confirm.scrollIntoView({ block: 'nearest' })
        return confirm.focus()
      }
      return { trackIds: order.map((key) => tracks.get(key).id), title: name }
    },
  }
}
