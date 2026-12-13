import { describe, expect, it, vi } from 'vitest'
import { canUseReadium, chapterDocument, publicationFor } from './publication'

const html =
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title><link rel="stylesheet" href="blob:https://example.org/font" /></head><body><p id="intro">One</p><img src="blob:https://example.org/picture" alt="Map"/></body></html>'

function createSection() {
  return {
    chapterBlob: vi.fn<() => Promise<Blob>>(async () => new Blob([html])),
    unload: vi.fn<() => void>(),
  }
}

describe('Readium publication bridge', () => {
  it('retains spine order and reads just the requested chapter', async () => {
    const sections = Array.from({ length: 3 }, createSection)
    const { publication, positions, indices } = publicationFor({ sections, dir: 'rtl' })
    expect(positions.map((p) => p.locations.position)).toEqual([1, 2, 3])
    expect(indices.get(positions[1]!.href)).toBe(1)
    const chapter = publication.get(publication.readingOrder.items[1]!)
    const doc = await chapter.readAsXML()
    expect(doc?.getElementById('intro')?.textContent).toBe('One')
    expect(doc?.querySelector('link')?.getAttribute('href')).toBe('blob:https://example.org/font')
    expect(doc?.querySelector('img')?.getAttribute('src')).toBe('blob:https://example.org/picture')
    expect(sections[0]!.chapterBlob).not.toHaveBeenCalled()
    expect(sections[2]!.chapterBlob).not.toHaveBeenCalled()
    chapter.close()
    chapter.close()
    expect(sections[1]!.unload).toHaveBeenCalledTimes(1)
  })
  it('strips active content while retaining the original paragraph and fragment', () => {
    const doc = chapterDocument(
      html.replace('</body>', '<script>void 0</script><iframe src="about:blank"></iframe><p onclick="void 0"><a href="#intro">Top</a></p></body>'),
    )
    expect(doc.querySelector('script,iframe,[onclick]')).toBeNull()
    expect(doc.querySelector('a')?.getAttribute('href')).toBe('#intro')
    expect(doc.body.firstElementChild?.id).toBe('intro')
  })
  it('keeps synchronized books on the existing playback path', () => {
    const section = createSection()
    expect(canUseReadium({ sections: [section] })).toBe(true)
    expect(canUseReadium({ sections: [section, { ...section, mediaOverlay: {} }] })).toBe(false)
    expect(canUseReadium({ sections: [] })).toBe(false)
  })
})
