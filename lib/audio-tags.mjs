import { execFile, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { check, digest } from './common.mjs'
import { embedMp4Chapters } from './audio-export.mjs'
import { coverTransfer } from './cover-transfer.mjs'
import { audioInfo, recordingFingerprint } from './local-audio.mjs'

const venv = fileURLToPath(new URL('../tools/generated/tags/bin/python3', import.meta.url))
const python = existsSync(venv) ? venv : 'python3'
const worker = fileURLToPath(new URL('../tools/audio-tags.py', import.meta.url))
export const audioTagging = spawnSync(python, ['-I', '-c', 'import mutagen'], { timeout: 4000 }).status === 0
const formats = new Set(['mp3', 'm4a', 'm4b', 'flac', 'wav', 'ogg', 'opus'])
export const audioLimit = 8 * 1024 ** 3
const labels = {
  cover: 'Cover art', title: 'Title', album: 'Album title', authors: 'Authors', albumArtist: 'Album artist', narrator: 'Narrators',
  categories: 'Genres', publishedDate: 'Publication date', publisher: 'Publisher', language: 'Language',
  description: 'Description', seriesName: 'Series', seriesNumber: 'Series number', audibleId: 'ASIN',
  isbn13: 'ISBN-13', tags: 'Tags',
}

export function taggable(row) {
  if (row.type !== 'AUDIOBOOK' || !formats.has(row.extension)) return false
  const tracks = JSON.parse(row.info)?.tracks
  return !tracks || tracks.every(track => formats.has(track.fileName.split('.').pop().toLowerCase()))
}

function run(tracks, keys, signal, { cwd, edits = {}, jpeg, preview, markers } = {}) {
  const data = { keys, edits, preview, jpeg: jpeg && Buffer.from(jpeg).toString('base64'),
    tracks: tracks.map(({ path, extension }, index) => ({ path, extension, index, ...markers?.get(index) })) }
  const bytes = tracks.reduce((sum, track) => sum + track.bytes, 0)
  const timeout = cwd ? Math.min(1800000, 60000 + Math.ceil(bytes / 5000)) : 300000
  return new Promise((resolve, reject) => {
    const child = execFile(python, ['-I', worker], {
      signal, cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 ** 2,
    }, (error, stdout) => {
      try {
        signal.throwIfAborted()
        check(error?.code !== 'ENOENT', 503, 'Install Python 3 and Mutagen to write audio tags')
        check(!error?.killed, 504, 'Audio tagging timed out. Check storage speed and available space. No files were changed.')
        check(!error, 422, 'Could not read or verify these audio tags. No files were changed.')
        resolve(JSON.parse(stdout))
      } catch (failure) {
        reject(failure)
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(data))
  })
}

async function chapterPlan(tracks, media, names, signal) {
  const before = [], after = []
  const markers = new Map()
  let current = 0, count = 0
  for (const [index, track] of tracks.entries()) {
    const { startMs, durationMs } = media.assets[index]
    const end = startMs + durationMs
    const { info, chapterWritable } = await audioInfo(track.path, signal, false)
    if (!chapterWritable || info.durationMs !== durationMs)
      return { notice: 'The track layout cannot be updated safely. Use Export as one M4B for the edited chapter list.' }
    const old = info.chapters.map(c => ({ title: c.title ?? '', startMs: c.startTimeMs }))
    count += old.length
    if (count > 5000) return { notice: 'There are too many embedded chapters to review together.' }

    // A chapter can continue across multiple files without a new marker.
    const chapters = []
    if (current && media.chapters[current]?.startMs !== startMs)
      chapters.push({ title: media.chapters[current - 1].title, startMs: 0 })
    while (current < media.chapters.length && media.chapters[current].startMs < end) {
      const chapter = media.chapters[current++]
      chapters.push({ title: chapter.title, startMs: chapter.startMs - startMs })
    }
    if (JSON.stringify(old) === JSON.stringify(chapters)) continue
    if (['flac', 'ogg', 'opus'].includes(track.extension) && chapters.length > 999)
      return { notice: 'Ogg and FLAC support up to 999 chapter markers per track. Export as one M4B for the full list.' }
    const label = { trackNumber: index + 1, filename: names[index] }
    before.push({ ...label, chapters: old })
    after.push({ ...label, chapters })
    markers.set(index, { durationMs, chapters })
  }
  if (!markers.size) return {}
  return { markers, change: { key: 'chapters', label: 'Chapters', affected: markers.size, mixed: false, before, after } }
}

export async function audioTagReview(tracks, metadata, jpeg, signal, media, names) {
  check(audioTagging, 503, 'Install Python 3 and Mutagen to write audio tags')
  const values = {}
  for (const key of Object.keys(labels)) {
    if (key === 'title' && tracks.length > 1) continue
    if (key === 'cover') {
      if (jpeg) values.cover = digest(jpeg)
      continue
    }
    const raw = metadata[key === 'album' ? 'title' : key === 'albumArtist' ? 'authors' : key]
    if (key === 'publishedDate' && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(raw)) continue
    const value = Array.isArray(raw) ? raw.join('; ') : String(raw ?? '')
    if (value.trim()) values[key] = value
  }
  const keys = Object.keys(values)
  const before = await run(tracks, keys, signal, { preview: values.cover })
  const changes = []
  for (const key of keys) {
    const old = before.map(tags => tags[key]).filter(value => value !== values[key])
    if (!old.length) continue
    const change = { key, label: labels[key], before: old[0], after: values[key],
      affected: old.length, mixed: new Set(old).size > 1 }
    if (key === 'cover') {
      change.before = old[0] && 'Embedded cover'
      change.after = 'Catalog cover'
      if (old[0]) {
        const sample = before.find(tags => tags.cover === old[0])
        if (sample.picture) {
          const cover = await coverTransfer().artwork(Buffer.from(sample.picture, 'base64'), false, signal, 320)
          if (cover) change.beforeImage = 'data:image/jpeg;base64,' + cover.toString('base64')
        }
      }
      change.afterImage = 'data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64')
    }
    changes.push(change)
  }
  const audio = { trackCount: tracks.length, formats: [...new Set(tracks.map(t => t.extension))],
    bytes: tracks.reduce((sum, track) => sum + track.bytes, 0) }

  const plan = media && await chapterPlan(tracks, media, names, signal)
  if (plan?.notice) audio.chapterNotice = plan.notice
  if (plan?.change) changes.unshift(plan.change)

  async function write(directory, fields, verifyFile) {
    check(Array.isArray(fields) && fields.length && fields.length <= changes.length)
    const selected = changes.filter(c => fields.includes(c.key))
    check(selected.length === fields.length, 400, 'Choose changed fields only')
    const edits = Object.fromEntries(selected.filter(c => c.key !== 'chapters').map(c => [c.key, values[c.key]]))
    const markers = fields.includes('chapters') ? plan.markers : undefined
    const space = await statfs(directory)
    const needed = audio.bytes + ((edits.cover ? jpeg.length : 0) + 65536) * tracks.length
    check(space.bavail * space.bsize >= needed + 64 * 1024 ** 2, 507, 'Not enough space to update this audiobook')
    if (markers) {
      for (const [index, { chapters, durationMs }] of markers) {
        const track = tracks[index]
        if (track.extension === 'm4a' || track.extension === 'm4b')
          await embedMp4Chapters(track, directory, index, chapters, durationMs, signal)
      }
    }
    await run(tracks, keys, signal, { cwd: directory, edits, jpeg: edits.cover ? jpeg : undefined, markers })
    const result = []
    for (const [i, track] of tracks.entries()) {
      signal.throwIfAborted()
      const target = markers?.get(i)
      if (!target && Object.keys(edits).every(key => before[i][key] === edits[key])) {
        result.push(track)
        continue
      }
      const next = await verifyFile(directory, 'edition-' + i, signal, undefined, audioLimit)
      const original = await audioInfo(track.path, signal, false)
      const updated = await audioInfo(next.path, signal, false)
      const expected = target
        ? target.chapters.map(c => ({ title: c.title, startTimeMs: c.startMs })) : original.info.chapters
      check(JSON.stringify(expected) === JSON.stringify(updated.info.chapters), 422,
        'Chapter titles or start times did not match the preview. No files were replaced.')
      check(original.info.durationMs === updated.info.durationMs &&
        await recordingFingerprint(track.path, signal) === await recordingFingerprint(next.path, signal),
      422, 'The recording or duration changed. No files were replaced.')
      result.push(next)
    }
    return result
  }

  return { changes, audio, write }
}
