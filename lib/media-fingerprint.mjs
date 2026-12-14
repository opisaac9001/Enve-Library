import { createHash } from 'node:crypto'
import { check } from './common.mjs'

export async function mediaFingerprint(client, path, signal, limit, consume) {
  const response = await client.request(path, undefined, signal)
  const length = response.headers.get('content-length')
  const declared = length === null ? null : Number(length)
  const encoding = response.headers.get('content-encoding')
  if (response.status !== 200 || !response.body || response.headers.has('content-range') ||
      (encoding !== null && encoding.toLowerCase() !== 'identity') ||
      /^(?:application\/(?:problem\+)?json|text\/html)\b/i.test(response.headers.get('content-type') ?? '') ||
      (declared !== null && (!Number.isSafeInteger(declared) || declared <= 0))) {
    await response.body?.cancel()
    check(![401, 403].includes(response.status), response.status, 'Media access changed')
    return null
  }
  if (declared > limit) {
    await response.body.cancel()
    return null
  }
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    consume?.(chunk.length)
    if (bytes > limit) return null
    hash.update(chunk)
  }
  return bytes && (declared === null || declared === bytes) ? { sha256: hash.digest('hex'), bytes } : null
}

