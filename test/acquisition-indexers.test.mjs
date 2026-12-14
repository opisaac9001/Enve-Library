import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indexer } from '../lib/acquisition-indexers.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const key = 'secret-api-key-0123'
const hash = '0123456789abcdef0123456789abcdef01234567'
const torrent = new TextEncoder().encode('d8:announce14:http://t.lan/a4:infod6:lengthi5e4:name4:book12:piece lengthi16384e6:pieces0:ee')
const nzb = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE nzb PUBLIC "-//newzBin//DTD NZB 1.1//EN" "http://www.newzbin.com/DTD/nzb/nzb-1.1.dtd">
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file poster="a" date="1" subject="book"><groups><group>alt.binaries.test</group></groups>
<segments><segment bytes="10" number="1">part1@example</segment></segments></file></nzb>`

const rejects = (promise, status, message) => assert.rejects(promise, (error) =>
  error instanceof HTTPError && error.status === status && (!message || message.test(error.message)) &&
  !error.message.includes(key))

const feed = (items, ns = 'torznab', uri = 'http://torznab.com/schemas/2015/feed') =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:${ns}="${uri}">` +
  `<channel><atom:link href="x" rel="self"/><title>Test</title>${items.join('')}</channel></rss>`

function setup(config = {}, routes = {}) {
  const calls = []
  async function fetcher(href, init) {
    const url = new URL(href)
    calls.push({ url, init })
    const route = routes[url.pathname]
    return route ? route(url, init) : new Response('missing', { status: 404 })
  }
  const client = indexer({
    id: 'prowlarr-1', name: 'Prowlarr', type: 'torznab', url: 'http://indexer.lan:9696/prowlarr/1/', apiKey: key, ...config,
  }, { fetcher })
  return { client, calls }
}

const xml = (body, status = 200) => () => new Response(body, { status, headers: { 'content-type': 'application/rss+xml' } })

test('validates configuration with static messages', () => {
  const base = { id: 'a', name: 'A', type: 'newznab', url: 'https://nz.lan', apiKey: key }
  for (const bad of [
    { type: 'rss' }, { url: 'ftp://nz.lan' }, { url: 'https://user:pass@nz.lan' }, { url: 'https://nz.lan/api?apikey=x' },
    { apiKey: '' }, { id: 'a b' }, { categories: [7020] }, { categories: { ebook: [] } }, { categories: { audiobook: ['3030'] } },
  ]) assert.throws(() => indexer({ ...base, ...bad }), (error) => error.status === 400 && error.message === 'Invalid indexer configuration')
  const client = indexer(base)
  assert.deepEqual(Object.keys(client).sort(), ['descriptor', 'id', 'name', 'search', 'type'])
})

test('searches the configured endpoint with protocol categories and proxy prefix', async () => {
  const { client, calls } = setup({}, { '/prowlarr/1/api': xml(feed([])) })
  assert.deepEqual(await client.search({ query: '  The   Long\nRoad ', kind: 'ebook' }), [])
  assert.deepEqual(await client.search({ query: 'Road', kind: 'audiobook' }), [])
  const [first, second] = calls
  assert.equal(first.url.origin + first.url.pathname, 'http://indexer.lan:9696/prowlarr/1/api')
  assert.equal(first.url.searchParams.get('t'), 'search')
  assert.equal(first.url.searchParams.get('q'), 'The Long Road')
  assert.equal(first.url.searchParams.get('cat'), '7020')
  assert.equal(first.url.searchParams.get('apikey'), key)
  assert.equal(first.url.searchParams.get('limit'), '100')
  assert.equal(first.init.redirect, 'manual')
  assert.equal(second.url.searchParams.get('cat'), '3030')

  const custom = setup({ url: 'http://jackett.lan:9117/api/v2.0/indexers/x/results/torznab/api', categories: { audiobook: [3030, 7030] } },
    { '/api/v2.0/indexers/x/results/torznab/api': xml(feed([])) })
  await custom.client.search({ query: 'x', kind: 'audiobook' })
  assert.equal(custom.calls[0].url.searchParams.get('cat'), '3030,7030')
})

test('rejects bad queries and kinds before any request', async () => {
  const { client, calls } = setup()
  await rejects(client.search({ query: '   ', kind: 'ebook' }), 400)
  await rejects(client.search({ query: 'x'.repeat(161), kind: 'ebook' }), 400)
  await rejects(client.search({ query: 'ok', kind: 'comic' }), 400)
  await rejects(client.search({ query: 42, kind: 'ebook' }), 400)
  assert.equal(calls.length, 0)
})

test('parses torznab items with namespaces, CDATA, entities and category predicates', async () => {
  const items = [
    `<item><title><![CDATA[Book <One> & Co]]></title><guid>g1</guid><size>1000</size><pubDate>Thu, 10 Dec 2026 05:12:00 +0000</pubDate>
      <enclosure url="http://indexer.lan:9696/prowlarr/1/download?apikey=${key}&amp;link=abc" length="1000" type="application/x-bittorrent"/>
      <torznab:attr name="category" value="7000"/><torznab:attr name="category" value="7020"/>
      <torznab:attr name="seeders" value="0"/>
      <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:${hash.toUpperCase()}&amp;dn=Book&amp;tr=http%3A%2F%2Ft.lan%2Fa&amp;ws=http%3A%2F%2Fseed.lan%2Fx&amp;tr=http%3A%2F%2Fu%3Ap%40t.lan%2F&amp;xs=http%3A%2F%2Fevil"/></item>`,
    `<item><title>Off origin magnet &#x2013; only</title><link>https://elsewhere.example/file.torrent</link>
      <torznab:attr name="category" value="7020"/><torznab:attr name="size" value="42"/>
      <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:AERUKZ4JVPG66AJDIVSYUPQTL2PSRRZT"/></item>`,
    `<item><title>Off origin, no magnet</title><link>https://elsewhere.example/file.torrent</link><torznab:attr name="category" value="7020"/></item>`,
    `<item><title>Wrong category</title><link>http://indexer.lan:9696/x</link><torznab:attr name="category" value="2000"/></item>`,
    `<item><title>No category</title><link>http://indexer.lan:9696/x</link></item>`,
    `<item><title>Other port</title><link>http://indexer.lan:9697/x</link><torznab:attr name="category" value="7020"/></item>`,
  ]
  const { client } = setup({}, { '/prowlarr/1/api': xml(feed(items)) })
  const results = await client.search({ query: 'book', kind: 'ebook' })
  assert.equal(results.length, 2)
  const [one, two] = results
  assert.equal(one.title, 'Book <One> & Co')
  assert.equal(one.bytes, 1000)
  assert.equal(one.seeders, 0)
  assert.equal(one.publishedAt, '2026-12-10T05:12:00.000Z')
  assert.match(one.id, /^[0-9a-f]{32}$/)
  assert.ok(!one.locator.includes(key))
  assert.equal(new URL(one.locator).searchParams.get('apikey'), '{apikey}')
  assert.equal(one.magnet, `magnet:?xt=urn:btih:${hash}&dn=Book&tr=${encodeURIComponent('http://t.lan/a')}`)
  assert.equal(two.title, 'Off origin magnet – only')
  assert.equal(two.bytes, 42)
  assert.equal(two.seeders, undefined)
  assert.equal(two.locator, two.magnet)
  assert.match(two.magnet, /^magnet:\?xt=urn:btih:[0-9a-f]{40}$/)

  const again = await client.search({ query: 'book', kind: 'ebook' })
  assert.deepEqual(again.map((entry) => entry.id), results.map((entry) => entry.id))
})

test('parses newznab feeds and drops magnets and off-origin links', async () => {
  const items = [
    `<item><title>NZB Book</title><guid isPermaLink="false">abc</guid>
      <enclosure url="https://nz.lan/api?t=get&amp;id=abc&amp;apikey=${key}" length="555" type="application/x-nzb"/>
      <newznab:attr name="category" value="3030"/></item>`,
    `<item><title>Magnet</title><link>magnet:?xt=urn:btih:${hash}</link><newznab:attr name="category" value="3030"/></item>`,
    `<item><title>Elsewhere</title><link>https://cdn.example/get</link><newznab:attr name="category" value="3030"/></item>`,
  ]
  const { client } = setup({ type: 'newznab', url: 'https://nz.lan' },
    { '/api': xml(feed(items, 'newznab', 'http://www.newznab.com/DTD/2010/feeds/attributes/')) })
  const results = await client.search({ query: 'book', kind: 'audiobook' })
  assert.equal(results.length, 1)
  assert.equal(results[0].bytes, 555)
  assert.equal(results[0].magnet, undefined)
  assert.equal(results[0].locator, 'https://nz.lan/api?t=get&id=abc&apikey=%7Bapikey%7D')
})

test('rejects hostile or malformed XML without expanding entities', async () => {
  const bodies = [
    `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&x;</title></item></channel></rss>`,
    `<rss><channel><item><title>&unknown;</title></item></channel></rss>`,
    `<rss><channel></rss>`,
    `<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel/></rss>`,
    `<rss><channel/></rss><rss/>`,
    '<rss>' + '<a>'.repeat(40) + '</a>'.repeat(40) + '</rss>',
  ]
  for (const body of bodies) {
    const { client } = setup({}, { '/prowlarr/1/api': xml(body) })
    await rejects(client.search({ query: 'x', kind: 'ebook' }), 502, /malformed XML/)
  }
})

test('maps upstream errors to static messages', async () => {
  const cases = [
    [xml('<error code="100" description="Incorrect user credentials apikey=' + key + '"/>'), 502, /API key/],
    [xml('<error code="500" description="Request limit reached"/>'), 429, /limit/],
    [xml('<feed/>'), 502, /invalid feed/],
    [() => new Response('', { status: 302, headers: { location: 'http://evil.example/' } }), 502, /redirect/],
    [() => new Response('nope', { status: 500 }), 502, /request failed/],
    [() => new Response('x', { headers: { 'content-length': String(3 * 1024 * 1024) } }), 502, /too large/],
    [() => { throw new Error('connect ECONNREFUSED ' + key) }, 504, /unreachable/],
    [() => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }) }, 504, /timed out/],
  ]
  for (const [route, status, message] of cases) {
    const { client } = setup({}, { '/prowlarr/1/api': route })
    await rejects(client.search({ query: 'x', kind: 'ebook' }), status, message)
  }
})

test('caps streamed bodies without a content length', async () => {
  const chunk = new Uint8Array(1024 * 1024)
  const route = () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(chunk) },
  }))
  const { client } = setup({}, { '/prowlarr/1/api': route })
  await rejects(client.search({ query: 'x', kind: 'ebook' }), 502, /too large/)
})

test('fetches torrents only from the configured origin and restores the key', async () => {
  const { client, calls } = setup({}, {
    '/prowlarr/1/download': () => new Response(torrent),
    '/prowlarr/1/bad': () => new Response('<html>blocked</html>'),
    '/prowlarr/1/magnet': () => new Response(null, { status: 301, headers: { location: `magnet:?xt=urn:btih:${hash}&ws=http://seed` } }),
    '/prowlarr/1/hop': () => new Response(null, { status: 302, headers: { location: 'http://indexer.lan:9696/prowlarr/1/download' } }),
  })
  const locator = 'http://indexer.lan:9696/prowlarr/1/download?apikey=%7Bapikey%7D&link=abc'
  const result = await client.descriptor({ locator })
  assert.equal(result.format, 'torrent')
  assert.deepEqual(result.data, torrent)
  assert.equal(calls[0].url.searchParams.get('apikey'), key)
  assert.equal(calls[0].init.redirect, 'manual')

  assert.deepEqual(await client.descriptor({ locator: 'http://indexer.lan:9696/prowlarr/1/magnet' }),
    { format: 'magnet', data: `magnet:?xt=urn:btih:${hash}` })
  await rejects(client.descriptor({ locator: 'http://indexer.lan:9696/prowlarr/1/hop' }), 502, /redirect/)
  await rejects(client.descriptor({ locator: 'http://indexer.lan:9696/prowlarr/1/bad' }), 502, /invalid torrent/)

  const before = calls.length
  for (const bad of ['https://indexer.lan:9696/x', 'http://indexer.lan/x', 'http://other.lan:9696/x',
    'http://u:p@indexer.lan:9696/x', 'file:///etc/passwd', 'javascript:alert(1)', '', 'magnet:?xt=urn:btih:nothex']) {
    await rejects(client.descriptor({ locator: bad }), 400)
  }
  await rejects(client.descriptor({}), 400)
  assert.equal(calls.length, before)

  assert.deepEqual(await client.descriptor({ locator: `magnet:?xt=urn:btih:${hash}&as=http://x&x.pe=1.2.3.4:5` }),
    { format: 'magnet', data: `magnet:?xt=urn:btih:${hash}` })
})

test('rejects conflicting or missing BTIH magnets', async () => {
  const { client } = setup()
  await rejects(client.descriptor({ locator: `magnet:?xt=urn:btih:${hash}&xt=urn:btih:${'f'.repeat(40)}` }), 400)
  await rejects(client.descriptor({ locator: 'magnet:?xt=urn:btmh:1220' + 'a'.repeat(64) }), 400)
})

test('newznab descriptors return validated NZB text and never magnets', async () => {
  const { client } = setup({ type: 'newznab', url: 'https://nz.lan/' }, {
    '/api': (url) => url.searchParams.get('id') === 'abc'
      ? new Response(nzb, { headers: { 'content-type': 'application/x-nzb' } })
      : new Response('<error code="300" description="No such item"/>'),
    '/redirect': () => new Response(null, { status: 302, headers: { location: `magnet:?xt=urn:btih:${hash}` } }),
  })
  const result = await client.descriptor({ locator: 'https://nz.lan/api?t=get&id=abc&apikey=%7Bapikey%7D' })
  assert.deepEqual(result, { format: 'nzb', data: nzb })
  await rejects(client.descriptor({ locator: 'https://nz.lan/api?t=get&id=zzz' }), 502, /error/)
  await rejects(client.descriptor({ locator: 'https://nz.lan/redirect' }), 502, /redirect/)
  await rejects(client.descriptor({ locator: `magnet:?xt=urn:btih:${hash}` }), 400)
})

test('torrent validation requires a complete bencoded dictionary with info', async () => {
  const bodies = ['d4:infod1:ai1eee', 'd4:name1:xe', 'd4:infoi1ee', 'd4:infod1:ai01eee', 'd4:infod1:ai1eeeX', 'd4:info']
  const valid = bodies.map(() => false)
  valid[0] = true
  for (const [index, body] of bodies.entries()) {
    const { client } = setup({}, { '/t': () => new Response(body) })
    const promise = client.descriptor({ locator: 'http://indexer.lan:9696/t' })
    if (valid[index]) assert.equal((await promise).format, 'torrent')
    else await rejects(promise, 502, /invalid torrent/)
  }
})
