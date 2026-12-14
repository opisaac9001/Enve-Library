import { check } from './common.mjs'
import { sendPlaylist, serveHls, validateHls } from './abs-hls.mjs'

// Allow for MPEG-TS tables, packet padding and AAC encoder variation.
const peakKbps = new Map([[64, 112], [96, 148], [128, 184]])

export function audioQualities(preference, cap = 0) {
  check(Number.isSafeInteger(cap) && cap >= 0, 400, 'Invalid bandwidth cap')
  const rates = [...peakKbps.keys()]
  const requested = rates.find(rate => preference === rate + 'k')
  const allowed = rates.filter(rate => (!requested || requested === rate) && (!cap || peakKbps.get(rate) <= cap))
  return { rates: allowed, pinned: !!requested }
}

function masterPlaylist(rates) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS']
  for (const rate of rates) {
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${peakKbps.get(rate) * 1000},CODECS="mp4a.40.2"`,
      `${rate}/index.m3u8`,
    )
  }
  return Buffer.from(lines.join('\n') + '\n')
}

export function adaptiveManifest(book, media) {
  try {
    validateHls(media)
  } catch (error) {
    if (error.status === 413 || error.status === 415) return media
    throw error
  }
  return { ...media, hlsUrl: `/api/v1/audiobooks/${book.id}/hls/${media.revision}/master.m3u8` }
}

export function serveAdaptive(req, res, client, segments, book, media, part, verify, rates = [...peakKbps.keys()]) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (part === 'master.m3u8' || part === 'output.m3u8') return sendPlaylist(req, res, masterPlaylist(rates))
  const [rate, file] = part.split('/')
  check(rates.includes(+rate), 404)
  const index = file === 'index.m3u8' ? null : file.slice(0, -3)
  return serveHls(req, res, client, segments, { book }, media, index, null, verify, +rate)
}
