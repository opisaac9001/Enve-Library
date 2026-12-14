import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SaxesParser } from 'saxes'
import { fictionBook } from '../lib/fictionbook.mjs'

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)])
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

const fb2 = (description, bodies, binaries = '') => `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description>${description}</description>${bodies}${binaries}</FictionBook>`

const description = `<title-info>
<genre>sf_fantasy</genre>
<author><first-name>Anna</first-name><middle-name>K.</middle-name><last-name>Smith</last-name></author>
<author><nickname>Quill</nickname></author>
<book-title>The  Glass
 Road</book-title>
<annotation><p>First line.</p><p>Second line.</p></annotation>
<keywords>roads, glass</keywords>
<coverpage><image l:href="#cover.png"/></coverpage>
<lang>en</lang>
<translator><first-name>Ivan</first-name><last-name>Petrov</last-name></translator>
<sequence name="Shards &amp; Light" number="3"/>
</title-info>
<document-info><id>doc-42</id><date value="2020-02-03">Feb 2020</date></document-info>
<publish-info><publisher>Example Press</publisher><year>2019</year><isbn>978-0-306-40615-7</isbn></publish-info>`

const bodies = `<body>
<title><p>The Glass Road</p></title>
<epigraph><p>Quoted.</p><text-author>Someone</text-author></epigraph>
<section id="part 1"><title><p>Part One</p></title>
  <section id="ch1"><title><p>Chapter 1</p><p>Arrival</p></title>
    <p onclick="steal()">Text with a note<a l:href="#n1" type="note">[1]</a> and <emphasis>style</emphasis>.</p>
    <p>Again<a l:href="#n1" type="note">[1]</a>, see <a l:href="#ch2">next</a>, <a l:href="javascript:alert(1)">bad</a>, <a l:href="https://example.com/?a=1&amp;b=2">site</a>.</p>
    <image l:href="#pic.png" alt="A picture"/>
    <image l:href="#vector.svg"/>
    <image l:href="http://tracker.invalid/pixel.png"/>
    <script>alert(2)</script>
    <poem><title><p>Song</p></title><stanza><v>Line one</v><v>Line two</v></stanza><text-author>Poet</text-author></poem>
    <table><tr><th colspan="2">Head</th></tr><tr><td rowspan="x">a</td><td>b</td></tr></table>
  </section>
  <section id="ch2"><title><p>Chapter 2</p></title>
    <section><title><p>Scene</p></title><p>Opening.</p><section><title><p>Beat</p></title><p>Nested beat.</p></section></section>
  </section>
</section>
</body>
<body name="notes">
<title><p>Notes</p></title>
<section id="n1"><title><p>1</p></title><p>The note text.</p></section>
<section id="n2"><title><p>2</p></title><p>Unreferenced.</p></section>
</body>`

const binaries = `<binary id="cover.png" content-type="image/jpeg">${png.toString('base64')}</binary>
<binary id="pic.png" content-type="image/png">${png.toString('base64').replace(/(.{8})/g, '$1\n')}</binary>
<binary id="vector.svg" content-type="image/svg+xml">${svg.toString('base64')}</binary>`

function wellFormed(name, data) {
  const parser = new SaxesParser({ xmlns: true })
  assert.doesNotThrow(() => parser.write(data).close(), name)
}

function convert(source) {
  const entries = fictionBook(Buffer.isBuffer(source) ? source : Buffer.from(source))
  const files = new Map(entries.map((entry) => [entry.name, entry.data]))
  assert.equal(files.size, entries.length)
  return { entries, files }
}

function rejects(source, pattern) {
  assert.throws(() => fictionBook(Buffer.from(source)), (error) => error.status === 422 && pattern.test(error.message))
}

test('converts structure, notes, images and metadata into a self-contained EPUB package', () => {
  const { entries, files } = convert(fb2(description, bodies, binaries))
  assert.equal(entries[0].name, 'OEBPS/content.opf')
  assert.ok(entries.every((entry) => entry.name.startsWith('OEBPS/') && (typeof entry.data === 'string' || Buffer.isBuffer(entry.data))))
  for (const [name, data] of files) if (/\.(?:opf|xhtml)$/.test(name)) wellFormed(name, data)

  const opf = files.get('OEBPS/content.opf')
  assert.match(opf, /<dc:identifier id="book-id">doc-42<\/dc:identifier>/)
  assert.match(opf, /<dc:identifier>urn:isbn:9780306406157<\/dc:identifier>/)
  assert.match(opf, /<dc:title>The Glass Road<\/dc:title>/)
  assert.match(opf, /<dc:creator id="creator1">Anna K\. Smith<\/dc:creator>/)
  assert.match(opf, /property="file-as">Smith, Anna K\.</)
  assert.match(opf, /<dc:creator id="creator2">Quill<\/dc:creator>/)
  assert.match(opf, /<dc:contributor id="contributor1">Ivan Petrov<\/dc:contributor>/)
  assert.match(opf, /<meta property="belongs-to-collection" id="series">Shards &amp; Light<\/meta>/)
  assert.match(opf, /property="group-position">3</)
  assert.match(opf, /<dc:subject>sf_fantasy<\/dc:subject>/)
  assert.match(opf, /<dc:subject>glass<\/dc:subject>/)
  assert.match(opf, /<dc:description>First line\.\n\nSecond line\.<\/dc:description>/)
  assert.match(opf, /<dc:date>2019<\/dc:date>/)
  assert.match(opf, /<dc:language>en<\/dc:language>/)
  assert.match(opf, /dcterms:modified">2020-02-03T00:00:00Z</)
  assert.match(opf, /href="img\/0002\.png" media-type="image\/png" properties="cover-image"/)
  assert.match(opf, /<meta name="cover" content="img2"\/>/)
  assert.match(opf, /<itemref idref="cover"\/>\n<itemref idref="text1"\/>/)

  const images = entries.filter((entry) => entry.name.startsWith('OEBPS/img/'))
  assert.deepEqual(images.map((entry) => entry.name), ['OEBPS/img/0001.png', 'OEBPS/img/0002.png'])
  assert.ok(images.every((entry) => entry.data.equals(png)))

  const nav = files.get('OEBPS/nav.xhtml')
  assert.match(nav, /<li><a href="c0002\.xhtml">Part One<\/a><ol><li><a href="c0003\.xhtml">Chapter 1 Arrival<\/a><\/li><li><a href="c0004\.xhtml">Chapter 2<\/a><ol><li><a href="c0005\.xhtml">Scene<\/a><ol><li><a href="c0005\.xhtml#s\d+">Beat<\/a><\/li><\/ol><\/li><\/ol><\/li><\/ol><\/li>/)
  assert.match(nav, /<a href="c0006\.xhtml">Notes<\/a>/)

  const text = [...files].filter(([name]) => name.endsWith('.xhtml')).map(([, data]) => data).join('\n')
  for (const unsafe of ['<script', 'onclick', 'javascript:', 'tracker.invalid', 'svg', 'steal()']) assert.ok(!text.includes(unsafe), unsafe)
  assert.ok(!text.includes('\0'))

  const chapter = files.get('OEBPS/c0003.xhtml')
  assert.match(chapter, /<h2 id="f\d+">Chapter 1<br\/>Arrival<\/h2>/)
  assert.match(chapter, /<a id="r1" epub:type="noteref" role="doc-noteref" href="c0006\.xhtml#(f\d+)">\[1\]<\/a>/)
  assert.match(chapter, /<a id="r2" epub:type="noteref"/)
  assert.match(chapter, /<a href="c0004\.xhtml#f\d+">next<\/a>/)
  assert.match(chapter, /, bad, <a href="https:\/\/example\.com\/\?a=1&amp;b=2">site<\/a>/)
  assert.match(chapter, /<em>style<\/em>/)
  assert.match(chapter, /<div class="image"><img src="img\/0001\.png" alt="A picture"\/><\/div>/)
  assert.match(chapter, /<p>alert\(2\)<\/p>/)
  assert.match(chapter, /<div class="poem">\n<div class="title">Song<\/div>\n<div class="stanza">\n<p class="v">Line one<\/p>/)
  assert.match(chapter, /<th colspan="2">Head<\/th>/)
  assert.match(chapter, /<td>a<\/td>/)

  const notes = files.get('OEBPS/c0006.xhtml')
  const target = /href="c0006\.xhtml#(f\d+)"/.exec(chapter)[1]
  assert.match(notes, new RegExp(`<aside epub:type="footnote" role="doc-footnote" id="${target}">`))
  assert.match(notes, /<a role="doc-backlink" href="c0003\.xhtml#r1">/)
  assert.equal(notes.match(/doc-backlink/g).length, 1)
  assert.match(files.get('OEBPS/c0001.xhtml'), /<div class="title">The Glass Road<\/div>\n<blockquote class="epigraph">/)
})

test('output is deterministic', () => {
  const source = Buffer.from(fb2(description, bodies, binaries))
  assert.deepEqual(fictionBook(source), fictionBook(source))
})

test('decodes declared legacy encodings and UTF-16', () => {
  const title = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
  const legacy = Buffer.concat([
    Buffer.from('<?xml version="1.0" encoding="windows-1251"?><FictionBook><description><title-info><book-title>'),
    title,
    Buffer.from('</book-title><lang>ru</lang></title-info></description><body><section><p>'),
    title,
    Buffer.from('</p></section></body></FictionBook>'),
  ])
  const { files } = convert(legacy)
  assert.match(files.get('OEBPS/content.opf'), /<dc:title>Привет<\/dc:title>/)
  assert.match(files.get('OEBPS/c0001.xhtml'), /<p>Привет<\/p>/)

  const utf16 = Buffer.from('﻿<?xml version="1.0" encoding="UTF-16"?><FictionBook><body><section><p>Grüße</p></section></body></FictionBook>', 'utf16le')
  assert.match(convert(utf16).files.get('OEBPS/c0001.xhtml'), /<p>Grüße<\/p>/)
})

test('splits long flat sections and resolves links across the split', () => {
  const filler = 'word '.repeat(60)
  const paragraphs = Array.from({ length: 2000 }, (_, index) => `<p id="p${index}">${filler}</p>`).join('')
  const source = fb2('<title-info><book-title>Long</book-title></title-info>',
    `<body><section><title><p>Only</p></title><p><a l:href="#p1999">jump</a></p>${paragraphs}</section></body>`)
  const { entries, files } = convert(source)
  const documents = entries.filter((entry) => /c\d+\.xhtml$/.test(entry.name))
  assert.ok(documents.length > 1)
  assert.ok(documents.every((entry) => entry.data.length < 400 * 1024))
  const last = documents.at(-1).name.slice('OEBPS/'.length)
  const [, href] = /<a href="([^"]+)">jump<\/a>/.exec(files.get('OEBPS/c0001.xhtml'))
  assert.equal(href.split('#')[0], last)
  assert.match(files.get(`OEBPS/${last}`), new RegExp(`<p id="${href.split('#')[1]}">`))
  assert.match(files.get('OEBPS/nav.xhtml'), /<a href="c0001\.xhtml">Only<\/a>/)
})

test('fills required package fields for sparse books', () => {
  const { files } = convert('<FictionBook><body><p>Loose</p></body></FictionBook>')
  const opf = files.get('OEBPS/content.opf')
  assert.match(opf, /<dc:identifier id="book-id">urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}</)
  assert.match(opf, /<dc:title>Untitled<\/dc:title>/)
  assert.match(opf, /<dc:language>und<\/dc:language>/)
  assert.match(files.get('OEBPS/nav.xhtml'), /<a href="c0001\.xhtml">Untitled<\/a>/)
  assert.match(files.get('OEBPS/c0001.xhtml'), /<p>Loose<\/p>/)
})

test('rejects unreadable or unsafe input with 422', () => {
  rejects('<?xml version="1.0"?><!DOCTYPE FictionBook [<!ENTITY x "y">]><FictionBook><body/></FictionBook>', /DTD/)
  rejects('<html><body/></html>', /could not be read/)
  rejects('<FictionBook><body/></FictionBook>', /could not be read/)
  rejects('<FictionBook><description/></FictionBook>', /no body/)
  rejects('<FictionBook><body><p>open</body></FictionBook>', /could not be read/)
  rejects('PK\x03\x04zipped', /zipped/i)
  rejects('<?xml version="1.0" encoding="x-unknown-charset"?><FictionBook/>', /encoding/)
  rejects(`<FictionBook><body>${'<section>'.repeat(200)}</body></FictionBook>`, /too complex/)
  assert.throws(() => fictionBook(Buffer.alloc(0)), (error) => error.status === 422)
})
