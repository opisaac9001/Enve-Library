import { pipeline } from 'node:stream/promises'
import { check } from './common.mjs'

export const mediaTypes = {
  fb2: 'application/x-fictionbook+xml', mobi: 'application/x-mobipocket-ebook',
  azw: 'application/vnd.amazon.ebook', azw3: 'application/vnd.amazon.ebook',
  epub: 'application/epub+zip', pdf: 'application/pdf', cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar', cb7: 'application/x-cb7', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  m4b: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', wav: 'audio/wav',
}

export function attachment(filename) {
  return "attachment; filename*=UTF-8''" + encodeURIComponent(filename.toWellFormed()).replaceAll("'", '%27')
}

export async function stream(req, res, client, path, filename, { type, verify, fallback } = {}) {
  const range = req.headers.range
  if (range) check(/^bytes=(?:\d+-\d*|-\d+)$/.test(range), 416)
  const cancel = new AbortController()
  res.once('close', () => cancel.abort())
  let response = await client.request(path, range, cancel.signal)
  const validator = req.headers['if-range']
  if (range && validator && [206, 416].includes(response.status) &&
      (!validator.startsWith('"') || validator !== response.headers.get('etag'))) {
    await response.body?.cancel()
    response = await client.request(path, undefined, cancel.signal)
  }
  if (response.status === 404 && fallback) {
    await response.body?.cancel()
    response = await client.request(fallback, range, cancel.signal)
  }
  if (![200, 206, 416].includes(response.status)) {
    await response.body?.cancel()
    check(false, [401, 403, 404].includes(response.status) ? response.status : 502, 'Media unavailable')
  }
  try {
    verify?.()
  } catch (error) {
    await response.body?.cancel()
    throw error
  }
  for (const name of [
    'content-type',
    'content-length',
    'accept-ranges',
    'content-range',
    'last-modified',
    'etag',
  ]) {
    if (response.headers.has(name)) res.setHeader(name, response.headers.get(name))
  }
  if (type) res.setHeader('Content-Type', type)
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  if (filename) res.setHeader('Content-Disposition', attachment(filename))
  res.writeHead(response.status)
  if (!response.body || req.method === 'HEAD') {
    await response.body?.cancel()
    res.end()
    return
  }
  await pipeline(response.body, res)
}
