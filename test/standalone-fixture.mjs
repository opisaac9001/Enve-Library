import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { library } from '../server.mjs'
import { archive } from './epub-fixture.mjs'

export const password = 'Test passphrase for a local account'
export const epub = archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ['OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Coastal Almanac</dc:title><dc:creator>Avery Lane</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="chapter" href="Chapter%20One%2B.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>'],
  ['OPS/Chapter One+.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>The harbor opens at dawn.</p></body></html>'],
])

export function palmBook(title, encryption = 0) {
  const story = Buffer.from('<html><head><title>Tides</title></head><body><p>A summer night</p></body></html>')
  const header = Buffer.alloc(112)
  header.write(title)
  header.write('TEXtREAd', 60)
  header.writeUInt16BE(2, 76)
  header.writeUInt32BE(96, 78)
  header.writeUInt32BE(112, 86)
  header.writeUInt16BE(1, 96)
  header.writeUInt32BE(story.length, 100)
  header.writeUInt16BE(1, 104)
  header.writeUInt16BE(4096, 106)
  header.writeUInt16BE(encryption, 108)
  return Buffer.concat([header, story])
}

export async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'enve-standalone-'))
  const media = join(dir, 'media')
  const data = join(dir, 'data')
  await mkdir(media)
  await mkdir(data)
  let server
  let base
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  async function start(localOptions, pluginOptions, { coverEncoder, compatibleAudioDirectory, podcastOptions, audiobookshelfUrl, grimmoryImportUrl, libraryImportUrl, origin, acquisitionConfig } = {}) {
    server = library({ uploadDirectory: data, database: join(data, 'native.sqlite'),
      localOptions, pluginOptions, coverEncoder, compatibleAudioDirectory, podcastOptions, audiobookshelfUrl, grimmoryImportUrl, libraryImportUrl, origin, acquisitionConfig })
    await server.ready
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = 'http://127.0.0.1:' + server.address().port + '/api/v1/'
  }
  async function api(path, { token, method = 'GET', body, status = 200 } = {}) {
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    if (body) headers['Content-Type'] = 'application/json'
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) })
    assert.equal(response.status, status, path + ' returned ' + response.status)
    return status === 204 ? undefined : response.json()
  }
  const login = async username => (await api('auth/login', {
    method: 'POST', body: { username, password, clientKind: 'native' },
  })).accessToken
  const query = (token, body = {}) => api('books/query', { token, method: 'POST', body })
  async function waitForScan(token) {
    for (let n = 0; n < 300; n++) {
      const [status] = (await api('enve/libraries/scans', { token })).scans
      if (status && !['running', 'idle'].includes(status.state)) return status
      await delay(10)
    }
    assert.fail('Scan did not finish')
  }
  async function rescan(token) {
    const response = await api('enve/libraries/1/scan', { token, method: 'POST', body: {} })
    assert.equal(response.state, 'running')
    return waitForScan(token)
  }
  return { start, login, api, query, media, data, rescan, waitForScan, folders: [{ libraryId: 1, path: media }], url: () => base,
    stop: () => new Promise(resolve => server.close(resolve)) }
}

export function coverImage(color) {
  return execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':size=720x1000',
    '-frames:v', '1', '-c:v', 'png', '-threads', '1', '-f', 'image2pipe', 'pipe:1'])
}

export async function managedEdition(apiUrl, token, name, bytes, libraryId = 1) {
  const params = new URLSearchParams({ libraryId, pathId: libraryId, filename: name })
  const result = await fetch(apiUrl + 'enve/uploads?' + params, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body: bytes,
  })
  assert.equal(result.status, 201)
  return (await result.json()).bookId
}
