export const playlistLimit = 256 * 1024

export function playlistOrder(bytes, paths) {
  if (bytes.byteLength > playlistLimit) throw new Error('The playlist exceeds 256 KiB.')
  if (paths.length > 500) throw new Error('Use at most 500 audiobook tracks per playlist.')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Save the playlist as UTF-8.')
  }
  const available = new Map(paths.map((path, index) => [path.normalize('NFC'), index]))
  if (available.size !== paths.length) throw new Error('The playlist needs distinct track filenames.')
  const order = []
  let expectedDurationMs
  for (const line of text.split(/\r\n?|\n/)) {
    const entry = line.trim()
    if (/^#EXT-X-/i.test(entry)) throw new Error('Choose a local audiobook playlist instead of a streaming playlist.')
    if (/^#EXTINF:/i.test(entry)) {
      const duration = Math.round(Number(/^#EXTINF:\s*(\d+(?:\.\d+)?)\s*(?:,|$)/i.exec(entry)?.[1]) * 1000)
      expectedDurationMs = Number.isSafeInteger(duration) && duration > 0 ? duration : undefined
      continue
    }
    if (!entry || entry.startsWith('#')) continue
    const path = entry.replaceAll('\\', '/').replace(/^\.\//, '').normalize('NFC')
    if (/[:\p{Cc}]/u.test(path) || path.split('/').some(part => !part || part === '.' || part === '..'))
      throw new Error('Use only relative track paths inside the audiobook folder in the playlist.')
    const index = available.get(path)
    if (index === undefined)
      throw new Error('A playlist track is missing or repeated. Check the files and their names.')
    order.push({ index, expectedDurationMs })
    expectedDurationMs = undefined
    available.delete(path)
  }
  if (!order.length || available.size) throw new Error('List every audio file in the folder exactly once in the playlist.')
  return order
}
