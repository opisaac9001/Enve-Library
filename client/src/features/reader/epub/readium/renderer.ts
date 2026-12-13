import { EpubNavigator, EpubPreferences, type EpubNavigatorListeners } from '@readium/navigator'
import { publicationFor, type StreamingBook } from './publication'
import { anchorProgress, visibleStart, viewport } from './position'

interface Overlay {
  element: SVGElement
  redraw(): void
}
interface Content {
  index: number
  doc: Document
  overlayer?: Overlay
}
type Target = { index: number; anchor?: number | ((doc: Document) => Range | Element | null) }

class ReadiumRenderer extends HTMLElement {
  private source!: ReturnType<typeof publicationFor>
  private navigator?: EpubNavigator
  private current?: Content
  private readonly bounds = document.createElement('div')
  private readonly frames = document.createElement('div')
  private readonly layers = new WeakMap<Document, Overlay>()
  private styles = ''
  private layout = ''
  private closed = false
  private moving = false
  private raf = 0
  private reason = 'anchor'
  private readonly resize = new ResizeObserver(() => this.schedule('anchor'))

  open(book: StreamingBook) {
    this.source = publicationFor(book)
    this.style.cssText = 'display:block;position:relative;width:100%;height:100%;overflow:hidden'
    const css = document.createElement('style')
    css.textContent = 'enve-readium iframe{inset:0;border:0;width:100%;height:100%}'
    this.frames.style.cssText = 'position:absolute;inset:0;margin:auto'
    this.bounds.style.cssText = 'position:absolute;inset:0;margin:auto'
    this.bounds.append(this.frames)
    this.append(css, this.bounds)
    this.resize.observe(this)
  }

  private preferences() {
    const columns = Number(this.getAttribute('max-column-count') || 2)
    const scroll = this.getAttribute('flow') === 'scrolled'
    return new EpubPreferences({ scroll, columnCount: columns === 1 ? 1 : null })
  }

  private applyStyle(doc: Document) {
    let style = doc.head.querySelector('style[data-enve-reader]')
    if (!style) {
      style = doc.createElement('style')
      style.setAttribute('data-enve-reader', '')
      doc.head.append(style)
    }
    if (style.textContent !== this.styles) style.textContent = this.styles
  }
  setStyles(css: string) {
    const preferences = this.preferences()
    const key = JSON.stringify(preferences)
    const changed = this.layout !== key
    const width = parseInt(this.getAttribute('max-inline-size') || '720')
    const columns = preferences.columnCount ?? 2
    this.bounds.style.maxWidth = width * columns + 'px'
    this.bounds.style.maxHeight = this.getAttribute('max-block-size') || '100%'
    this.bounds.style.inset = (this.getAttribute('margin') || '0') + ' ' + (this.getAttribute('gap') || '0')
    this.reason = 'anchor'
    this.layout = key
    const pageColor = this.getAttribute('page-color')
    this.styles = pageColor ? css + '\nhtml:root,html:root body{background-color:' + pageColor + ' !important}' : css
    if (this.current) this.applyStyle(this.current.doc)
    if (changed && this.navigator)
      void this.navigator.submitPreferences(preferences).then(
        () => this.schedule('anchor'),
        () => this.dispatchEvent(new CustomEvent('error', { detail: { message: 'Unable to change the reading layout.' } })),
      )
    this.schedule('anchor')
  }

  private attach() {
    const nav = this.navigator
    const frame = nav?._cframes[0]?.iframe
    const doc = frame?.contentDocument
    if (!nav || !doc?.body || !doc.defaultView || this.closed) return
    const index = this.source.indices.get(nav.currentLocator.href)
    if (index === undefined || doc === this.current?.doc) return
    const content: Content = { doc, index }
    this.current = content
    this.applyStyle(doc)
    const iframe = doc.defaultView?.frameElement
    if (iframe) iframe.setAttribute('title', doc.title || 'Book chapter')
    this.querySelector(':scope > svg')?.remove()
    const attach = (overlay: Overlay) => {
      content.overlayer = overlay
      this.layers.set(doc, overlay)
      this.append(overlay.element)
    }
    const existing = this.layers.get(doc)
    if (existing) attach(existing)
    else {
      doc.addEventListener(
        'scroll',
        () => {
          if (doc === this.current?.doc && this.reason === 'scroll') this.schedule('scroll')
        },
        { passive: true },
      )
      doc.addEventListener('wheel', this.userScroll, { passive: true })
      doc.addEventListener('touchstart', this.userScroll, { passive: true })
      doc.addEventListener('pointerdown', this.userScroll, { passive: true })
      this.dispatchEvent(new CustomEvent('create-overlayer', { detail: { doc, index, attach } }))
    }
    this.dispatchEvent(new CustomEvent('load', { detail: { index, doc } }))
  }
  private userScroll = () => {
    this.reason = this.preferences().scroll ? 'scroll' : 'page'
  }

  private schedule(reason: string) {
    if (this.closed || this.moving) return
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      if (!this.moving) this.relocate(reason)
    })
  }
  private relocate(reason: string) {
    this.attach()
    const content = this.current
    if (!content?.doc.defaultView || this.closed) return
    const { doc, index, overlayer } = content
    const { offset, length, span } = viewport(doc)
    if (!length || !span) return
    if (overlayer) {
      const style = overlayer.element.style
      style.top = this.bounds.offsetTop + this.frames.offsetTop + 'px'
      style.left = this.bounds.offsetLeft + this.frames.offsetLeft + 'px'
      style.width = this.frames.clientWidth + 'px'
      style.height = this.frames.clientHeight + 'px'
      overlayer.redraw()
    }
    const fraction = Math.min(1, offset / length)
    const size = Math.min(1 - fraction, span / length)
    const range = visibleStart(doc)
    this.dispatchEvent(new CustomEvent('relocate', { detail: { index, range, reason, fraction, size } }))
  }
  private async init(index: number) {
    const { publication, positions } = this.source
    const listeners: Partial<EpubNavigatorListeners> = {
      positionChanged: () => this.schedule(this.reason),
      frameLoaded: () => this.schedule(this.reason),
      tap: () => true,
      click: () => true,
      handleLocator: () => false,
    }
    this.navigator = new EpubNavigator(this.frames, publication, listeners as EpubNavigatorListeners, positions, positions[index], {
      preferences: this.preferences(),
      defaults: {},
      upgradeInsecureRequests: 'auto',
    })
    if (!(await this.navigator.load())) throw new Error('Readium could not load this chapter.')
  }
  private async move(index: number, progression: number) {
    const nav = this.navigator!
    // Readium treats a literal zero as a chapter-only jump, retaining a cached page.
    const locator = this.source.positions[index]!.copyWithLocations({ progression: Math.max(Number.EPSILON, Math.min(1, progression)) })
    const ok = await new Promise<boolean>((done) => nav.go(locator, false, done))
    if (!ok) throw new Error('Readium could not reach this position.')
  }
  async goTo({ index, anchor }: Target) {
    if (!this.source.positions[index] || this.closed) throw new Error('Unknown EPUB section.')
    this.moving = true
    this.reason = 'anchor'
    try {
      if (!this.navigator) await this.init(index)
      else if (this.current?.index !== index) await this.move(index, 0)
      this.attach()
      if (!this.current || this.current.index !== index) throw new Error('Chapter unavailable.')
      const doc = this.current.doc
      await doc.fonts.ready
      if (this.closed || !doc.defaultView) return
      const target = typeof anchor === 'function' ? anchor(doc) : anchor
      const { span, length, vertical } = viewport(doc)
      const fraction = typeof target === 'number' ? target : 0
      const progression =
        target && typeof target !== 'number'
          ? anchorProgress(doc, target)
          : length > span
            ? (vertical ? fraction * length : Math.floor((fraction * length) / span) * span) / (length - span)
            : 0
      await this.move(index, progression)
      this.relocate('navigation')
    } finally {
      this.moving = false
    }
  }
  private async turn(forward: boolean) {
    const nav = this.navigator
    if (!nav || this.moving || this.closed) return
    this.reason = 'page'
    this.moving = true
    try {
      const ok = await new Promise<boolean>((done) => (forward ? nav.goForward(false, done) : nav.goBackward(false, done)))
      if (ok) this.relocate('page')
    } finally {
      this.moving = false
    }
  }
  next() {
    return this.turn(true)
  }
  prev() {
    return this.turn(false)
  }
  getContents() {
    return this.current ? [this.current] : []
  }
  scrollToAnchor(range: Range) {
    if (this.current) return this.goTo({ index: this.current.index, anchor: () => range })
  }
  destroy() {
    this.closed = true
    this.resize.disconnect()
    cancelAnimationFrame(this.raf)
    this.current = undefined
    void this.navigator?.destroy()
  }
}
if (!customElements.get('enve-readium')) customElements.define('enve-readium', ReadiumRenderer)
export function createRenderer() {
  return document.createElement('enve-readium')
}
