const SVG = 'http://www.w3.org/2000/svg'
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const STATES = {
  ready: { word: 'Ready', toggle: 'Play', icon: 'play' },
  loading: { word: 'Loading', toggle: 'Loading', icon: 'busy' },
  playing: { word: 'Speaking', toggle: 'Pause', icon: 'pause' },
  paused: { word: 'Paused', toggle: 'Resume', icon: 'play', announce: true },
  ended: { word: 'Finished', toggle: 'Play', icon: 'play', announce: true },
  error: { word: 'Stopped', toggle: 'Retry', icon: 'retry', announce: true },
}
const ICONS = {
  play: ['M6.5 4.2 16 10l-9.5 5.8z'],
  pause: ['M5.5 4h3v12h-3zm6 0h3v12h-3z'],
  previous: ['M4 4h2v12H4zm12 .2v11.6L7.5 10z'],
  next: ['M14 4h2v12h-2zM4 4.2 12.5 10 4 15.8z'],
  restart: [null, 'M4.6 11.5a5.6 5.6 0 1 0 1.5-5.4M5 3.5v3.6h3.6'],
  retry: [null, 'M4.6 11.5a5.6 5.6 0 1 0 1.5-5.4M5 3.5v3.6h3.6'],
  close: [null, 'm5.5 5.5 9 9m0-9-9 9'],
  busy: [null, 'M10 3.5a6.5 6.5 0 1 1-6.5 6.5'],
}

let mounts = 0
let languageNames

function icon(name) {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('class', 'speech-icon speech-icon-' + name)
  const [fill, stroke] = ICONS[name]
  for (const [d, className] of [[fill, 'speech-fill'], [stroke, 'speech-stroke']]) {
    if (!d) continue
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', d)
    path.setAttribute('class', className)
    svg.append(path)
  }
  return svg
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  if (tag === 'button') node.type = 'button'
  return node
}

function iconButton(name, label) {
  const node = el('button', 'speech-icon-btn')
  node.setAttribute('aria-label', label)
  node.title = label
  node.append(icon(name))
  return node
}

function languageName(tag) {
  if (!tag) return 'Other'
  try {
    languageNames ??= new Intl.DisplayNames(undefined, { type: 'language' })
    return languageNames.of(tag.replace('_', '-')) ?? tag
  } catch {
    return tag
  }
}

function nearestSpeed(value) {
  return SPEEDS.reduce((best, step) => (Math.abs(step - value) < Math.abs(best - value) ? step : best))
}

export function mountSpeechControls(panel, { signal, actions }) {
  const id = 'speech-bar-' + ++mounts
  const toolbar = panel.querySelector('.reader-toolbar')
  const status = panel.querySelector('#reader-status')

  const speak = el('button', 'btn btn-ghost btn-small speech-toggle', 'Speak')
  speak.setAttribute('aria-expanded', 'false')
  speak.setAttribute('aria-controls', id)
  toolbar.insertBefore(speak, toolbar.querySelector('#reader-marks-tools'))

  const bar = el('div', 'speech-bar')
  bar.id = id
  bar.hidden = true
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', 'Speech')

  const transport = el('div', 'speech-transport')
  const previous = iconButton('previous', 'Previous passage')
  const toggle = el('button', 'btn btn-primary btn-small speech-play')
  const toggleIcon = el('span', 'speech-play-icon')
  const words = el('span', 'speech-play-words')
  const wordNodes = new Map()
  for (const { toggle: word } of Object.values(STATES)) {
    if (!wordNodes.has(word)) wordNodes.set(word, words.appendChild(el('span', null, word)))
  }
  toggle.append(toggleIcon, words)
  const next = iconButton('next', 'Next passage')
  const restart = iconButton('restart', 'Restart passage')
  transport.append(previous, toggle, next, restart)

  const now = el('p', 'speech-now')
  now.id = id + '-now'
  const stateWord = el('span', 'speech-state')
  const label = el('span', 'speech-label')
  now.append(stateWord, ' ', label)
  toggle.setAttribute('aria-describedby', now.id)

  const start = el('div', 'speech-start')
  const here = el('button', 'btn btn-ghost btn-small', 'From here')
  here.title = 'Speak from the visible page'
  const resume = el('button', 'btn btn-ghost btn-small', 'Resume saved')
  resume.title = 'Resume speech from the saved position'
  start.append(here, resume)

  const voiceField = el('label', 'speech-field speech-voice')
  const voice = el('select')
  voiceField.append(el('span', 'speech-caption', 'Voice'), voice)

  const speedField = el('label', 'speech-field speech-speed')
  const speed = el('select')
  speed.append(...SPEEDS.map((step) => new Option(step + '×', String(step))))
  speedField.append(el('span', 'speech-caption', 'Speed'), speed)

  const close = iconButton('close', 'Stop and close speech')
  close.classList.add('speech-close')

  const live = el('span', 'visually-hidden')
  live.setAttribute('role', 'status')

  bar.append(transport, now, start, voiceField, speedField, close, live)
  status.before(bar)

  let model = { open: false, state: 'ready' }
  let iconName, voiceKey, announced, focusOnOpen = false

  const enabled = (node) => node.getAttribute('aria-disabled') !== 'true'
  const enable = (node, on) => (on ? node.removeAttribute('aria-disabled') : node.setAttribute('aria-disabled', 'true'))
  const press = (node, action) =>
    node.addEventListener('click', () => enabled(node) && action(), { signal })

  speak.addEventListener(
    'click',
    () => {
      if (model.open) return actions.close()
      focusOnOpen = true
      actions.open()
    },
    { signal },
  )
  press(previous, actions.previous)
  press(toggle, actions.toggle)
  press(next, actions.next)
  press(restart, actions.restart)
  press(here, actions.here)
  press(resume, actions.resume)
  press(close, actions.close)
  const change = () => actions.change(voice.value, Number(speed.value))
  voice.addEventListener('change', change, { signal })
  speed.addEventListener('change', change, { signal })
  bar.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || event.target.tagName === 'SELECT') return
      event.preventDefault()
      actions.close()
    },
    { signal },
  )
  signal.addEventListener(
    'abort',
    () => {
      speak.remove()
      bar.remove()
    },
    { once: true },
  )

  function fillVoices(voices) {
    const key = JSON.stringify(voices.map((entry) => [entry.id, entry.name, entry.language]))
    if (key === voiceKey) return
    voiceKey = key
    if (!voices.length) return voice.replaceChildren(new Option('Default voice', ''))
    const groups = new Map()
    for (const entry of voices) {
      const option = new Option(entry.name, entry.id)
      if (entry.language) option.lang = entry.language
      if (!groups.has(entry.language)) groups.set(entry.language, [])
      groups.get(entry.language).push(option)
    }
    if (groups.size < 2) return voice.replaceChildren(...[...groups.values()].flat())
    voice.replaceChildren(
      ...[...groups].map(([language, options]) => {
        const group = document.createElement('optgroup')
        group.label = languageName(language)
        group.append(...options)
        return group
      }),
    )
  }

  return function render(nextModel) {
    if (signal.aborted) return
    const wasOpen = model.open
    const focused = document.activeElement
    const hadFocus = bar.contains(focused)
    model = nextModel
    const { open, state, message = '' } = model
    const view = STATES[state] ?? STATES.ready

    speak.setAttribute('aria-expanded', String(open))
    bar.hidden = !open
    bar.dataset.state = state
    bar.toggleAttribute('data-error', Boolean(message))

    if (iconName !== view.icon) {
      iconName = view.icon
      toggleIcon.replaceChildren(icon(view.icon))
    }
    for (const [word, node] of wordNodes) node.toggleAttribute('data-active', word === view.toggle)
    toggle.setAttribute('aria-busy', String(state === 'loading'))

    const busy = state === 'loading'
    const active = state === 'playing' || state === 'paused'
    speed.disabled = busy
    enable(toggle, !busy)
    enable(previous, !busy && model.canPrevious)
    enable(next, !busy && model.canNext)
    enable(restart, active)
    enable(here, !busy)
    resume.hidden = !(model.canResume && state === 'ready')

    stateWord.textContent = view.word
    label.textContent = message || model.label || ''
    now.title = label.textContent

    fillVoices(model.voices ?? [])
    voice.disabled = busy || !model.voices.length
    if (voice.value !== model.voice) voice.value = model.voice ?? ''
    const step = String(nearestSpeed(model.speed ?? 1))
    if (speed.value !== step) speed.value = step

    const announcement = open && view.announce ? [view.word, message].filter(Boolean).join('. ') : ''
    if (announcement !== announced) {
      announced = announcement
      live.textContent = announcement
    }

    if (open && !wasOpen && focusOnOpen) toggle.focus()
    else if (!open && wasOpen && hadFocus) speak.focus()
    else if (focused === resume && resume.hidden) toggle.focus()
    focusOnOpen = false
  }
}
