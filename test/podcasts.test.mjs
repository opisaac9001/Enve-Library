import assert from 'node:assert/strict'
import { test } from 'node:test'
import { podcastFeed } from '../lib/podcast-feed.mjs'
import { podcastAddressAllowed, podcastHttp } from '../lib/podcast-http.mjs'

test('RSS understands alternate audio fields, nested descriptions and duplicate IDs', () => {
  const xml = `<rss><channel><title>Walk &amp; Talk</title><itunes:author>Jo</itunes:author>
    <item><guid>1</guid><title>One</title><description><![CDATA[<p>Old &amp; new</p>]]></description>
      <itunes:duration>1:09:02</itunes:duration><media:content type="audio/mpeg" url="../a.mp3"/></item>
    <item><guid>1</guid><title>Duplicate</title><enclosure url="/other.mp3"/></item>
    <item><guid>2</guid><title>Duplicate file</title><enclosure url="/a.mp3"/></item>
    <item><title>Image</title><enclosure type="image/jpeg" url="/cover.jpg"/></item>
    <item><title>New</title><pubDate>Fri, 25 Dec 2020 12:00:00 GMT</pubDate><enclosure url="two.mp3"/></item>
    </channel></rss>`
  const feed = podcastFeed(xml, 'https://example.org/podcast/feed')
  assert.equal(feed.title, 'Walk & Talk')
  assert.equal(feed.author, 'Jo')
  assert.deepEqual(feed.episodes.map(item => item.title), ['New', 'One'])
  assert.equal(feed.episodes[1].durationMs, 4142000)
  assert.equal(feed.episodes[1].description, 'Old & new')
  assert.equal(feed.episodes[1].url, 'https://example.org/a.mp3')
  assert.equal(feed.episodes[0].url, 'https://example.org/podcast/two.mp3')
})

test('Atom episodes resolve relative audio enclosures and reject invalid documents', () => {
  const parse = xml => podcastFeed(xml, 'https://example.org/feed')
  const feed = parse(`<feed><title>History</title><author><name>Alex</name></author>
    <entry><id>urn:a</id><title>Episode 1</title><summary>Stories</summary>
      <link rel="enclosure" type="audio/mp4" href="episode.m4a"/></entry></feed>`)
  assert.equal(feed.author, 'Alex')
  assert.equal(feed.episodes[0].url, 'https://example.org/episode.m4a')
  for (const bad of ['<rss>', '<!DOCTYPE rss><rss/>', '<html />', '<rss><channel><title>Missing</title></channel></rss>',
    '<feed><title>T</title><entry><title>A</title><link rel="enclosure" href="file:///a"/></entry></feed>'])
    assert.throws(() => parse(bad), { status: 422 })
})

test('podcast networking excludes local, special and non-web addresses unless explicitly configured', async () => {
  for (const ip of ['127.0.0.1', '192.168.10.1', '10.0.0.1', '172.22.0.2', '0.0.0.0', '169.254.1.1',
    '100.64.0.1', '192.0.2.5', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', '2001:db8::1', 'not-an-ip'])
    assert.equal(podcastAddressAllowed(ip), false)
  assert.equal(podcastAddressAllowed('1.1.1.1'), true)
  assert.equal(podcastAddressAllowed('2606:4700:4700::1111'), true)
  const get = podcastHttp()
  for (const url of ['https://127.0.0.1/x', 'https://[::1]/', 'file:///local', 'http://example.org/x'])
    await assert.rejects(get(url, {}, AbortSignal.timeout(1000)), { status: 403 })
  assert.throws(() => podcastHttp(new Set(['http://localhost/feed'])))
})
