import { test } from 'node:test'
import assert from 'node:assert/strict'
import { opdsIndexer } from '../lib/acquisition-opds.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const auth = 'Bearer catalog-secret-token'
const base = {
  id: 'gutenberg', name: 'Open Catalog', url: 'https://books.lan/opds/search?q={searchTerms}&lang=en', authorization: auth,
}
const openAccess = 'http://opds-spec.org/acquisition/open-access'

const rejects = (promise, status, code) => assert.rejects(promise, (error) =>
  error instanceof HTTPError && error.status === status && (!code || error.code === code) && !error.message.includes(auth))

const json = (value, { status = 200, type = 'application/opds+json', headers = {} } = {}) =>
  new Response(typeof value === 'string' ? value : JSON.stringify(value), { status, headers: { 'content-type': type, ...headers } })

const publication = (identifier, title, links) => ({ metadata: { ...(identifier ? { identifier } : {}), title }, links })
const link = (href, type, rel = openAccess, extra = {}) => ({ rel, href, type, ...extra })

function setup(config = {}, respond = () => json({ publications: [] })) {
  const calls = []
  let feed = respond
  async function fetcher(href, init) {
    calls.push({ url: new URL(href), init })
    return feed(new URL(href), init)
  }
  const client = opdsIndexer({ ...base, ...config }, { fetcher })
  return { client, calls, serve: (next) => { feed = next } }
}

test('validates configuration with a static message', () => {
  for (const bad of [
    { url: 'https://books.lan/opds/search' },
    { url: 'https://books.lan/{searchTerms}/search?x=1' },
    { url: 'https://books.lan/search?q={searchTerms}&t={searchTerms}' },
    { url: 'https://books.lan/search?q={searchTerms}&p={startPage}' },
    { url: 'https://books.lan/search?q={searchTerms}#x' },
    { url: 'ftp://books.lan/search?q={searchTerms}' },
    { url: 'https://user:pass@books.lan/search?q={searchTerms}' },
    { id: 'a b' }, { name: ' ' }, { authorization: 'Bearer x\ny' }, { authorization: 42 },
    { mediaOrigins: 'https://cdn.lan' }, { mediaOrigins: ['https://cdn.lan/path'] }, { mediaOrigins: ['ftp://cdn.lan'] },
    { mediaOrigins: ['*.cdn.lan'] },
  ]) assert.throws(() => opdsIndexer({ ...base, ...bad }), (error) =>
    error.status === 400 && error.message === 'Invalid OPDS catalog configuration')
  const client = opdsIndexer({ ...base, authorization: undefined, mediaOrigins: ['https://cdn.lan'] })
  assert.deepEqual(Object.keys(client).sort(), ['descriptor', 'id', 'name', 'search', 'type'])
  assert.equal(client.type, 'opds2')
})

test('substitutes encoded search terms once and sends credentials only to the catalog', async () => {
  const { client, calls } = setup()
  assert.deepEqual(await client.search({ query: '  War &   Peace\n', kind: 'ebook' }), [])
  const [call] = calls
  assert.equal(call.url.origin + call.url.pathname, 'https://books.lan/opds/search')
  assert.equal(call.url.searchParams.get('q'), 'War & Peace')
  assert.equal(call.url.searchParams.get('lang'), 'en')
  assert.equal(call.init.redirect, 'manual')
  assert.equal(call.init.credentials, 'omit')
  assert.equal(call.init.headers.authorization, auth)
  assert.match(call.init.headers.accept, /application\/opds\+json/)
  await assert.rejects(client.search({ query: ' ', kind: 'ebook' }), (error) => error.status === 400)
  await assert.rejects(client.search({ query: 'x'.repeat(161), kind: 'ebook' }), (error) => error.status === 400)
  await assert.rejects(client.search({ query: 'War', kind: 'comic' }), (error) => error.status === 400)
  assert.equal(calls.length, 1)
  const standard = setup({ url: 'https://books.lan/opds/search{?query}' })
  await standard.client.search({ query: 'Été & hiver', kind: 'ebook' })
  assert.equal(standard.calls[0].url.searchParams.get('query'), 'Été & hiver')
})

test('returns persistable results from publications and groups without media URLs or credentials', async () => {
  const feed = {
    metadata: { title: 'Search' },
    publications: [
      publication('urn:isbn:9780000000001', 'Middlemarch', [
        link('/media/middlemarch.epub?sig=abc', 'application/epub+zip'),
        link('/media/middlemarch.pdf?sig=abc', 'application/pdf', ['http://opds-spec.org/acquisition']),
        link('/covers/m.jpg', 'image/jpeg', 'http://opds-spec.org/image'),
      ]),
    ],
    groups: [
      { metadata: { title: 'Navigation' }, navigation: [{ href: '/nav', title: 'More', type: 'application/opds+json' }] },
      { metadata: { title: 'Popular' }, publications: [
        publication('urn:isbn:9780000000002', { en: 'Persuasion', fr: 'Persuasion' }, [
          link('https://books.lan/files/persuasion', 'application/octet-stream'),
          link('https://books.lan/files/persuasion.epub', 'application/octet-stream'),
        ]),
        publication('urn:isbn:9780000000001', 'Middlemarch', [link('/media/middlemarch.epub?sig=abc', 'application/epub+zip')]),
      ] },
    ],
  }
  const { client } = setup({}, () => json(feed))
  const results = await client.search({ query: 'classic', kind: 'ebook' })
  assert.deepEqual(results.map((r) => r.title), ['Middlemarch', 'Middlemarch', 'Persuasion'])
  for (const result of results) {
    assert.deepEqual(Object.keys(result).sort(), ['format', 'id', 'query', 'title'])
    assert.match(result.id, /^[0-9a-f]{32}$/)
    assert.equal(result.query, 'classic')
    const stored = JSON.stringify(result)
    assert.ok(!stored.includes('sig=') && !stored.includes('books.lan') && !stored.includes(auth))
  }
  assert.equal(new Set(results.map((r) => r.id)).size, 3)
  assert.deepEqual(await client.search({ query: 'classic', kind: 'audiobook' }), [])
})

test('keeps ids stable when signed media URLs rotate and resolves the same edition', async () => {
  let signature = 'first'
  const feed = () => json({ publications: [
    publication('urn:uuid:edition-1', 'Emma', [
      link(`https://cdn.lan/e/emma.epub?sig=${signature}`, 'application/epub+zip'),
      link(`https://cdn.lan/e/emma.mobi?sig=${signature}`, 'application/x-mobipocket-ebook'),
    ]),
  ] })
  const { client, calls } = setup({ mediaOrigins: ['https://cdn.lan'] }, feed)
  const [epub] = await client.search({ query: 'Emma', kind: 'ebook' })
  const saved = JSON.parse(JSON.stringify(epub))
  signature = 'second'
  const resolved = await client.descriptor({ ...saved, kind: 'ebook' })
  assert.deepEqual(resolved, { url: 'https://cdn.lan/e/emma.epub?sig=second', format: 'epub', headers: {} })
  assert.equal(calls.at(-1).url.searchParams.get('q'), 'Emma')
})

test('binds identifier-free publications to their complete media URL without saving it', async () => {
  let signature = 'a'
  const { client } = setup({}, () => json({ publications: [
    publication(null, 'Untitled Dawn', [link(`/m/dawn.m4b?token=${signature}`, 'audio/x-m4b')]),
  ] }))
  const [result] = await client.search({ query: 'Dawn', kind: 'audiobook' })
  assert.deepEqual(await client.descriptor({ ...result, kind: 'audiobook' }),
    { url: 'https://books.lan/m/dawn.m4b?token=a', format: 'm4b', headers: { authorization: auth } })
  signature = 'b'
  await rejects(client.descriptor({ ...result, kind: 'audiobook' }), 404, 'missing')
  const [updated] = await client.search({ query: 'Dawn', kind: 'audiobook' })
  assert.notEqual(result.id, updated.id)
  assert.ok(!JSON.stringify(updated).includes('token='))
})

test('forwards authorization only to the catalog origin', async () => {
  const { client } = setup({ mediaOrigins: ['https://cdn.lan'] }, () => json({ publications: [
    publication('a', 'Local', [link('/f/local.epub', 'application/epub+zip')]),
    publication('b', 'Remote', [link('https://cdn.lan/f/remote.epub', 'application/epub+zip')]),
  ] }))
  const [local, remote] = await client.search({ query: 'x', kind: 'ebook' })
  assert.deepEqual((await client.descriptor({ ...local, kind: 'ebook' })).headers, { authorization: auth })
  assert.deepEqual((await client.descriptor({ ...remote, kind: 'ebook' })).headers, {})
  const anonymous = setup({ authorization: undefined }, () => json({ publications: [
    publication('a', 'Local', [link('/f/local.epub', 'application/epub+zip')]),
  ] }))
  const [entry] = await anonymous.client.search({ query: 'x', kind: 'ebook' })
  assert.deepEqual((await anonymous.client.descriptor({ ...entry, kind: 'ebook' })).headers, {})
  assert.equal(anonymous.calls[0].init.headers.authorization, undefined)
})

test('skips unsafe URLs, transactions, licenses and incompatible formats', async () => {
  const { client } = setup({ mediaOrigins: ['https://cdn.lan'] }, () => json({ publications: [
    publication('1', 'Elsewhere', [link('https://evil.lan/a.epub', 'application/epub+zip')]),
    publication('2', 'Userinfo', [link('https://u:p@books.lan/a.epub', 'application/epub+zip')]),
    publication('3', 'Script', [link('javascript:alert(1)', 'application/epub+zip')]),
    publication('4', 'Data', [link('data:application/epub+zip;base64,AA==', 'application/epub+zip')]),
    publication('5', 'Insecure CDN', [link('http://cdn.lan/a.epub', 'application/epub+zip')]),
    publication('6', 'Borrow', [link('/a.epub', 'application/epub+zip', 'http://opds-spec.org/acquisition/borrow')]),
    publication('7', 'Buy', [link('/a.epub', 'application/epub+zip', ['http://opds-spec.org/acquisition', 'http://opds-spec.org/acquisition/buy'])]),
    publication('8', 'Sample', [link('/a.epub', 'application/epub+zip', 'http://opds-spec.org/acquisition/sample')]),
    publication('9', 'LCP', [link('/a.lcpl', 'application/vnd.readium.lcp.license.v1.0+json')]),
    publication('10', 'Adobe', [link('/a.acsm', 'application/vnd.adobe.adept+xml')]),
    publication('11', 'Indirect', [link('/a', 'application/vnd.readium.lcp.license.v1.0+json', openAccess,
      { properties: { indirectAcquisition: [{ type: 'application/epub+zip' }] } })]),
    publication('12', 'Priced', [link('/a.epub', 'application/epub+zip', 'http://opds-spec.org/acquisition',
      { properties: { price: { currency: 'USD', value: 3 } } })]),
    publication('13', 'Unavailable', [link('/a.epub', 'application/epub+zip', openAccess,
      { properties: { availability: { state: 'unavailable' } } })]),
    publication('14', 'Templated', [link('/a{?id}.epub', 'application/epub+zip', openAccess, { templated: true })]),
    publication('15', 'HTML', [link('/a.epub', 'text/html')]),
    publication('16', 'No extension', [link('/download/16', 'application/octet-stream')]),
    publication('17', 'No relation', [link('/a.epub', 'application/epub+zip', 'alternate')]),
    publication('18', 'Audio', [link('/a.mp3', 'audio/mpeg')]),
    publication('19', 'Webpub', [link('/a.json', 'application/webpub+json')]),
    publication('20', '', [link('/a.epub', 'application/epub+zip')]),
    { links: [link('/a.epub', 'application/epub+zip')] },
    publication('22', 'Kept', [link('/kept.EPUB', null), link('https://cdn.lan/kept.pdf', 'application/pdf; charset=binary')]),
  ] }))
  const results = await client.search({ query: 'x', kind: 'ebook' })
  assert.deepEqual(results.map((r) => [r.title, r.format]), [['Kept', 'epub'], ['Kept', 'pdf']])
  const formats = await Promise.all(results.map((r) => client.descriptor({ ...r, kind: 'ebook' })))
  assert.deepEqual(formats.map((f) => f.format), ['epub', 'pdf'])
})

test('omits ambiguous duplicates and rejects them on resolution', async () => {
  let ambiguous = false
  const { client } = setup({}, () => json({ publications: [
    publication('dup', 'Twin', [
      link('/a/twin.epub', 'application/epub+zip'),
      link('/a/twin.epub', 'application/epub+zip', 'http://opds-spec.org/acquisition'),
      ...(ambiguous ? [link('/b/twin-alt.epub', 'application/epub+zip')] : []),
    ]),
  ] }))
  const [result] = await client.search({ query: 'Twin', kind: 'ebook' })
  assert.ok(result)
  ambiguous = true
  assert.deepEqual(await client.search({ query: 'Twin', kind: 'ebook' }), [])
  await rejects(client.descriptor({ ...result, kind: 'ebook' }), 409, 'ambiguous')
})

test('reports a missing edition and validates descriptor input', async () => {
  const { client, serve } = setup({}, () => json({ publications: [publication('gone', 'Gone', [link('/g.epub', 'application/epub+zip')])] }))
  const [result] = await client.search({ query: 'Gone', kind: 'ebook' })
  serve(() => json({ publications: [] }))
  await rejects(client.descriptor({ ...result, kind: 'ebook' }), 404, 'missing')
  await rejects(client.descriptor({ ...result, kind: 'audiobook' }), 404, 'missing')
  await assert.rejects(client.descriptor({ ...result, id: 'nope', kind: 'ebook' }), (error) => error.status === 400)
  await assert.rejects(client.descriptor({ ...result, query: '', kind: 'ebook' }), (error) => error.status === 400)
  await assert.rejects(client.descriptor(), (error) => error.status === 400)
})

test('does not follow redirects and maps upstream failures to predictable statuses', async () => {
  const { client, serve } = setup()
  const search = () => client.search({ query: 'x', kind: 'ebook' })
  serve(() => new Response(null, { status: 302, headers: { location: 'https://evil.lan/' } }))
  await rejects(search(), 502, 'redirect')
  serve(() => json({}, { status: 401 }))
  await rejects(search(), 502, 'auth')
  serve(() => json({}, { status: 429 }))
  await rejects(search(), 429, 'limit')
  serve(() => json({}, { status: 500 }))
  await rejects(search(), 502, 'failed')
  serve(() => json('<feed/>', { type: 'application/atom+xml' }))
  await rejects(search(), 502, 'format')
  serve(() => json('{"publications": ['))
  await rejects(search(), 502, 'format')
  serve(() => json([]))
  await rejects(search(), 502, 'format')
  serve(() => json({ navigation: [] }))
  await rejects(search(), 502, 'format')
  serve(() => json({}, { headers: { 'content-length': String(3 * 1024 * 1024) } }))
  await rejects(search(), 502, 'size')
  serve(() => json(' '.repeat(2 * 1024 * 1024 + 1)))
  await rejects(search(), 502, 'size')
  serve(() => { throw new TypeError('fetch failed') })
  await rejects(search(), 504, 'unreachable')
  serve(() => json({ publications: [] }, { type: 'application/json; charset=utf-8' }))
  assert.deepEqual(await search(), [])
})

test('bounds traversal and result count', async () => {
  const many = (prefix, count) => Array.from({ length: count }, (_, i) =>
    publication(`${prefix}-${i}`, `${prefix} ${i}`, [link(`/${prefix}/${i}.epub`, 'application/epub+zip')]))
  const { client, serve } = setup({}, () => json({ publications: many('p', 150) }))
  assert.equal((await client.search({ query: 'x', kind: 'ebook' })).length, 100)
  const deep = { publications: [], groups: Array.from({ length: 60 }, (_, i) => ({ publications: many(`g${i}`, 1) })) }
  serve(() => json(deep))
  const titles = (await client.search({ query: 'x', kind: 'ebook' })).map((r) => r.title)
  assert.equal(titles.length, 50)
  assert.ok(!titles.includes('g50 0'))

  serve(() => json({ publications: many('g', 2) }))
  const [inside, beyond] = await client.search({ query: 'x', kind: 'ebook' })
  serve(() => json({ publications: many('p', 499), groups: [{ publications: many('g', 5) }] }))
  assert.equal((await client.descriptor({ ...inside, kind: 'ebook' })).url, 'https://books.lan/g/0.epub')
  await rejects(client.descriptor({ ...beyond, kind: 'ebook' }), 404, 'missing')
})

test('standalone OPDS searches match installed formats and keep Ogg Opus extensions', async () => {
  const links = [
    link('/all.flac', 'audio/flac'), link('/all.wav', 'audio/x-wav'), link('/all.ogg', 'audio/ogg'),
    link('/all.aac', 'audio/aac'), link('/all.opus', 'audio/ogg'), link('/all.mobi', 'application/x-mobipocket-ebook'),
    link('/all.cbr', 'application/vnd.comicbook-rar'), link('/all.epub', 'application/epub+zip'),
  ]
  const fetcher = async () => json({ publications: [publication('example', 'Example', links)] })
  const extensions = ['flac', 'wav', 'ogg', 'aac', 'opus']
  const localFormats = new Map(extensions.map(extension => [extension, 'AUDIOBOOK']))
  localFormats.set('epub', 'EPUB')
  const local = opdsIndexer(base, { fetcher, localFormats })
  const audio = { query: 'Example', kind: 'audiobook' }
  const ebooks = { ...audio, kind: 'ebook' }
  assert.deepEqual((await local.search(audio)).map(item => item.format), extensions)
  assert.deepEqual((await local.search(ebooks)).map(item => item.format), ['epub'])
  assert.deepEqual((await opdsIndexer(base, { fetcher }).search(audio)).map(item => item.format), ['opus'])
})
