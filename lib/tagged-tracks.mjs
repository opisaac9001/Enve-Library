import { HTTPError } from '../vendor/club/http.mjs'

const key = value => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase() : ''
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : undefined
const contiguous = list => list.every((item, i) => !i || item.track === list[i - 1].track + 1)

export function taggedTracks(entries) {
  if (!Array.isArray(entries) || entries.length < 2 || entries.length > 500) return null
  const album = key(entries[0].album)
  if (!album || entries.some(entry => key(entry.album) !== album)) return null

  let authors
  for (const entry of entries) {
    const names = new Set((entry.authors ?? []).map(key).filter(Boolean))
    if (!names.size) continue
    authors = authors ? new Set([...authors].filter(name => names.has(name))) : names
    if (!authors.size) return null
  }

  const folders = entries.filter(entry => positive(entry.folderDisc)).length
  if (folders && folders < entries.length) return null
  const tracks = []
  for (const [index, entry] of entries.entries()) {
    if (!Number.isSafeInteger(entry.trackNumber) || entry.trackNumber < 0) return null
    const folder = positive(entry.folderDisc), tagged = positive(entry.discNumber)
    if (folder && tagged && folder !== tagged) return null
    tracks.push({ index, disc: folder ?? tagged, track: entry.trackNumber })
  }
  if (tracks.some(item => !item.disc)) {
    // Untagged discs only join a set whose tagged files all claim disc 1.
    if (tracks.some(item => item.disc > 1)) return null
    for (const item of tracks) item.disc = 1
  }
  tracks.sort((a, b) => a.disc - b.disc || a.track - b.track)

  const discs = Map.groupBy(tracks, item => item.disc)
  const lists = [...discs.values()]
  if (lists.some(list => list.some((item, i) => i && item.track === list[i - 1].track))) return null
  const restarted = lists.every(list => list[0].track <= 1)
  if (!restarted && lists.some((list, i) => i && list[0].track <= lists[i - 1].at(-1).track)) return null

  const numbers = [...discs.keys()]
  const lastDisc = numbers.at(-1)
  let missing = numbers[0] !== 1 || lastDisc !== numbers.length
  for (const entry of entries) {
    const total = positive(entry.discTotal)
    if (total < lastDisc) return null
    if (total > lastDisc) missing = true
  }
  for (const item of tracks) {
    const total = positive(entries[item.index].trackTotal)
    const size = discs.get(item.disc).length
    if (!total || total === size || total === tracks.length) continue
    if (total < size) return null
    missing = true
  }
  if (restarted ? !lists.every(contiguous) : tracks[0].track > 1 || !contiguous(tracks)) missing = true
  if (missing) throw new HTTPError(422, 'Missing tracks or discs. Finish copying the book and rescan.', 'incomplete_audio')
  return tracks
}
