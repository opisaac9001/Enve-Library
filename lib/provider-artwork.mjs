import { check } from './common.mjs'
import { coverResponse, maxCoverBytes } from './cover-transfer.mjs'
import { providerRetryAt } from './provider-plugins.mjs'

// Only built-in edition matches can supply artwork. Never fetch an arbitrary plugin URL.
export function providerImage(provider, value, volumeId) {
  if (provider === 'OpenLibrary') return Number.isSafeInteger(value) && value > 0 ? value : undefined
  if (typeof value !== 'string' || value.length > 2048) return
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port || url.hash) return
  if (provider === 'GoogleBooks' && url.hostname === 'books.google.com' && /^https?:$/.test(url.protocol) &&
      url.pathname === '/books/content' && url.searchParams.get('id') === volumeId) {
    url.protocol = 'https:'
    return url.href
  }
  if (url.protocol !== 'https:' || url.search) return
  if (provider === 'Audible' && ['m.media-amazon.com', 'images-na.ssl-images-amazon.com'].includes(url.hostname) &&
      /^\/images\/I\/[\w.+%-]+\.jpe?g$/i.test(url.pathname)) return url.href
  if (provider === 'AppleBooks' && /^is\d+(-ssl)?\.mzstatic\.com$/.test(url.hostname) &&
      /^\/image\/thumb\/.+\/\d+x\d+[\w-]*\.(?:jpg|png)$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/\d+x\d+[\w-]*\.(jpg|png)$/i, '/1200x1200bb.$1')
    return url.href
  }
}

export function providerArtwork(encoder, openLibrary, fetcher = fetch) {
  const cooldown = new Map()
  return async (id, match, audio, signal, validate, small = false) => {
    const target = providerImage(id, match.coverImage, match.googleId)
    check(target, 422, 'Invalid provider image')
    if (id === 'OpenLibrary') return openLibrary(target, audio, small, signal, validate)
    validate()
    if (cooldown.get(id) > Date.now()) throw Object.assign(new Error('Artwork provider busy'), { retryAt: cooldown.get(id) })
    const url = small && id === 'AppleBooks' ? target.replace('/1200x1200bb.', '/220x220bb.') : target
    const response = await fetcher(url, {
      headers: { accept: 'image/jpeg, image/png, image/webp', 'user-agent': 'EnveLibrary/1 (+https://envemedia.com/)' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error', credentials: 'omit',
    })
    if (response.status !== 200 || !/^image\/(jpeg|png|webp)\b/i.test(response.headers.get('content-type')) ||
        Number(response.headers.get('content-length')) > maxCoverBytes) {
      await response.body?.cancel()
      if ([404, 410].includes(response.status)) return null
      const retryAt = providerRetryAt(response)
      if (retryAt) cooldown.set(id, retryAt)
      throw Object.assign(new Error('Provider cover unavailable'), { retryAt })
    }
    const bytes = await coverResponse(response, true)
    validate()
    const jpeg = small ? await encoder.artwork(bytes, audio, signal, 220, 128 * 1024)
      : await encoder.artwork(bytes, audio, signal)
    check(jpeg, 422, 'Could not decode the provider cover')
    return jpeg
  }
}
