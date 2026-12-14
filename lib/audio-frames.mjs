import { audioRange } from './audio-containers.mjs'

const WINDOW = 65536
const CHAIN = 6
const KBPS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
]

function mp3(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) return
  const version = (b[i + 1] >> 3) & 3, rate = (b[i + 2] >> 2) & 3, kbps = KBPS[+(version !== 3)][b[i + 2] >> 4]
  if (version === 1 || rate === 3 || !kbps) return
  const lsf = version !== 3, hz = [44100, 48000, 32000][rate] >> [2, 0, 1, 0][version]
  return {
    length: Math.floor((lsf ? 72000 : 144000) * kbps / hz) + ((b[i + 2] >> 1) & 1),
    key: (b[i + 1] & 0x1e) << 8 | (b[i + 2] & 0x0c), lsf, mono: b[i + 3] >> 6 === 3,
  }
}
mp3.size = 4

function adts(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0 || ((b[i + 2] >> 2) & 15) > 12) return
  const length = (b[i + 3] & 3) << 11 | b[i + 4] << 3 | b[i + 5] >> 5
  if (length < (b[i + 1] & 1 ? 7 : 9)) return
  return { length, key: (b[i + 1] & 0x08) << 16 | (b[i + 2] & 0xfd) << 8 | (b[i + 3] & 0xc0) }
}
adts.size = 7

const syncsafe = (b, i) => b.subarray(i, i + 4).some(byte => byte & 0x80)
  ? NaN : b[i] << 21 | b[i + 1] << 14 | b[i + 2] << 7 | b[i + 3]

async function audioStart(file, size, signal) {
  let start = 0
  for (let tags = 0; tags < 4 && start + 10 <= size; tags++) {
    const tag = await audioRange(file, start, 10, signal)
    if (tag.toString('latin1', 0, 3) !== 'ID3') break
    start += 10 + syncsafe(tag, 6) + (tag[5] & 0x10 ? 10 : 0)
  }
  return start < size ? start : undefined
}

async function audioEnd(file, start, size, signal) {
  const ends = [size]
  while (ends.at(-1) - start >= 128) {
    const end = ends.at(-1), b = await audioRange(file, end - 128, 128, signal)
    const text = (from, length) => b.toString('latin1', from, from + length)
    let cut = 0
    if (text(0, 3) === 'TAG') cut = 128
    else if (text(96, 8) === 'APETAGEX') cut = b.readUInt32LE(108) + (b[119] & 0x80 ? 32 : 0)
    else if (text(119, 9) === 'LYRICS200' && /^\d{6}$/.test(text(113, 6))) cut = Number(text(113, 6)) + 15
    else if (text(118, 3) === '3DI') cut = syncsafe(b, 124) + 20
    if (!cut) return ends
    if (!(cut <= end - start) || ends.length > 4) return
    ends.push(end - cut)
  }
  return ends
}

function lastFrame(b, parse) {
  for (let i = 0; i + parse.size <= b.length; i++) {
    let header = parse(b, i), at = i, frames = 0
    if (!header) continue
    for (const key = header.key; ;) {
      const next = at + header.length
      if (next > b.length) {
        if (frames >= CHAIN) return { cut: true, next }
        break
      }
      frames++
      if (next === b.length && frames >= CHAIN) return { cut: false, next }
      if (next + parse.size > b.length || (header = parse(b, next))?.key !== key) break
      at = next
    }
    if (frames >= CHAIN) return
  }
}

async function declaredBytes(file, start, signal) {
  const b = await audioRange(file, start, 52, signal), header = b.length === 52 && mp3(b, 0)
  if (!header) return
  const at = 4 + (header.lsf ? (header.mono ? 9 : 17) : (header.mono ? 17 : 32))
  const tag = b.toString('latin1', at, at + 4), flags = b.readUInt32BE(at + 4)
  if ((tag === 'Xing' || tag === 'Info') && flags & 2 && !(flags & ~15)) return b.readUInt32BE(at + (flags & 1 ? 12 : 8))
}

export async function incompleteFrames(file, size, format, signal) {
  const parse = format === 'mp3' ? mp3 : adts
  const start = await audioStart(file, size, signal)
  const ends = start !== undefined && await audioEnd(file, start, size, signal)
  if (!ends) return false
  const end = ends.at(-1), from = Math.max(start, end - WINDOW)
  const frame = lastFrame(await audioRange(file, from, end - from, signal), parse)
  if (!frame) return false
  if (frame.cut) return !ends.includes(from + frame.next)
  if (format !== 'mp3') return false
  const bytes = await declaredBytes(file, start, signal)
  return bytes > 0 && !ends.includes(bytes) && !ends.includes(start + bytes) && start + bytes > end
}
