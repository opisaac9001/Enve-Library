import { mountReaderMarks } from './reader-marks.js'

export function resumePage(text, count) {
  const approximate = 1 + Math.floor((text?.percentage ?? 0) * count / 100 + 1e-8)
  return Math.min(count, Math.max(1, text?.page ?? approximate))
}

export function comicPages(page, count, paired) {
  if (!paired || page === 1) return [page]
  const first = page - page % 2
  return first < count ? [first, first + 1] : [first]
}

export function openPagedReader(panel, { api, apiJson, jsonBody, apiRoot, bookId, fileId, title, annotation }) {
  const frame = panel.querySelector('#reader-frame')
  const previous = panel.querySelector('#reader-prev')
  const next = panel.querySelector('#reader-next')
  const label = panel.querySelector('#reader-percent')
  const status = panel.querySelector('#reader-status')
  const signal = new AbortController()
  const path = '/books/' + bookId + '/files/' + fileId + '/pages'
  let source, marks, comic, shown, target, count, busy
  let pdfMarks = []
  let paired = false
  let pendingSave = false
  let request = 0
  let writes = Promise.resolve()

  function controls() {
    const focused = document.activeElement
    const locked = busy && !comic
    previous.disabled = locked || !target || target <= 1
    next.disabled = locked || !target || target >= count
    if (!comic) return
    comic.sync()
    if (focused === previous || focused === next) {
      const other = focused === next ? previous : next
      if (focused.disabled) (other.disabled ? frame : other).focus()
    }
  }

  function save(page) {
    const write = {
      fileId, kind: 'text', text: { page },
      percentage: count === 1 ? 100 : ((page - 1) / (count - 1)) * 100,
      editedAt: new Date().toISOString(),
    }
    writes = writes.then(async () => {
      const response = await api('/reading-progress', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes: [write] }),
      })
      if (!response.ok) throw new Error()
    }).catch((error) => {
      if (!signal.signal.aborted) status.textContent = error.queued ? 'Reading position saved in this browser for retry.' : 'Could not sync this page.'
    })
  }

  function paint() {
    const layer = frame.querySelector(':scope > .pdf-page > .pdf-marks > g')
    if (!layer) return
    layer.replaceChildren()
    for (const row of pdfMarks) {
      if (row.page === shown - 1) layer.append(...pdfMarkShapes(row))
    }
  }

  async function show(page, changed = false) {
    if (!Number.isInteger(page) || (busy && !comic) || page < 1 || page > count) return
    const ticket = ++request
    busy = true
    target = page
    pendingSave = changed
    controls()
    status.textContent = ''
    try {
      const node = await source.render(page, paired)
      if (signal.signal.aborted || ticket !== request) return
      if (comic) comic.place(...node)
      else frame.replaceChildren(node)
      shown = page
      if (!comic) {
        label.textContent = `Page ${page} of ${count}`
        paint()
      }
      if (changed) save(page)
      pendingSave = false
    } catch {
      if (signal.signal.aborted || ticket !== request) return
      if (comic) {
        comic.place(comic.failure(page))
        shown = undefined
        const pages = comicPages(page, count, paired)
        status.textContent = pages.length === 2 ? `Could not open pages ${pages.join('–')}.` : `Could not open page ${page}.`
      } else {
        target = shown
        status.textContent = 'Could not open this page.'
      }
    } finally {
      if (!signal.signal.aborted && ticket === request) {
        busy = false
        controls()
      }
    }
  }

  function turn(step) {
    if (!target || (step > 0 ? target >= count : target <= 1)) return
    const pages = comicPages(target, count, paired)
    const page = step > 0 ? Math.min(pages.at(-1) + 1, count) : pages[0] - 1
    const destination = comicPages(page, count, paired)
    show(step > 0 && destination.at(-1) === count ? count : destination[0], true)
  }

  function mountComic(rtl, issues) {
    const nav = label.parentElement
    const contents = panel.querySelector('#reader-contents')
    const contentsHidden = contents.hidden
    const options = { signal: signal.signal }
    let width = false
    let touch

    const tools = document.createElement('div')
    tools.className = 'comic-tools'
    tools.setAttribute('role', 'group')
    tools.setAttribute('aria-label', 'Comic view')
    const fit = toggle('Fit width')
    const flow = toggle('Right to left', 'RTL')
    const spread = toggle('Two pages', 'Pair')
    spread.hidden = count < 3
    spread.setAttribute('aria-pressed', 'false')
    spread.addEventListener('click', () => {
      paired = !paired
      spread.setAttribute('aria-pressed', String(paired))
      show(target, pendingSave)
    }, options)
    tools.append(fit, spread, flow)
    panel.querySelector('#reader-marks-tools').before(tools)

    const jump = document.createElement('form')
    jump.className = 'comic-jump'
    const jumpLabel = document.createElement('label')
    jumpLabel.htmlFor = 'comic-page'
    jumpLabel.textContent = 'Page'
    const input = document.createElement('input')
    input.id = 'comic-page'
    input.inputMode = 'numeric'
    input.enterKeyHint = 'go'
    input.autocomplete = 'off'
    input.size = Math.max(2, String(count).length)
    input.setAttribute('aria-describedby', 'reader-percent')
    label.replaceWith(jump)
    jump.append(jumpLabel, input, label)
    label.textContent = 'of ' + count

    contents.hidden = true
    frame.classList.add('comic-reader')
    frame.tabIndex = 0
    frame.setAttribute('role', 'region')
    frame.setAttribute('aria-label', 'Comic page')

    function toggle(name, short) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'btn btn-ghost btn-small'
      button.setAttribute('aria-controls', 'reader-frame')
      if (short) {
        const full = document.createElement('span')
        full.className = 'comic-wide'
        full.textContent = name
        const brief = document.createElement('span')
        brief.className = 'comic-narrow'
        brief.setAttribute('aria-hidden', 'true')
        brief.textContent = short
        button.append(full, brief)
      } else {
        button.textContent = name
      }
      return button
    }

    function issueLink(issue, label) {
      if (!issue) return
      const row = document.createElement('div')
      row.className = 'comic-issue'
      row.hidden = true
      const action = label + (issue.gap ? ' available issue' : ' issue') + ' · ' + issues.seriesName + ' #' + issue.number
      const link = document.createElement('a')
      const choose = item => {
        link.href = '#/read/' + item.bookId + '/' + item.fileId
        link.textContent = action + ' · ' + item.title
      }
      choose(issue.items[0])
      if (issue.items.length > 1) {
        const select = document.createElement('select')
        select.setAttribute('aria-label', 'Edition of ' + issues.seriesName + ' #' + issue.number)
        select.replaceChildren(...issue.items.map((item, index) => new Option(item.filename, index)))
        select.onchange = () => choose(issue.items[select.selectedIndex])
        row.append(select)
        if (issue.more) row.append('First 8 editions')
      }
      row.append(link)
      status.before(row)
      return row
    }

    const earlier = issueLink(issues?.previous, 'Previous')
    const later = issueLink(issues?.next, 'Next')

    function direction() {
      flow.setAttribute('aria-pressed', String(rtl))
      nav.classList.toggle('comic-rtl', rtl)
      frame.classList.toggle('comic-rtl', rtl)
    }

    function commit(event) {
      event.preventDefault()
      const value = input.value.trim()
      const page = /^\d+$/.test(value) ? Number(value) : 0
      if (page >= 1 && page <= count) {
        input.value = page
        if (page !== target || (!busy && !shown)) show(page, true)
      } else {
        input.value = target ?? ''
        status.textContent = `Enter a page from 1 to ${count}.`
      }
    }

    fit.setAttribute('aria-pressed', 'false')
    fit.addEventListener('click', () => {
      width = !width
      fit.setAttribute('aria-pressed', String(width))
      frame.classList.toggle('comic-fit-width', width)
    }, options)
    direction()
    flow.addEventListener('click', () => {
      rtl = !rtl
      direction()
    }, options)

    jump.addEventListener('submit', commit, options)
    input.addEventListener('change', commit, options)
    input.addEventListener('focus', () => input.select(), options)
    input.addEventListener('blur', () => { input.value = target ?? '' }, options)

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.target.closest?.('input, select, textarea, [contenteditable], dialog')) return
      event.preventDefault()
      turn((event.key === 'ArrowRight') !== rtl ? 1 : -1)
    }, options)

    frame.addEventListener('touchstart', (event) => {
      const [point] = event.touches
      touch = event.touches.length === 1 && point.clientX > 24 && point.clientX < innerWidth - 24
        ? { x: point.clientX, y: point.clientY, at: event.timeStamp }
        : null
    }, { ...options, passive: true })
    frame.addEventListener('touchcancel', () => { touch = null }, options)
    frame.addEventListener('touchend', (event) => {
      const start = touch
      touch = null
      if (!start || event.touches.length) return
      const [point] = event.changedTouches
      const dx = point.clientX - start.x
      const dy = point.clientY - start.y
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 2 || event.timeStamp - start.at > 800) return
      if ((window.visualViewport?.scale ?? 1) > 1.01 || frame.scrollWidth > frame.clientWidth + 1) return
      turn((dx < 0) !== rtl ? 1 : -1)
    }, { ...options, passive: true })

    return {
      sync() {
        if (document.activeElement !== input) input.value = target ?? ''
        spread.disabled = busy
        const pages = shown ? comicPages(shown, count, paired) : []
        label.textContent = pages.length === 2 ? `(${pages.join('–')}) of ${count}` : 'of ' + count
        if (earlier) earlier.hidden = shown !== 1
        if (later) later.hidden = pages.at(-1) !== count
      },
      place(...nodes) {
        const focused = frame.contains(document.activeElement) && document.activeElement !== frame
        frame.classList.toggle('comic-pair', nodes.length === 2)
        frame.replaceChildren(...nodes)
        frame.scrollTo(0, 0)
        if (focused) frame.focus({ preventScroll: true })
      },
      failure(page) {
        const box = document.createElement('div')
        box.className = 'comic-failed'
        const retry = document.createElement('button')
        retry.type = 'button'
        retry.className = 'btn btn-ghost btn-small'
        retry.textContent = comicPages(page, count, paired).length === 2 ? 'Retry both pages' : `Retry page ${page}`
        retry.addEventListener('click', () => show(page, pendingSave), options)
        box.append(retry)
        return box
      },
      destroy() {
        earlier?.remove()
        later?.remove()
        tools.remove()
        jump.replaceWith(label)
        nav.classList.remove('comic-rtl')
        frame.classList.remove('comic-reader', 'comic-fit-width', 'comic-rtl', 'comic-pair')
        frame.removeAttribute('tabindex')
        frame.removeAttribute('role')
        frame.removeAttribute('aria-label')
        contents.hidden = contentsHidden
      },
    }
  }

  previous.addEventListener('click', () => turn(-1), { signal: signal.signal })
  next.addEventListener('click', () => turn(1), { signal: signal.signal })
  panel.querySelector('#reader-title').textContent = title
  frame.classList.add('paged-reader')
  status.textContent = 'Opening book…'

  void (async () => {
    try {
      const [info, progress] = await Promise.all([
        apiJson(path, { signal: signal.signal }),
        apiJson('/reading-progress?fileId=' + fileId, { signal: signal.signal }),
      ])
      if (signal.signal.aborted) return
      const base = path + '/' + info.version + '/'
      if (info.kind === 'PDF') {
        source = await pdfSource(apiRoot + base + 'document', frame)
      } else {
        source = comicSource(info.count, apiRoot + base)
      }
      if (signal.signal.aborted) return source.destroy?.()
      count = source.count
      if (annotation && (!Number.isInteger(annotation.page) || annotation.page < 0 || annotation.page >= count))
        throw new Error('Page unavailable')
      if (info.kind !== 'PDF') comic = mountComic(info.direction === 'rtl', info.issues)
      await show(annotation ? annotation.page + 1 : resumePage(progress.items[0]?.text, count))
      if (signal.signal.aborted) return
      marks = mountReaderMarks(panel, {
        bookId, fileId, api, apiJson, jsonBody, signal: signal.signal,
        getPage: () => shown == null ? null : shown - 1,
        async jump(row) {
          if (!Number.isInteger(row.page) || row.page < 0 || row.page >= count) return false
          if (shown !== row.page + 1 || target !== shown) await show(row.page + 1, true)
          return shown === row.page + 1
        },
        draw: info.kind === 'PDF' ? (rows) => {
          pdfMarks = rows
          paint()
        } : undefined,
      })
      marks.load()
    } catch {
      if (!signal.signal.aborted) status.textContent = 'Could not open this book.'
    }
  })()

  return async () => {
    signal.abort()
    marks?.clear()
    comic?.destroy()
    frame.classList.remove('paged-reader')
    await source?.destroy?.()
    return writes
  }
}

function comicSource(count, base) {
  let pending = []
  function cancel() {
    for (const image of pending) image.removeAttribute('src')
    pending = []
  }
  return {
    count,
    destroy: cancel,
    async render(page, paired) {
      cancel()
      const images = comicPages(page, count, paired).map(number => {
        const image = new Image()
        image.alt = `Page ${number} of ${count}`
        image.src = base + number
        return image
      })
      pending = images
      try {
        await Promise.all(images.map(image => image.decode()))
        if (pending === images) pending = []
        return images
      } catch (error) {
        if (pending === images) cancel()
        throw error
      }
    },
  }
}

async function pdfSource(url, frame) {
  const assets = new URL('./generated/pdf/', import.meta.url)
  const { getDocument, GlobalWorkerOptions } = await import('./generated/pdf/pdf.min.mjs')
  GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', assets).href
  const task = getDocument({
    url,
    withCredentials: true,
    enableXfa: false,
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    iccUrl: new URL('iccs/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
  })
  let document
  try {
    document = await task.promise
  } catch (error) {
    await task.destroy()
    throw error
  }
  return {
    count: document.numPages,
    destroy: () => task.destroy(),
    async render(number) {
      const page = await document.getPage(number)
      const original = page.getViewport({ scale: 1 })
      const width = Math.min(frame.clientWidth || 360, 900)
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = page.getViewport({ scale: Math.min(
        (width / original.width) * ratio,
        Math.sqrt(4000000 / (original.width * original.height)),
      ) })
      const canvas = window.document.createElement('canvas')
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', 'PDF page ' + number)
      canvas.width = Math.max(1, Math.ceil(viewport.width))
      canvas.height = Math.max(1, Math.ceil(viewport.height))
      canvas.style.width = width + 'px'
      await page.render({ canvas, viewport }).promise
      page.cleanup()
      const [a, b, c, d, e, f] = original.transform
      const [left, , , top] = page.view
      const layer = svg('svg', {
        class: 'pdf-marks',
        viewBox: `0 0 ${original.width} ${original.height}`,
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
      })
      layer.append(svg('g', { transform: `matrix(${a} ${b} ${-c} ${-d} ${a * left + c * top + e} ${b * left + d * top + f})` }))
      const box = window.document.createElement('div')
      box.className = 'pdf-page'
      box.append(canvas, layer)
      return box
    },
  }
}

function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  return node
}

const finite = value => typeof value === 'number' && Number.isFinite(value)

function pdfMarkShapes(row) {
  const { geometry, style } = row
  const color = typeof row.color === 'string' && /^#[0-9a-f]{6}$/i.test(row.color) ? row.color : '#F5921A'
  if (Array.isArray(geometry?.strokes)) {
    const width = finite(geometry.width) ? geometry.width : 1
    return geometry.strokes.slice(0, 256)
      .filter(stroke => Array.isArray(stroke) && stroke.length > 1 &&
        stroke.every(point => Array.isArray(point) && finite(point[0]) && finite(point[1])))
      .map(stroke => svg('polyline', {
        class: 'pdf-mark-ink',
        points: stroke.map(([x, y]) => x + ',' + y).join(' '),
        stroke: color,
        'stroke-width': width,
      }))
  }
  if (!Array.isArray(geometry?.rects)) return []
  return geometry.rects.slice(0, 256)
    .filter(rect => Array.isArray(rect) && rect.length === 4 && rect.every(finite) && rect[2] > 0 && rect[3] > 0)
    .map(([x, y, width, height]) => {
      const line = Math.max(0.5, height / 12)
      if (style === 'underline' || style === 'strikethrough') {
        const at = style === 'underline' ? y + height - line / 2 : y + height / 2
        return svg('line', { class: 'pdf-mark-line', x1: x, y1: at, x2: x + width, y2: at, stroke: color, 'stroke-width': line })
      }
      if (style === 'squiggly') {
        const step = Math.max(height / 4, width / 200)
        const wave = Math.min(height / 8, step / 2)
        const base = y + height - wave
        let path = `M${x} ${base}`
        const steps = Math.min(200, Math.ceil(width / step))
        for (let i = 1; i <= steps; i++) {
          const at = x + Math.min(i * step, width)
          path += ` L${at} ${i % 2 ? base - wave : base + wave}`
        }
        return svg('path', { class: 'pdf-mark-line', d: path, stroke: color, 'stroke-width': line * 0.75 })
      }
      return svg('rect', { class: 'pdf-mark-fill', x, y, width, height, fill: color })
    })
}
