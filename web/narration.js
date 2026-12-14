const smilNamespace = 'http://www.w3.org/ns/SMIL'
const limits = {
  documents: 5000,
  audioResources: 10000,
  documentBytes: 8 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
  documentCues: 60000,
  cues: 300000,
  seconds: 360000,
  fragment: 1024,
  concurrency: 4,
}
const idPattern = /^[\p{L}_][\p{L}\p{M}\p{N}_.\-·]{0,255}$/u

export function parseClock(value) {
  if (typeof value !== 'string') return NaN
  const text = value.trim()
  let seconds = NaN
  let match = /^(\d{1,3}):([0-5]\d):([0-5]\d(?:\.\d{1,9})?)$/.exec(text)
  if (match) seconds = +match[1] * 3600 + +match[2] * 60 + +match[3]
  else if ((match = /^([0-5]\d):([0-5]\d(?:\.\d{1,9})?)$/.exec(text)))
    seconds = +match[1] * 60 + +match[2]
  else if ((match = /^(\d{1,9}(?:\.\d{1,9})?)(h|min|s|ms)?$/.exec(text)))
    seconds = +match[1] * { h: 3600, min: 60, s: 1, ms: 0.001 }[match[2] ?? 's']
  return Number.isFinite(seconds) && seconds <= limits.seconds ? seconds : NaN
}

function segments(path) {
  if (typeof path !== 'string' || !path || path.length > 4096 || /[\\?#\0-\x1f]/.test(path)) return null
  try {
    const parts = path.split('/').map((raw) => {
      const part = decodeURIComponent(raw)
      if (part.includes('/') || (part !== raw && (part === '.' || part === '..'))) throw new Error()
      return part
    })
    return parts
  } catch {
    return null
  }
}

function join(parts) {
  if (!parts.length || parts.some((part) => !part || part === '.' || part === '..' || part.includes('/')))
    return null
  return parts.map(encodeURIComponent).join('/')
}

export function canonicalPath(href) {
  if (typeof href !== 'string' || href.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(href)) return null
  const parts = segments(href)
  return parts && join(parts)
}

export function resolveArchivePath(from, reference) {
  if (typeof reference !== 'string' || /^[a-z][a-z\d+.-]*:/i.test(reference) || reference.startsWith('/'))
    return null
  const hash = reference.indexOf('#')
  const path = hash < 0 ? reference : reference.slice(0, hash)
  const directory = segments(from)
  const relative = segments(path)
  if (!directory || !relative) return null
  const parts = directory.slice(0, -1)
  for (const part of relative) {
    if (part === '.' || part === '') continue
    if (part !== '..') parts.push(part)
    else if (!parts.pop()) return null
  }
  const href = join(parts)
  if (!href) return null
  if (hash < 0) return { href, fragment: null }
  const fragment = parseFragment(reference.slice(hash + 1))
  return fragment ? { href, fragment } : null
}

export function parseFragment(value) {
  try {
    const id = decodeURIComponent(value)
    return idPattern.test(id) ? id : null
  } catch {
    return null
  }
}

export function buildTimeline(documents, chapters) {
  const order = [...chapters.keys()]
  const sections = new Map(order.map((href, index) => [href, index]))
  const sorted = documents
    .filter((pars) => pars.length)
    .map((pars, position) => ({ pars, position, section: sections.get(pars[0].href) }))
    .sort((a, b) => a.section - b.section || a.position - b.position)
  const cues = []
  const fragments = new Map()
  const byChapter = new Map()
  let spoken = 0
  for (const { pars } of sorted)
    for (const par of pars) {
      const sectionIndex = sections.get(par.href)
      const cue = Object.freeze({ ...par, index: cues.length, sectionIndex, spokenStart: spoken })
      spoken += cue.end - cue.begin
      cues.push(cue)
      const key = cue.href + '#' + cue.fragment
      if (!fragments.has(key)) fragments.set(key, cue.index)
      if (!byChapter.has(cue.href)) byChapter.set(cue.href, [])
      byChapter.get(cue.href).push(cue.index)
    }
  return { cues, fragments, byChapter, order, total: spoken }
}

function cueAtSpoken(timeline, seconds) {
  const { cues } = timeline
  let low = 0
  let high = cues.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (cues[middle].spokenStart <= seconds) low = middle
    else high = middle - 1
  }
  const cue = cues[low]
  return { index: low, offset: Math.min(Math.max(0, seconds - cue.spokenStart), cue.end - cue.begin) }
}

export function restoreNarration(timeline, saved) {
  if (!timeline.cues.length || !saved || typeof saved !== 'object') return null
  const { seconds, fragment, sectionIndex, percentage } = saved
  if (typeof fragment === 'string' && fragment.length <= limits.fragment) {
    const hash = fragment.lastIndexOf('#')
    const id = parseFragment(fragment.slice(hash + 1))
    const href =
      hash > 0
        ? canonicalPath(fragment.slice(0, hash))
        : Number.isInteger(sectionIndex)
          ? timeline.order[sectionIndex]
          : null
    let index = id && href ? timeline.fragments.get(href + '#' + id) : undefined
    if (index === undefined && id && hash <= 0 && !href)
      index = timeline.cues.findIndex((cue) => cue.fragment === id)
    if (index !== undefined && index >= 0) {
      const cue = timeline.cues[index]
      const duration = cue.end - cue.begin
      let offset = 0
      if (Number.isFinite(seconds)) {
        if (seconds >= cue.spokenStart && seconds < cue.spokenStart + duration) offset = seconds - cue.spokenStart
        else if (seconds >= cue.begin && seconds < cue.end) offset = seconds - cue.begin
      }
      return { index, offset }
    }
  }
  if (Number.isFinite(seconds) && seconds >= 0) return cueAtSpoken(timeline, seconds)
  if (Number.isFinite(percentage) && percentage >= 0)
    return cueAtSpoken(timeline, (Math.min(percentage, 100) / 100) * timeline.total)
  return null
}

export function cueForLocation(timeline, locator) {
  if (!timeline.cues.length) return null
  const [path, hashFragment] = String(locator?.href ?? '').split('#')
  const href = canonicalPath(path)
  const indices = href && timeline.byChapter.get(href)
  if (indices) {
    const ids = [...(locator.locations?.fragments ?? []), hashFragment].filter(Boolean)
    for (const value of ids) {
      const id = parseFragment(value)
      const index = id && timeline.fragments.get(href + '#' + id)
      if (index !== undefined && index !== null) return index
    }
    const progression = locator.locations?.progression
    const position = Number.isFinite(progression) ? Math.min(Math.max(progression, 0), 1) : 0
    return indices[Math.min(indices.length - 1, Math.floor(position * indices.length))]
  }
  const section = href ? timeline.order.indexOf(href) : -1
  if (section >= 0) {
    const later = timeline.cues.find((cue) => cue.sectionIndex >= section)
    if (later) return later.index
  }
  return 0
}

export function narrationFor(timeline, cue, offset) {
  const duration = cue.end - cue.begin
  const seconds = Math.round((cue.spokenStart + Math.min(Math.max(offset, 0), duration)) * 1000) / 1000
  const full = cue.href + '#' + cue.fragment
  return {
    seconds,
    fragment: full.length <= limits.fragment ? full : cue.fragment,
    sectionIndex: cue.sectionIndex,
    percentage: timeline.total > 0 ? Math.min(100, (seconds / timeline.total) * 100) : 0,
  }
}

function smilChildren(element, name) {
  return [...element.children].filter((child) => child.namespaceURI === smilNamespace && child.localName === name)
}

function parseSmil(text, smilHref, chapters, audio) {
  if (/<!ENTITY/i.test(text)) throw new Error('entity declarations')
  const document = new DOMParser().parseFromString(text, 'application/xml')
  const root = document.documentElement
  if (document.getElementsByTagName('parsererror').length || root.namespaceURI !== smilNamespace || root.localName !== 'smil')
    throw new Error('not SMIL')
  const pars = []
  for (const par of root.getElementsByTagNameNS(smilNamespace, 'par')) {
    const texts = smilChildren(par, 'text')
    const audios = smilChildren(par, 'audio')
    if (texts.length !== 1 || audios.length > 1) throw new Error('invalid par')
    if (!audios.length) continue
    const target = resolveArchivePath(smilHref, texts[0].getAttribute('src'))
    if (!target?.fragment || !chapters.has(target.href)) throw new Error('text outside the book')
    const clip = audios[0]
    const source = resolveArchivePath(smilHref, clip.getAttribute('src'))
    if (!source || source.fragment || !audio.has(source.href)) throw new Error('audio outside the book')
    const begin = clip.hasAttribute('clipBegin') ? parseClock(clip.getAttribute('clipBegin')) : 0
    if (!clip.hasAttribute('clipEnd')) throw new Error('open-ended clip')
    const end = parseClock(clip.getAttribute('clipEnd'))
    if (!(begin >= 0 && end >= begin)) throw new Error('invalid clip timing')
    if (end === begin) continue
    if (pars.length >= limits.documentCues) throw new Error('too many clips')
    pars.push({ href: target.href, fragment: target.fragment, audio: source.href, begin, end })
  }
  return pars
}

function resourceUrl(baseUrl, href) {
  const url = new URL(href, baseUrl)
  if (url.origin !== baseUrl.origin || !url.href.startsWith(baseUrl.href)) throw new Error('outside the book')
  return url
}

async function readBounded(response, budget) {
  const declared = Number(response.headers.get('content-length'))
  if (declared > limits.documentBytes || declared > budget.left) throw new Error('document too large')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    budget.left -= value.byteLength
    if (size > limits.documentBytes || budget.left < 0) {
      reader.cancel()
      throw new Error('document too large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

async function loadTimeline(baseUrl, smil, audio, chapters, outer) {
  const local = new AbortController()
  const cancel = () => local.abort()
  outer.addEventListener('abort', cancel, { once: true })
  const { signal } = local
  const budget = { left: limits.totalBytes }
  const documents = new Array(smil.length)
  let next = 0
  let count = 0
  async function worker() {
    while (next < smil.length) {
      const index = next++
      const href = smil[index]
      const response = await fetch(resourceUrl(baseUrl, href), {
        signal,
        credentials: 'same-origin',
        redirect: 'error',
      })
      if (!response.ok) throw new Error(`${href}: HTTP ${response.status}`)
      try {
        documents[index] = parseSmil(await readBounded(response, budget), href, chapters, audio)
      } catch (error) {
        if (signal.aborted) throw error
        throw new Error(`${href}: ${error.message}`)
      }
      count += documents[index].length
      if (count > limits.cues) throw new Error('too many clips')
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(limits.concurrency, smil.length) }, worker))
  } finally {
    cancel()
    outer.removeEventListener('abort', cancel)
  }
  return buildTimeline(documents, chapters)
}

function hrefSet(values, limit) {
  if (!Array.isArray(values) || values.length > limit) throw new Error('invalid resource list')
  const result = new Set()
  for (const value of values) {
    const href = canonicalPath(value)
    if (!href) throw new Error('invalid resource href')
    result.add(href)
  }
  return result
}

export function mountNarration({
  button,
  base,
  smil,
  audioResources,
  chapters,
  signal,
  initial,
  readLocation,
  goToCue,
  saveCue,
  onStatus,
  beforeStart,
}) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) controller.abort()
  const audio = new Audio()
  audio.preload = 'auto'
  let baseUrl
  let timeline = null
  let cursor = -1
  let initialOffset = 0
  let pendingTime = null
  let loadedAudio = null
  let playing = false
  let frame = 0
  let state = 'loading'

  const status = (next, error) => {
    state = next
    button.setAttribute('aria-pressed', String(next === 'playing'))
    button.disabled = !['ready', 'playing', 'paused', 'ended'].includes(next)
    onStatus?.({ state: next, cue: timeline?.cues[cursor] ?? null, error })
  }

  const currentOffset = () => {
    const cue = timeline.cues[cursor]
    const time = pendingTime ?? audio.currentTime
    return Math.min(Math.max(0, time - cue.begin), cue.end - cue.begin)
  }

  const save = (offset = currentOffset()) => {
    const cue = timeline?.cues[cursor]
    if (cue) saveCue?.(cue, narrationFor(timeline, cue, offset))
  }

  const position = (index, offset = 0, announce = true) => {
    const cue = timeline.cues[index]
    cursor = index
    initialOffset = 0
    const time = cue.begin + offset
    if (loadedAudio !== cue.audio) {
      loadedAudio = cue.audio
      pendingTime = time
      audio.muted = true
      audio.src = resourceUrl(baseUrl, cue.audio).href
      audio.currentTime = time
    } else {
      pendingTime = audio.readyState ? null : time
      audio.currentTime = time
    }
    if (playing && audio.paused) start()
    if (announce) goToCue?.(cue)
  }

  const start = () => {
    audio.play().catch((error) => {
      if (error.name === 'AbortError' || controller.signal.aborted) return
      stop()
      status(error.name === 'NotAllowedError' ? 'paused' : 'error', error)
    })
  }

  const loop = () => {
    cancelAnimationFrame(frame)
    if (playing) frame = requestAnimationFrame(loop)
    tick()
  }

  const tick = () => {
    if (!playing || pendingTime !== null || cursor < 0) return
    const cue = timeline.cues[cursor]
    if (audio.currentTime >= cue.end - 0.01) advance()
  }

  const advance = () => {
    const cue = timeline.cues[cursor]
    const next = timeline.cues[cursor + 1]
    if (!next) {
      stop()
      audio.pause()
      save(cue.end - cue.begin)
      status('ended')
      return
    }
    if (next.audio === cue.audio && Math.abs(next.begin - cue.end) < 0.1 && !audio.ended) {
      cursor = next.index
      goToCue?.(next)
    } else position(next.index)
    save(0)
  }

  const stop = () => {
    playing = false
    cancelAnimationFrame(frame)
  }

  const play = () => {
    if (!timeline?.cues.length || playing || controller.signal.aborted) return
    if (beforeStart?.() === false) return
    if (state === 'ended') position(0)
    else if (cursor < 0) position(cueForLocation(timeline, readLocation?.()) ?? 0)
    else if (loadedAudio === null) position(cursor, initialOffset)
    else goToCue?.(timeline.cues[cursor])
    playing = true
    start()
    loop()
    status('playing')
  }

  const pause = () => {
    if (!playing) return
    stop()
    audio.pause()
    save()
    status('paused')
  }

  const step = (delta) => {
    if (!timeline?.cues.length) return
    const from = cursor < 0 ? cueForLocation(timeline, readLocation?.()) ?? 0 : cursor
    const index = Math.min(Math.max(from + delta, 0), timeline.cues.length - 1)
    position(index)
    save(0)
    if (state === 'ended') status('paused')
  }

  const onPause = () => {
    if (playing && !audio.ended && pendingTime === null) pause()
  }
  const onPlay = () => {
    if (!playing && timeline?.cues.length && cursor >= 0) {
      playing = true
      loop()
      status('playing')
    }
  }
  const onMetadata = () => {
    const target = pendingTime
    pendingTime = null
    if (target === null || Math.abs(audio.currentTime - target) <= 0.05) audio.muted = false
    else {
      audio.addEventListener('seeked', () => (audio.muted = false), { once: true })
      audio.currentTime = target
    }
  }
  const onError = () => {
    if (!audio.getAttribute('src')) return
    stop()
    status('error', audio.error)
  }
  const onClick = () => (playing ? pause() : play())

  audio.addEventListener('timeupdate', tick)
  audio.addEventListener('ended', () => playing && advance())
  audio.addEventListener('pause', onPause)
  audio.addEventListener('play', onPlay)
  audio.addEventListener('loadedmetadata', onMetadata)
  audio.addEventListener('error', onError)
  button.addEventListener('click', onClick)

  const destroy = () => {
    if (playing) {
      stop()
      save()
    }
    signal?.removeEventListener('abort', abort)
    controller.abort()
    button.removeEventListener('click', onClick)
    button.setAttribute('aria-pressed', 'false')
    button.disabled = true
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    timeline = null
  }
  controller.signal.addEventListener('abort', destroy, { once: true })

  const ready = (async () => {
    if (controller.signal.aborted) return false
    status('loading')
    try {
      baseUrl = new URL(base, location.href)
      if (baseUrl.origin !== location.origin || !baseUrl.pathname.endsWith('/') || baseUrl.search || baseUrl.hash)
        throw new Error('invalid base')
      if (!(chapters instanceof Map)) throw new Error('invalid chapters')
      const audioSet = hrefSet(audioResources, limits.audioResources)
      const smilList = [...hrefSet(smil, limits.documents)]
      const book = new Map([...chapters.keys()].map((href) => [canonicalPath(href), href]))
      if (book.has(null) || book.size !== chapters.size) throw new Error('invalid chapter href')
      const loaded = await loadTimeline(baseUrl, smilList, audioSet, book, controller.signal)
      if (controller.signal.aborted) return false
      timeline = loaded
      if (!timeline.cues.length) {
        status('unavailable')
        return false
      }
      const restored = restoreNarration(timeline, initial)
      if (restored) {
        cursor = restored.index
        initialOffset = restored.offset
      }
      status('ready')
      return true
    } catch (error) {
      if (controller.signal.aborted) return false
      timeline = null
      status('error', error)
      return false
    }
  })()

  return {
    ready,
    play,
    pause,
    toggle: onClick,
    next: () => step(1),
    previous: () => step(-1),
    restart: () => step(0),
    syncToReader() {
      if (!timeline?.cues.length) return
      position(cueForLocation(timeline, readLocation?.()) ?? 0)
      save(0)
      if (state === 'ended') status('paused')
    },
    get state() {
      return state
    },
    get cue() {
      return timeline?.cues[cursor] ?? null
    },
    get position() {
      const cue = timeline?.cues[cursor]
      return cue ? narrationFor(timeline, cue, loadedAudio ? currentOffset() : initialOffset) : null
    },
    destroy: abort,
  }
}
