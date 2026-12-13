import { pipeline } from 'node:stream/promises'
import { check } from './common.mjs'

export async function stream(req, res, client, path, filename) {
  const range = req.headers.range
  if (range) check(/^bytes=(?:\d+-\d*|-\d+)$/.test(range), 416)
  const cancel = new AbortController()
  res.once('close', () => cancel.abort())
  const response = await client.request(path, range, cancel.signal)
  if (![200, 206, 416].includes(response.status)) {
    await response.body?.cancel()
    check(false, [401, 403, 404].includes(response.status) ? response.status : 502, 'Media unavailable')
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
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  if (filename)
    res.setHeader(
      'Content-Disposition',
      "attachment; filename*=UTF-8''" + encodeURIComponent(filename).replaceAll("'", '%27'),
    )
  res.writeHead(response.status)
  if (!response.body || req.method === 'HEAD') {
    await response.body?.cancel()
    res.end()
    return
  }
  await pipeline(response.body, res)
}
