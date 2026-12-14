import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calibreRows } from '../lib/calibre-opf.mjs'
import { importMetadataValue } from '../lib/bulk-metadata.mjs'
import { catalogRowIdentity } from '../lib/catalog-import-matches.mjs'

const opf2 = (metadata, extra = '') => `<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
${metadata}
  </metadata>${extra}
</package>`

const calibreSidecar = opf2(`
    <dc:identifier opf:scheme="calibre" id="calibre_id">412</dc:identifier>
    <dc:identifier opf:scheme="uuid" id="uuid_id">0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e</dc:identifier>
    <dc:title>The Lighthouse Ledger</dc:title>
    <dc:creator opf:file-as="Marsh, Ada &amp; Reyes, Tomas" opf:role="aut">Ada Marsh</dc:creator>
    <dc:creator opf:role="aut">Tomas Reyes</dc:creator>
    <dc:creator opf:role="aut">ada marsh</dc:creator>
    <dc:creator opf:role="trl">Iris Vale</dc:creator>
    <dc:creator opf:role="nrt">Noel Fenn</dc:creator>
    <dc:contributor opf:file-as="calibre" opf:role="bkp">calibre (7.4.0) [https://calibre-ebook.com]</dc:contributor>
    <dc:date>2019-04-02T04:00:00+00:00</dc:date>
    <dc:description>&lt;div&gt;&lt;p&gt;A keeper&amp;rsquo;s &lt;b&gt;log&lt;/b&gt; &amp;amp; letters.&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;p&gt;Second&amp;nbsp;part&amp;#8230;&lt;br/&gt;next line&lt;/p&gt;&lt;/div&gt;</dc:description>
    <dc:publisher>Harbor &amp; Pine</dc:publisher>
    <dc:identifier opf:scheme="ISBN">978-0-306-40615-7</dc:identifier>
    <dc:identifier opf:scheme="GOOGLE">zyTCAlFPjgYC</dc:identifier>
    <dc:identifier opf:scheme="AMAZON">B00ABCDEFG</dc:identifier>
    <dc:identifier opf:scheme="MOBI-ASIN">B00HIJKLMN</dc:identifier>
    <dc:identifier opf:scheme="OPENLIBRARY">OL7353617M</dc:identifier>
    <dc:language>eng</dc:language>
    <dc:subject>Maritime</dc:subject>
    <dc:subject>History, Coastal</dc:subject>
    <dc:subject>maritime</dc:subject>
    <dc:subject>Letters</dc:subject>
    <meta name="calibre:author_link_map" content="{&quot;Ada Marsh&quot;: &quot;https://example.invalid/ada&quot;}"/>
    <meta name="calibre:series" content="Coast Keepers"/>
    <meta name="calibre:series_index" content="2.5"/>
    <meta name="calibre:rating" content="8"/>
    <meta name="calibre:timestamp" content="2024-01-05T18:22:10+00:00"/>
    <meta name="calibre:title_sort" content="Lighthouse Ledger, The"/>
    <meta name="calibre:user_metadata:#shelf" content="{&quot;#value#&quot;: &quot;private-shelf&quot;}"/>
    <meta name="calibre:user_categories" content="{&quot;Mine&quot;: []}"/>`,
`
  <guide>
    <reference type="cover" title="Cover" href="cover.jpg"/>
  </guide>`)

const reject = (files, status, pattern) =>
  assert.throws(() => calibreRows(files), error => {
    assert.equal(error.status, status)
    assert.match(error.message, pattern)
    assert.doesNotMatch(error.message, /secret-marker|<|>/)
    return true
  })

test('maps a Calibre metadata.opf sidecar to a catalog row', () => {
  const [row] = calibreRows([calibreSidecar])
  assert.deepEqual(row, {
    title: 'The Lighthouse Ledger',
    authors: ['Ada Marsh', 'Tomas Reyes'],
    narrators: ['Noel Fenn'], translators: ['Iris Vale'],
    tags: ['Maritime', 'Letters'],
    publisher: 'Harbor & Pine',
    language: 'eng',
    description: 'A keeper’s log & letters.\n\nSecond part…\nnext line',
    publishedYear: 2019,
    publishedDate: '2019-04-02',
    series: 'Coast Keepers',
    seriesIndex: 2.5,
    isbn13: '9780306406157',
    externalIds: { googleId: 'zyTCAlFPjgYC', openlibraryId: 'OL7353617M' },
  })
  const serialized = JSON.stringify(row)
  for (const leaked of ['B00ABCDEFG', 'B00HIJKLMN', 'cover.jpg', 'private-shelf', 'example.invalid', '412',
    '0f1e2d3c', 'calibre', 'alert', 'Lighthouse Ledger, The']) assert.ok(!serialized.includes(leaked), leaked)
})

test('produces rows the metadata import workflow accepts', () => {
  const [row] = calibreRows([calibreSidecar])
  const values = { ...row, seriesName: row.series, seriesNumber: row.seriesIndex, narrator: row.narrators,
    googleId: row.externalIds.googleId, openlibraryId: row.externalIds.openlibraryId }
  for (const key of ['title', 'authors', 'narrator', 'translators', 'tags', 'publisher', 'language', 'publishedDate', 'description',
    'seriesName', 'seriesNumber', 'isbn13', 'googleId', 'openlibraryId']) {
    assert.ok(importMetadataValue(key, values[key]), key)
  }
  const identity = catalogRowIdentity(row, 0)
  assert.equal(identity.title, 'The Lighthouse Ledger')
  assert.deepEqual(identity.authors, ['Ada Marsh', 'Tomas Reyes'])
  assert.equal(identity.identity.isbn, '9780306406157')
  assert.equal(identity.formats.size, 0)
})

test('reads OPF3 identifiers, refined roles and collections', () => {
  const [row] = calibreRows([`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:4f2b1d8e-1111-4222-8333-944455556666</dc:identifier>
    <dc:identifier>isbn:0-306-40615-2</dc:identifier>
    <dc:identifier>urn:isbn:9780306406150</dc:identifier>
    <dc:identifier>google:abc-DEF_123</dc:identifier>
    <dc:identifier>applebooks:1234567890</dc:identifier>
    <dc:identifier>amazon:B000000001</dc:identifier>
    <dc:title>Tidewater</dc:title>
    <dc:creator id="c1">Lena Brook</dc:creator>
    <meta refines="#c1" property="role" scheme="marc:relators">aut</meta>
    <dc:creator id="c2">Sam Ode</dc:creator>
    <meta refines="#c2" property="role" scheme="marc:relators">nrt</meta>
    <dc:language>en-GB</dc:language>
    <dc:date>1998</dc:date>
    <meta property="belongs-to-collection" id="s1">Estuary</meta>
    <meta refines="#s1" property="collection-type">series</meta>
    <meta refines="#s1" property="group-position">3</meta>
  </metadata>
</package>`])
  assert.deepEqual(row, {
    title: 'Tidewater', authors: ['Lena Brook'], narrators: ['Sam Ode'], tags: [], language: 'en-GB',
    publishedYear: 1998, series: 'Estuary', seriesIndex: 3, isbn10: '0306406152',
    externalIds: { googleId: 'abc-DEF_123', applebooksId: '1234567890' },
  })
})

test('drops Calibre placeholders and unverified values', () => {
  const [row] = calibreRows([opf2(`
    <dc:title>  Drift   Lines </dc:title>
    <dc:creator opf:role="aut">Unknown</dc:creator>
    <dc:date>0101-01-01T00:00:00+00:00</dc:date>
    <dc:language>und</dc:language>
    <dc:identifier opf:scheme="ISBN">9780306406158</dc:identifier>
    <dc:identifier opf:scheme="GOOGLE">bad id!</dc:identifier>
    <dc:identifier opf:scheme="OPENLIBRARY">12345</dc:identifier>
    <dc:subject>&lt;b&gt;bold&lt;/b&gt;</dc:subject>
    <dc:description>&lt;p&gt;&amp;#1;&amp;#xD800;&lt;/p&gt;</dc:description>
    <meta name="calibre:series" content="Tides"/>
    <meta name="calibre:series_index" content="lots"/>`)])
  assert.deepEqual(row, { title: 'Drift Lines', authors: [], narrators: [], tags: [], series: 'Tides', externalIds: {} })
})

test('keeps descriptions plain, bounded and linear to parse', () => {
  const long = 'word '.repeat(5000)
  const [row] = calibreRows([opf2(`<dc:title>Long</dc:title><dc:description><![CDATA[<p>${long}</p><style>p{}</style><script>x</script>]]></dc:description>`)])
  assert.ok(row.description.length > 9990 && row.description.length <= 10000)
  assert.doesNotMatch(row.description, /[<>]|p\{\}/)
  const started = performance.now()
  calibreRows([opf2(`<dc:title>Angles</dc:title><dc:description>${'&lt;script'.repeat(60000)}</dc:description>`)])
  assert.ok(performance.now() - started < 2000)
})

test('keeps only the year from impossible calendar dates', () => {
  const rows = calibreRows(['2020-13-45T00:00:00+00:00', '2021-02-30', '2022-06-15'].map(date =>
    opf2(`<dc:title>Dated</dc:title><dc:date>${date}</dc:date>`)))
  assert.deepEqual(rows.map(({ publishedYear, publishedDate }) => [publishedYear, publishedDate]),
    [[2020, undefined], [2021, undefined], [2022, '2022-06-15']])
})

test('recognizes narrator contributors and excludes guessed language and uncredited contributors', () => {
  const [row] = calibreRows([opf2(`<dc:title>Waves</dc:title>
    <dc:contributor>Unknown credit</dc:contributor><dc:contributor opf:role="nrt">Ada</dc:contributor>
    <dc:language>en</dc:language><meta name="calibre:fallback_language" content="en"/>`)])
  assert.deepEqual(row.narrators, ['Ada'])
  assert.deepEqual(row.authors, [])
  assert.equal(row.language, undefined)
  reject([opf2('<dc:title>Conflicting</dc:title>', '<metadata/>')], 400, /multiple metadata/)
})

test('returns rows in input order', () => {
  const rows = calibreRows(['One', 'Two', 'Three'].map(title => opf2(`<dc:title>${title}</dc:title>`)))
  assert.deepEqual(rows.map(row => row.title), ['One', 'Two', 'Three'])
})

test('rejects malformed and unsupported documents with the entry number', () => {
  const ok = opf2('<dc:title>Fine</dc:title>')
  reject([ok, '<package secret-marker'], 400, /file 2 is not well-formed XML/)
  reject([ok, ok, opf2('<dc:title>secret-marker</dc:title></metadata>')], 400, /file 3 is not well-formed/)
  reject([`<!DOCTYPE package [<!ENTITY a "secret-marker">]>${ok.replace(/^<\?xml[^>]*\?>/, '')}`], 400, /file 1 must not contain a DTD/)
  reject([ok.replace('Fine', '&ext;')], 400, /file 1 is not well-formed/)
  reject(['<html xmlns="http://www.w3.org/1999/xhtml"><body>secret-marker</body></html>'], 400, /file 1 is not an OPF package/)
  reject(['<package><metadata><title>secret-marker</title></metadata></package>'], 400, /file 1 is not an OPF package/)
  reject(['<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest/></package>'], 400, /file 1 has no OPF metadata/)
  reject([opf2('<dc:creator>secret-marker</dc:creator>')], 400, /file 1 has no title/)
  reject([opf2(`<dc:title>${'t'.repeat(301)}</dc:title>`)], 400, /file 1 has a title longer/)
  reject([ok.replace("encoding='utf-8'", "encoding='ISO-8859-1'")], 400, /file 1 must be UTF-8/)
  reject([ok, ok.replace('<dc:title>', '<x:title>')], 400, /file 2 is not well-formed/)
  reject([ok, 42], 400, /file 2 must be XML text/)
  reject([''], 400, /file 1 must be XML text/)
  reject([ok, 'secret-marker\ud800'], 400, /file 2 must be UTF-8/)
  reject(['secret-marker'], 400, /file 1 is not well-formed/)
})

test('bounds file counts, sizes, depth and node counts', () => {
  const ok = opf2('<dc:title>Fine</dc:title>')
  reject([], 400, /between 1 and 500/)
  reject({ files: [ok] }, 400, /between 1 and 500/)
  reject(Array(501).fill(ok), 413, /between 1 and 500/)
  assert.equal(calibreRows(Array(500).fill(ok)).length, 500)
  reject([ok, opf2(`<dc:title>Big</dc:title><!--${'x'.repeat(1024 ** 2)}-->`)], 413, /file 2 is larger than 1 MiB/)
  reject([ok, opf2(`<dc:title>Wide</dc:title><dc:description>${'é'.repeat(524500)}</dc:description>`)], 413, /file 2 is larger than 1 MiB/)
  const near = opf2(`<dc:title>Near</dc:title><!--${'x'.repeat(1024 ** 2 - 1000)}-->`)
  assert.equal(calibreRows(Array(8).fill(near)).length, 8)
  reject(Array(9).fill(near), 413, /file 9 exceeds the 8 MiB total/)
  reject([opf2(`<dc:title>Deep</dc:title>${'<meta>'.repeat(20)}${'</meta>'.repeat(20)}`)], 413, /file 1 is nested too deeply/)
  reject([ok, opf2(`<dc:title>Many</dc:title>${'<meta name="a" content="b"/>'.repeat(20001)}`)], 413, /file 2 has too many XML nodes/)
})
