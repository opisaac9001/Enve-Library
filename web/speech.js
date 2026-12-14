import { mountSpeechControls } from './speech-controls.js'

export function mountSpeech(panel, {
  path, api, apiJson, jsonBody, data, signal, beforeLayout, beforeStart, readLocation, show, sectionOf,
}) {
  const { version, readingOrder } = data
  const synth = window.speechSynthesis
  const audio = new Audio()
  let open = false, state = 'ready', message = '', syncError = ''
  let saved, page, current, controller, utterance, objectURL
  let voices = [], voice = '', speed = 1
  let writes = Promise.resolve(), conflicted = false, discard = false
  const active = () => state === 'playing' || state === 'loading'
  const render = mountSpeechControls(panel, { signal, actions: {
    open() {
      beforeLayout()
      open = true
      if (saved) update('ready')
      else load()
    },
    close() {
      stop()
      open = false
      current = null
      show(null)
      update('ready')
    },
    toggle() {
      if (!saved) return load()
      if (active()) return pause()
      if (!current || state === 'ended') here()
      else play(current)
    },
    here,
    resume: () => play(saved.position),
    restart: () => play(current),
    previous: () => move(-1),
    next: () => move(1),
    change(id, rate) {
      if (!saved || state === 'loading') return
      const restart = state === 'playing' && voice !== id
      voice = id
      speed = rate
      save()
      if (restart || utterance) play(current)
      else audio.playbackRate = speed
    },
  } })

  function update(next = state, error = '') {
    state = next
    message = error
    render({
      open, state, voices, voice, speed,
      label: current ? 'Section ' + (current.section + 1) + ' · ' + (current.sentence + 1) + '/' + page.count : '',
      message: message || syncError || (saved && !voice ? 'No local voices available.' : ''),
      canPrevious: current && (current.section > 0 || current.sentence > 0),
      canNext: current && (current.section + 1 < readingOrder.length || current.sentence + 1 < page.count),
      canResume: !!saved?.position,
    })
  }

  function refreshVoices() {
    if (!saved) return
    const local = (synth?.getVoices() ?? []).filter(item => item.localService && item.voiceURI).map(item => ({
      id: 'device:' + item.voiceURI, name: item.name + ' · Device', language: item.lang, local: item,
    }))
    voices = [...local, ...saved.voices.map(item => ({ ...item, name: item.name + ' · Enve' }))]
    const lang = String(data.language || navigator.language).toLowerCase()
    voice = (voices.find(v => v.id === voice) ?? voices.find(v => v.id === saved.voice) ??
      voices.find(v => v.language.toLowerCase() === lang) ??
      voices.find(v => v.language.toLowerCase().split('-')[0] === lang.split('-')[0]) ?? voices[0])?.id ?? ''
    update(state, message)
  }

  async function load() {
    stop()
    controller = new AbortController()
    const request = controller.signal
    update('loading')
    try {
      const result = await apiJson(path, { signal: request })
      if (request.aborted) return
      if (result.version !== version) return update('error', 'Reopen this edition.')
      discard = false
      saved = result
      speed = saved.speed
      refreshVoices()
      update('ready')
    } catch {
      if (!request.aborted) update('error', 'Could not load voices.')
    }
  }

  function save(position) {
    const body = { version, voice, speed, position }
    if (position !== undefined) saved.position = position
    saved.voice = voice
    writes = writes.then(async () => {
      if (discard || conflicted || !saved) return
      try {
        const result = await apiJson(path, { method: 'PUT', keepalive: true,
          signal: AbortSignal.timeout(8000), ...jsonBody({ ...body, revision: saved.revision }) })
        saved.revision = result.revision
        syncError = ''
      } catch (error) {
        if ([401, 403, 404].includes(error.status)) {
          discard = true
          stop()
          page = current = saved = null
          show(null)
          return update('error', 'Book access changed.')
        }
        conflicted = [409, 412].includes(error.status)
        syncError = conflicted ? 'Newer position. Reopen book.' : 'Speech position not synced.'
      }
      if (!signal.aborted) update(state, message)
    })
  }

  function stop() {
    controller?.abort()
    if (utterance) {
      utterance = null
      synth.cancel()
    }
    if (objectURL) {
      audio.onended = audio.onerror = audio.onplaying = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(objectURL)
      objectURL = null
    }
  }

  function pause() {
    if (!active() || !saved) return
    stop()
    update(current ? 'paused' : 'ready')
  }

  function here() {
    if (!saved) return load()
    const anchor = readLocation()
    const section = sectionOf(anchor)
    if (section >= 0) play({ section, anchor })
    else update('error', 'Select a section to begin.')
  }

  function move(direction) {
    if (!current) return
    const sentence = current.sentence + direction
    if (sentence >= 0 && sentence < page.count)
      return play({ section: current.section, sentence, stamp: page.stamp })
    play({ section: current.section + direction, sentence: direction === 1 ? 0 : -1 })
  }

  async function play({ section, sentence = 0, stamp, anchor }) {
    stop()
    const selected = voices.find(item => item.id === voice)
    if (!selected) return update('error', 'No local voices available.')
    beforeStart()
    controller = new AbortController()
    const request = controller.signal
    const timeout = setTimeout(() => failed(), 20000)
    request.addEventListener('abort', () => clearTimeout(timeout), { once: true })
    update('loading')
    const failed = () => {
      if (request.aborted) return
      stop()
      update('error', 'Could not play. Try another voice.')
    }
    try {
      const direction = sentence < 0 ? -1 : 1
      let chunk = page
      for (let skipped = 0; ; skipped++) {
        if (section < 0 || section >= readingOrder.length) {
          stop()
          if (current && direction > 0) {
            save(null)
            show(null)
            return update('ended')
          }
          return update(current ? 'paused' : 'error', 'No more text in this direction.')
        }
        if (skipped >= 32) {
          stop()
          return update('error', 'Choose a section with text.')
        }
        if (!anchor && chunk?.section === section && chunk.stamp === stamp && chunk.items[sentence - chunk.start]) break
        chunk = await apiJson(path + '/passages', { method: 'POST', signal: request,
          ...jsonBody({ version, section, from: sentence, stamp, anchor }) })
        if (request.aborted) return
        if (chunk.count) {
          sentence = chunk.target
          break
        }
        section += direction
        anchor = stamp = undefined
      }
      page = chunk
      const { locator } = page.items[sentence - page.start]
      const position = { section, sentence, stamp: page.stamp }
      current = { ...position, locator }
      const started = () => {
        if (request.aborted || state === 'playing') return
        clearTimeout(timeout)
        show(locator)
        update('playing')
        save(position)
      }
      const ended = () => {
        if (request.aborted) return
        utterance = null
        move(1)
      }
      if (selected.local) {
        utterance = new SpeechSynthesisUtterance(locator.text.highlight)
        utterance.voice = selected.local
        utterance.lang = selected.language
        utterance.rate = speed
        utterance.onstart = started
        utterance.onend = ended
        utterance.onerror = failed
        synth.speak(utterance)
      } else {
        const response = await api(path + '/audio', { method: 'POST', signal: request,
          ...jsonBody({ version, position, voice }) })
        if (!response.ok) return failed()
        const blob = await response.blob()
        if (request.aborted) return
        objectURL = URL.createObjectURL(blob)
        audio.src = objectURL
        audio.playbackRate = speed
        audio.onplaying = started
        audio.onerror = failed
        audio.onended = ended
        await audio.play()
      }
    } catch {
      failed()
    }
  }

  synth?.addEventListener('voiceschanged', refreshVoices, { signal })
  document.addEventListener('play', pause, { capture: true, signal })
  window.addEventListener('pagehide', pause, { signal })
  signal.addEventListener('abort', stop, { once: true })
  return {
    get locator() { return open && current?.locator },
    navigate() {
      if (!open || !saved) return
      stop()
      current = null
      show(null)
      update('ready')
    },
    finish(save) {
      discard = !save
      return writes
    },
  }
}
