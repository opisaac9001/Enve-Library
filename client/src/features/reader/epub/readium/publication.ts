import { Link, Locator, LocatorLocations, Manifest, Publication, Resource } from '@readium/shared'
import DOMPurify from 'dompurify'

interface SpineItem {
  chapterBlob(): Promise<Blob>
  unload(): void
  mediaOverlay?: unknown
  size?: number
}

export interface StreamingBook {
  metadata?: { title?: string; language?: string }
  dir?: string
  sections: SpineItem[]
}

export function canUseReadium(book: unknown): book is StreamingBook {
  const sections = (book as StreamingBook)?.sections
  return (
    Array.isArray(sections) && sections.length > 0 && sections.every((section) => !section.mediaOverlay && typeof section.chapterBlob === 'function')
  )
}

export function chapterDocument(text: string) {
  const doc = new DOMParser().parseFromString(text, 'application/xhtml+xml')
  if (doc.querySelector('parsererror') || !doc.head || !doc.body) throw new Error('Invalid EPUB chapter.')
  // Keep publisher markup inert before Readium adds its own styles.
  DOMPurify.sanitize(doc.documentElement, {
    IN_PLACE: true,
    WHOLE_DOCUMENT: true,
    ADD_TAGS: ['link'],
    FORBID_TAGS: ['script', 'iframe', 'embed', 'object', 'base', 'meta', 'form', 'foreignObject', 'animate', 'set'],
    ALLOWED_URI_REGEXP: /^(?:blob:|https?:|mailto:|tel:|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  })
  doc.querySelectorAll('link').forEach((link) => {
    if (link.rel !== 'stylesheet' || !link.getAttribute('href')?.startsWith('blob:')) link.remove()
  })
  return doc
}

class Chapter extends Resource {
  private loaded = false
  private closed = false
  constructor(
    private readonly item: Link,
    private readonly section: SpineItem,
  ) {
    super()
  }
  async link() {
    return this.item
  }
  async length() {
    return this.section.size
  }
  async read() {
    const blob = await this.section.chapterBlob()
    this.loaded = true
    if (this.closed) {
      this.close()
      return
    }
    if (!blob) throw new Error('Unable to read the EPUB chapter.')
    return new Uint8Array(await blob.arrayBuffer())
  }
  override async readAsXML() {
    const bytes = await this.read()
    if (bytes) return chapterDocument(new TextDecoder().decode(bytes))
  }
  close() {
    this.closed = true
    if (this.loaded) this.section.unload()
    this.loaded = false
  }
}

export function publicationFor(book: StreamingBook) {
  const readingOrder = book.sections.map((_, index) => ({ href: 'section-' + index + '.xhtml', type: 'application/xhtml+xml' }))
  const manifest = Manifest.deserialize({
    metadata: {
      title: typeof book.metadata?.title === 'string' ? book.metadata.title : 'EPUB',
      language: book.metadata?.language || 'en',
      readingProgression: book.dir === 'rtl' ? 'rtl' : 'ltr',
    },
    links: [{ rel: 'self', href: new URL('/reader/manifest.json', location.origin).href, type: 'application/webpub+json' }],
    readingOrder,
  })
  if (!manifest) throw new Error('Invalid EPUB reading order.')
  const indices = new Map(readingOrder.map(({ href }, index) => [href, index]))
  const publication = new Publication({
    manifest,
    fetcher: {
      links: () => manifest.readingOrder.items,
      get(link) {
        const index = indices.get(link.href)
        if (index === undefined) throw new Error('Unknown EPUB chapter.')
        return new Chapter(link, book.sections[index]!)
      },
      close() {},
    },
  })
  const positions = readingOrder.map(
    (item, index) =>
      new Locator({
        ...item,
        locations: new LocatorLocations({ position: index + 1, progression: 0, totalProgression: index / readingOrder.length }),
      }),
  )
  return { publication, positions, indices }
}
