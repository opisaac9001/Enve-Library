import { EpubNavigator, EpubPreferences } from '@readium/navigator'
import { HttpFetcher, Locator, Manifest, Profile, Publication } from '@readium/shared'
import { selectionLocator, pageQuote, readiumMark, decoration } from './reader-anchors.js'
import { mountReaderMarks } from './reader-marks.js'
import { mountSpeech } from './speech.js'
import { mountNarration } from './narration.js'

function chapterPath(href) {
  try {
    return href
      .split('/')
      .map((part) => encodeURIComponent(decodeURIComponent(part)))
      .join('/')
  } catch {
    return href
  }
}

function tocEntries(item, chapters, result = [], depth = 0) {
  if (!item || depth > 15 || result.length >= 2000) return result
  if (item.href) {
    const [path, fragment] = item.href.split('#')
    const href = chapterPath(path)
    if (chapters.has(href)) result.push({ href, fragment, label: item.label || href, depth })
  }
  for (const child of item.children ?? []) tocEntries(child, chapters, result, depth + (item.href ? 1 : 0))
  return result
}

function publication(data, base) {
  const readingOrder = data.readingOrder.map((item) => ({ ...item, href: chapterPath(item.href) }))
  const bytesPerPosition = Math.max(1024, readingOrder.reduce((sum, item) => sum + item.bytes, 0) / 8000)
  const counts = readingOrder.map((item) =>
    data.layout === 'fixed' ? 1 : Math.max(1, Math.ceil(item.bytes / bytesPerPosition)),
  )
  const total = counts.reduce((sum, count) => sum + count, 0)
  const positions = []
  const chapters = new Map()
  for (const [index, item] of readingOrder.entries()) {
    const start = positions.length
    const count = counts[index]
    chapters.set(item.href, { ...item, start, count })
    for (let i = 0; i < count; i++) {
      positions.push(
        Locator.deserialize({
          href: item.href,
          type: item.type,
          locations: {
            progression: i / count,
            position: start + i + 1,
            totalProgression: (start + i) / total,
          },
        }),
      )
    }
  }
  const manifest = Manifest.deserialize({
    metadata: {
      title: data.title,
      language: data.language,
      layout: data.layout,
      conformsTo: [Profile.EPUB],
      readingProgression: data.direction,
      spread: data.spread,
    },
    readingOrder: readingOrder.map(({ href, type }) => ({ href, type })),
    links: [{ rel: 'self', href: new URL('manifest.json', base).href, type: 'application/webpub+json' }],
  })
  const fetcher = new HttpFetcher(async (input, options) => {
    const url = new URL(input)
    if (!url.href.startsWith(base.href)) throw new Error('Invalid publication resource')
    // Readium finishes in-flight chapter loads while destroying the frame pool.
    const response = await fetch(url, { signal: AbortSignal.timeout(30000), ...options, redirect: 'error' })
    const chapter = chapters.get(url.href.slice(base.href.length))
    if (!response.ok || !chapter || options?.method === 'HEAD') return response
    const document = new DOMParser().parseFromString(await response.text(), chapter.type)
    if (document.querySelector('parsererror')) throw new Error('Invalid EPUB markup')
    document
      .querySelectorAll('base, script, iframe, frame, embed, object, meta[http-equiv]')
      .forEach((node) => node.remove())
    for (const node of document.querySelectorAll('*'))
      for (const attr of [...node.attributes])
        if (attr.localName.toLowerCase().startsWith('on')) node.removeAttributeNode(attr)
    return new Response(new XMLSerializer().serializeToString(document))
  }, base.href)
  const contents = tocEntries(data.toc, chapters)
  return { book: new Publication({ manifest, fetcher }), chapters, contents, positions, total }
}

function preferredPosition(saved, chapters, positions) {
  const value = saved?.text?.locator
  if (value && chapters.has(chapterPath(value.href))) {
    return Locator.deserialize({ ...value, href: chapterPath(value.href) })
  }
  if (saved?.percentage > 0) {
    return positions[Math.min(positions.length - 1, Math.floor((saved.percentage / 100) * positions.length))]
  }
  return positions[0]
}

function snapshot(locator, chapters, total) {
  const { href, type, locations, text } = locator.serialize()
  const chapter = chapters.get(href)
  if (!chapter) return null
  const progression = Math.max(0, Math.min(1, locations?.progression ?? 0))
  const totalProgression = (chapter.start + progression * chapter.count) / total
  const fragments = locations?.fragments?.filter((value) => /^[^()\s]+$/.test(value) && value.length <= 512)
  return {
    href,
    type,
    text,
    locations: {
      progression,
      totalProgression,
      position: chapter.start + Math.min(chapter.count - 1, Math.floor(progression * chapter.count)) + 1,
      ...(fragments?.length && { fragments }),
      ...(locations?.cssSelector?.length <= 1024 && { cssSelector: locations.cssSelector }),
    },
  }
}

export function openReader(panel, { bookId, fileId, annotation, apiRoot, api, apiJson, jsonBody, layout, pauseAudiobook }) {
  const $ = (selector) => panel.querySelector(selector)
  const status = $('#reader-status')
  const display = $('#reader-frame')
  const previous = $('#reader-prev')
  const next = $('#reader-next')
  const chapterSelect = $('#reader-contents')
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  const request = '/books/' + bookId + '/files/' + fileId + '/epub'
  let navigator, opened, timer, pending, writing
  let speech, narration, narrationWrites = Promise.resolve(), keepNarration = true
  let currentLocation, publicationData, queued
  let userNavigated = false
  let conflict = false
  const observedDocuments = new WeakSet()
  const marks = mountReaderMarks(panel, {
    bookId,
    fileId,
    api,
    apiJson,
    jsonBody,
    signal,
    getLocator: () => speech?.locator || currentLocation || null,
    jump(row) {
      if (!opened || !row.locator?.href || signal.aborted) return Promise.resolve(false)
      const href = chapterPath(row.locator.href)
      if (!publicationData.chapters.has(href)) return Promise.resolve(false)
      const locator = readiumMark(row, href)
      if (!locator) return Promise.resolve(false)
      speech?.navigate()
      userNavigated = true
      return new Promise((resolve) => navigator.go(locator, false, resolve))
    },
    draw(rows) {
      if (!opened || signal.aborted) return
      const decorations = []
      for (const row of rows) {
        if (!row.locator?.href) continue
        const href = chapterPath(row.locator.href)
        if (!publicationData.chapters.has(href)) continue
        const locator = readiumMark(row, href)
        if (locator) decorations.push(decoration(row, locator))
      }
      navigator.applyDecorations(decorations, 'enve-annotations')
    },
    clearSelection() {
      if (!opened) return
      for (const manager of navigator._cframes) {
        manager?.iframe.contentWindow?.getSelection()?.removeAllRanges()
      }
    },
  })
  panel.setAttribute('aria-busy', 'true')
  status.textContent = 'Opening EPUB…'
  $('#reader-percent').textContent = ''
  display.replaceChildren()
  previous.disabled = next.disabled = chapterSelect.disabled = true

  function persist() {
    clearTimeout(timer)
    if (writing || !pending) return writing
    const position = pending
    pending = null
    writing = apiJson('/reading-progress', {
      method: 'PUT',
      keepalive: true,
      ...jsonBody({ writes: [position] }),
    })
      .then(({ results }) => {
        if (results[0]?.status === 'superseded') {
          conflict = true
          pending = null
          if (!signal.aborted)
            status.textContent =
              'A newer position was saved on another device. Reopen the book to resume there.'
        } else if (!signal.aborted) status.textContent = ''
      })
      .catch((error) => {
        pending ??= position
        if (!signal.aborted)
          status.textContent = error.queued ? 'Reading position saved in this browser for retry.'
            : 'Position could not sync. It will retry when you turn a page.'
      })
      .finally(() => {
        writing = null
        if (pending && pending !== position && !conflict) persist()
      })
    return writing
  }

  function positionChanged(locator) {
    if (signal.aborted || !locator || !publicationData) return
    const position = snapshot(locator, publicationData.chapters, publicationData.total)
    if (!position) return
    const previousLocation = currentLocation
    if (previousLocation && previousLocation.href !== position.href) marks.onNavigate()
    currentLocation = position
    const percentage = position.locations.totalProgression * 100
    $('#reader-percent').textContent = Math.floor(percentage) + '%'
    if (
      chapterSelect.value !== position.href &&
      [...chapterSelect.options].some((option) => option.value === position.href)
    )
      chapterSelect.value = position.href
    if (!opened || !userNavigated || conflict) return
    const plain = JSON.stringify(position)
    if (plain === JSON.stringify(previousLocation) && plain !== queued) return
    const saved = quoted(position)
    const key = JSON.stringify(saved)
    if (key !== queued) {
      queued = key
      pending = {
        fileId,
        kind: 'text',
        percentage,
        editedAt: new Date().toISOString(),
        text: { locator: saved },
      }
      clearTimeout(timer)
      timer = setTimeout(persist, 250)
    }
  }

  // A resource change can arrive before the new chapter's frame is visible.
  function quoted(position) {
    const manager = navigator._cframes[0]
    if (!manager?.iframe.contentWindow || navigator.pool._frameFor?.(position.href) !== manager) return position
    const rtl = publicationData.book.metadata.effectiveReadingProgression === 'rtl'
    const quote = pageQuote(manager.iframe.contentWindow, rtl)
    if (!quote) return position
    const locations =
      quote.fragment && !position.locations.fragments
        ? { ...position.locations, fragments: [quote.fragment] }
        : position.locations
    return { ...position, locations, text: quote.text }
  }

  function step(forward) {
    if (!opened || signal.aborted) return
    speech?.navigate()
    userNavigated = true
    marks.onNavigate()
    if (forward) navigator.goForward(false, () => {})
    else navigator.goBackward(false, () => {})
  }

  previous.onclick = () => step(false)
  next.onclick = () => step(true)
  chapterSelect.onchange = () => {
    if (!opened || signal.aborted) return
    speech?.navigate()
    userNavigated = true
    const entry = chapterSelect.selectedOptions[0]
    if (!entry) return
    navigator.go(
      Locator.deserialize({
        href: entry.value,
        type: publicationData.chapters.get(entry.value).type,
        locations: entry.dataset.fragment ? { fragments: [entry.dataset.fragment] } : { progression: 0 },
      }),
      false,
      () => {},
    )
  }
  function keys(event) {
    if (
      event.target.closest?.('input, textarea, button, select') ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const forwardKey =
        publicationData?.book.metadata.effectiveReadingProgression === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
      step(event.key === forwardKey)
    }
  }
  document.addEventListener('keydown', keys, { signal })
  window.addEventListener('pagehide', persist, { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (opened && !document.hidden) marks.refresh()
    },
    { signal },
  )
  window.addEventListener(
    'resize',
    () => {
      userNavigated = false
    },
    { signal },
  )
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') persist()
    },
    { signal },
  )

  const ready = (async () => {
    const response = await api(request, { signal })
    if (response.status === 422) {
      status.textContent = (await response.json()).message
      return
    }
    if (!response.ok) throw new Error('EPUB manifest is unavailable')
    const data = await response.json()
    const { items } = await apiJson('/reading-progress?fileId=' + fileId, { signal })
    if (signal.aborted) return
    const base = new URL(apiRoot + request + '/' + data.version + '/', location.origin)
    publicationData = publication(data, base)
    const { book, chapters, contents, positions } = publicationData
    chapterSelect.replaceChildren(
      ...(contents.length
        ? contents
        : [...chapters.keys()].map((href, index) => ({
            href,
            label: 'Section ' + (index + 1),
            depth: 0,
          }))
      ).map(({ href, label, depth, fragment }) => {
        const option = new Option(' '.repeat(Math.min(depth, 5) * 2) + label, href)
        if (fragment) option.dataset.fragment = fragment
        return option
      }),
    )
    if (annotation && !annotation.locator?.href) throw new Error('Location unavailable')
    const initial = annotation
      ? readiumMark(annotation, chapterPath(annotation.locator.href))
      : preferredPosition(items[0], chapters, positions)
    if (!initial || !chapters.has(initial.href)) throw new Error('Location unavailable')
    // The status row changes the available page height and must collapse before pagination.
    $('#reader-title').textContent = data.title
    status.textContent = ''
    const dark = layout === 'dark'
    navigator = new EpubNavigator(
      display,
      book,
      {
        positionChanged,
        click() {
          speech?.navigate()
          userNavigated = true
          return false
        },
        tap() {
          speech?.navigate()
          userNavigated = true
          return false
        },
        handleLocator() {
          return true
        },
        frameLoaded() {
          for (const manager of navigator._cframes) {
            const frame = manager?.iframe.contentWindow
            const doc = frame?.document
            if (!doc?.body || observedDocuments.has(doc)) continue
            observedDocuments.add(doc)
            doc.addEventListener('keydown', keys, { signal })
            doc.addEventListener(
              'selectionchange',
              () => {
                if (!opened || signal.aborted) return
                const frames = navigator._cframes.filter(Boolean)
                const index = frames.indexOf(manager)
                if (index < 0) return
                const href = navigator.viewport.readingOrder[index]
                const chapter = publicationData.chapters.get(href)
                if (chapter) marks.setSelection(selectionLocator(frame, currentLocation, href, chapter.type))
              },
              { signal },
            )
          }
        },
      },
      positions,
      initial,
      {
        defaults: {},
        preferences: new EpubPreferences({
          backgroundColor: dark ? '#2c2221' : '#f4dfac',
          textColor: dark ? '#f9dfa9' : '#29180c',
          publisherStyles: true,
          scroll: false,
        }),
        upgradeInsecureRequests: 'auto',
      },
    )
    const loaded = await navigator.load()
    if (signal.aborted) return
    if (loaded === false) throw new Error('EPUB could not load')
    if (
      initial.locations.fragments?.length ||
      initial.text?.highlight ||
      initial.locations.otherLocations?.has('cssSelector')
    ) {
      await new Promise((resolve) => navigator.go(initial, false, resolve))
    }
    if (signal.aborted) return
    opened = true
    previous.disabled = next.disabled = chapterSelect.disabled = false
    positionChanged(navigator.currentLocator)
    marks.load()
    if (data.narration) {
      const button = $('#reader-narration')
      const controls = $('#reader-narration-controls')
      for (const [name, action] of [['previous', 'previous'], ['repeat', 'restart'], ['next', 'next']]) {
        $('#reader-narration-' + name).addEventListener('click', () => narration?.[action](), { signal })
      }
      narration = mountNarration({
        button, base, chapters, signal,
        smil: data.narration.smil,
        audioResources: data.narration.audio,
        initial: items[0]?.narration,
        readLocation: () => currentLocation,
        beforeStart: pauseAudiobook,
        goToCue(cue) {
          if (!opened || signal.aborted) return
          const chapter = chapters.get(cue.href)
          if (!chapter) return
          const target = Locator.deserialize({
            href: cue.href, type: chapter.type, locations: { fragments: [cue.fragment] },
          })
          if (!target) return
          userNavigated = false
          navigator.go(target, false, (moved) => {
            if (moved && !signal.aborted && narration?.cue === cue)
              navigator.applyDecorations([decoration({ id: 'narration', color: '#F5921A' }, target)], 'enve-narration')
          })
        },
        saveCue(_cue, position) {
          if (!keepNarration) return
          const { percentage, ...place } = position
          const write = { fileId, kind: 'narration', percentage, narration: place, editedAt: new Date().toISOString() }
          narrationWrites = narrationWrites.then(() => apiJson('/reading-progress', {
            method: 'PUT', keepalive: true, ...jsonBody({ writes: [write] }),
          })).catch((error) => {
            if (!signal.aborted) status.textContent = error.queued ? 'Narration position saved in this browser for retry.'
              : 'Could not sync narration progress.'
          })
        },
        onStatus({ state }) {
          button.hidden = state === 'loading' || state === 'unavailable' || state === 'error'
          controls.hidden = button.hidden || state === 'ready'
          button.textContent = state === 'playing' ? 'Pause narration' : 'Read aloud'
          if (state === 'error') status.textContent = 'Narration could not be opened.'
          if (state !== 'playing' && !signal.aborted) navigator.applyDecorations([], 'enve-narration')
        },
      })
      if (await narration.ready || signal.aborted) return
      narration.destroy()
    }
    if (data.layout !== 'reflowable') return
    speech = mountSpeech(panel, {
      beforeLayout() { userNavigated = false },
      path: '/books/' + bookId + '/files/' + fileId + '/speech',
      data, api, apiJson, jsonBody, signal, beforeStart: pauseAudiobook,
      sectionOf: anchor => data.readingOrder.findIndex(item => chapterPath(item.href) === anchor?.href),
      readLocation() {
        const frame = navigator._cframes[0]?.iframe.contentWindow
        if (!currentLocation) return null
        const { href, type } = currentLocation
        return (frame && selectionLocator(frame, currentLocation, href, type)) || quoted(currentLocation)
      },
      show(locator) {
        if (signal.aborted) return
        userNavigated = false
        navigator.applyDecorations([], 'enve-speech')
        if (!locator) return
        const target = Locator.deserialize({ ...locator, href: chapterPath(locator.href) })
        navigator.go(target, false, () => {
          if (!signal.aborted && speech.locator === locator)
            navigator.applyDecorations([decoration({ id: 'speech' }, target)], 'enve-speech')
        })
      },
    })
  })()
    .catch(() => {
      if (!signal.aborted)
        status.textContent = 'Could not open this EPUB. Return to its details and try again.'
    })
    .finally(() => {
      if (!signal.aborted) panel.removeAttribute('aria-busy')
    })

  return async function close({ save = true } = {}) {
    keepNarration = save
    lifecycle.abort()
    const speechWrites = speech?.finish(save)
    marks.clear()
    clearTimeout(timer)
    if (save) {
      await writing
      await persist()
      await Promise.all([narrationWrites, speechWrites])
    } else pending = null
    await navigator?.destroy()
    await ready
  }
}
