import { HTTPError } from '../vendor/club/http.mjs'

export function incompleteAudio() {
  return new HTTPError(422, 'Incomplete audiobook file. Finish copying or replace the file and try again.', 'incomplete_audio')
}

export async function audioRange(file, position, length, signal) {
  const bytes = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    signal?.throwIfAborted()
    const { bytesRead } = await file.read(bytes, offset, length - offset, position + offset)
    if (!bytesRead) throw incompleteAudio()
    offset += bytesRead
  }
  return bytes
}

async function checkBoxes(file, size, signal) {
  let position = 0
  let block, start
  for (let i = 0; i < 512 && position + 8 <= size; i++) {
    if (!block || position + 16 > start + block.length) {
      start = position
      block = await audioRange(file, position, Math.min(4096, size - position), signal)
    }
    const header = block.subarray(position - start, position - start + 16)
    let length = header.readUInt32BE()
    if (!length) return
    if (length === 1) {
      if (header.length < 16) throw incompleteAudio()
      length = Number(header.readBigUInt64BE(8))
      if (length < 16) return
    }
    if (length < 8) return
    if (position + length > size) {
      if (['mdat', 'moov', 'moof'].includes(header.toString('latin1', 4, 8))) throw incompleteAudio()
      return
    }
    position += length
  }
}

async function checkWave(file, size, signal) {
  const header = await audioRange(file, 0, Math.min(size, 48), signal)
  if (header.length < 12 || header.toString('latin1', 8, 12) !== 'WAVE') return
  const kind = header.toString('latin1', 0, 4)
  if (kind === 'RIFF') {
    const length = header.readUInt32LE(4)
    if (length !== 0xffffffff && length + 8 > size + 1) throw incompleteAudio()
  } else if (kind === 'RF64' && header.length >= 28 && header.toString('latin1', 12, 16) === 'ds64') {
    const length = header.readBigUInt64LE(20)
    if (length !== 0xffffffffffffffffn && length + 8n > BigInt(size + 1)) throw incompleteAudio()
  }
}

async function checkOgg(file, size, signal) {
  // Two maximum-size pages include the previous page when a copy stops inside the last one.
  const length = Math.min(size, 2 * (27 + 255 + 255 * 255))
  const tail = await audioRange(file, size - length, length, signal)
  for (let at = tail.lastIndexOf('OggS'); at >= 0; at = at ? tail.lastIndexOf('OggS', at - 1) : -1) {
    if (at + 27 > length || tail[at + 4] !== 0 || tail[at + 5] > 7) continue
    const headerEnd = at + 27 + tail[at + 26]
    if (headerEnd > length) continue
    let end = headerEnd
    for (let i = at + 27; i < headerEnd; i++) end += tail[i]
    if (end > length || !(tail[at + 5] & 4)) throw incompleteAudio()
    return
  }
}

export async function checkAudioContainer(file, size, format, signal) {
  if (format === 'wav') await checkWave(file, size, signal)
  if (format === 'ogg') await checkOgg(file, size, signal)
  if (format?.split(',').includes('mov')) await checkBoxes(file, size, signal)
}
