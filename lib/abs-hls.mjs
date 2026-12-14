import { compatibleTrackLimits } from './audio-export.mjs'
import { check, integer } from './common.mjs'
import { mediaTypes } from './media.mjs'

const segmentMs = 11968
const samplesPerFrame = 1024
const sampleRate = 48000
const playlistType = 'application/vnd.apple.mpegurl'

export function needsTranscoding(media, body) {
  for (const flag of [body.forceDirectPlay, body.forceTranscode]) check(flag == null || typeof flag === 'boolean')
  const types = body.supportedMimeTypes ?? []
  check(Array.isArray(types) && types.length <= 256 && types.every(type => typeof type === 'string'))
  if (body.forceDirectPlay) return false
  if (body.forceTranscode) return true
  if (!types.length) return false
  const supported = new Set(types.map(type => type.split(';')[0].trim().toLowerCase()))
  if (supported.has('*/*') || supported.has('audio/*')) return false
  if (supported.has('audio/mp3')) supported.add('audio/mpeg')
  if (supported.has('audio/x-m4a')) supported.add('audio/mp4')
  if (supported.has('audio/x-flac')) supported.add('audio/flac')
  return media.assets.some(asset => !supported.has(mediaTypes[asset.format]))
}

export function validateHls(media) {
  let count = 0
  for (const asset of media.assets) {
    compatibleTrackLimits(asset)
    count += Math.ceil(asset.durationMs / segmentMs)
  }
  check(count <= 20000, 413, 'Too many segments for one playback session')
}

export function hlsTrack(id, title, duration) {
  return {
    index: 1, startOffset: 0, duration, title, contentUrl: '/hls/' + id + '/output.m3u8',
    mimeType: playlistType, metadata: null,
  }
}

// Round cumulative time once per boundary so AAC padding cannot accumulate across a book.
function* parts(media) {
  let frame = 0
  for (const asset of media.assets) {
    const count = Math.ceil(asset.durationMs / segmentMs)
    let start = 0
    for (let i = 1; i <= count; i++) {
      const end = Math.round(asset.durationMs * i / count)
      const next = Math.max(frame + 1, Math.round((asset.startMs + end) * sampleRate / (1000 * samplesPerFrame)))
      const samples = (next - frame) * samplesPerFrame
      yield { asset, start, duration: end - start, samples, offset: frame * samplesPerFrame / sampleRate }
      start = end
      frame = next
    }
  }
}

function playlist(media, token) {
  const suffix = token ? '?token=' + encodeURIComponent(token) : ''
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-TARGETDURATION:' + Math.ceil(segmentMs / 1000), '#EXT-X-MEDIA-SEQUENCE:0']
  let n = 0
  for (const part of parts(media)) {
    lines.push('#EXTINF:' + (part.samples / sampleRate).toFixed(6) + ',', n++ + '.ts' + suffix)
  }
  lines.push('#EXT-X-ENDLIST', '')
  return Buffer.from(lines.join('\n'))
}

function send(req, res, type, data) {
  let start = 0
  let end = data.length - 1
  const range = req.headers.range
  if (range) {
    const match = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/.exec(range)
    if (match?.[1]) {
      start = Number(match[1])
      if (match[2]) end = Math.min(end, Number(match[2]))
    } else if (match) start = Math.max(0, data.length - Number(match[3]))
    if (!match || start > end) return res.writeHead(416, { 'Content-Range': 'bytes */' + data.length }).end()
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + data.length)
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1))
}

export function sendPlaylist(req, res, data) {
  return send(req, res, playlistType, data)
}

export async function serveHls(req, res, client, segments, row, media, index, token, recheck, bitrate) {
  if (index == null) return sendPlaylist(req, res, playlist(media, token))
  let remaining = integer(+index, 0)
  for (const part of parts(media)) {
    if (remaining--) continue
    const bytes = await segments.render(client, row.book, part.asset, part.start, part.duration, part.samples, part.offset, bitrate)
    await recheck()
    return send(req, res, 'video/mp2t', bytes)
  }
  check(false, 404)
}
