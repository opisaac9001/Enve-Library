import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { orderedTracks } from './acquisition-import.mjs'
import { check, digest } from './common.mjs'
import { openSource, playlistTracks, stamp } from './local-scans.mjs'
import { audioInfo, checkTrackDuration, checkTrackTotals, discFolder } from './local-audio.mjs'

const incomplete = 'Missing audiobook tracks or discs. Finish copying the book and rescan.'
const names = new Intl.Collator('en', { numeric: true })
const maxBytes = 8192 * 1024 * 1024

export async function verifyEntries(root, entries) {
  for (const entry of entries) {
    const path = join(root, entry.path)
    try {
      check(await realpath(path) === path && stamp(await lstat(path, { bigint: true })) === entry.stamp)
    } catch {
      check(false, 409, 'The source file changed. Rescan BookDrop.')
    }
  }
}

export function inboxAudio(orderByTags) {
  const folders = new Map()
  const albums = new Map()

  function album(path) {
    if (!albums.has(path)) albums.set(path, { files: [], discs: new Set(), playlists: [], separate: [] })
    return albums.get(path)
  }

  function directory(path, stat) {
    folders.set(path, stamp(stat))
    if (dirname(path) !== '.' && discFolder.test(basename(path))) album(dirname(path)).discs.add(path)
  }

  function exclude(path) {
    if (dirname(path) !== '.' && discFolder.test(basename(path))) album(dirname(path)).excluded = true
  }

  function add(path, unfinished = false) {
    const parent = dirname(path)
    const book = dirname(parent) !== '.' && discFolder.test(basename(parent)) ? dirname(parent) : parent
    const group = album(book)
    if (unfinished) group.unfinished = true
    else if (/\.m3u8?$/i.test(path)) {
      if (group.playlists.length < 2) group.playlists.push(path)
    } else {
      const target = /\.m4b$/i.test(path) ? group.separate : group.files
      target.push({ path, parts: path.slice(book.length + 1).split(sep) })
    }
  }

  async function stage(root, path, group, previous, signal) {
    const { files, discs, playlists } = group
    const known = previous && JSON.parse(previous.metadata).album
    check(files.length <= 500, 413, 'Use up to 500 tracks per audiobook.')
    if (known && files.length < known.tracks.length) {
      const names = new Set(known.tracks.map(file => file.path))
      check(!files.every(file => names.has(file.path)), 422, incomplete)
    }
    if (discs.size) {
      const populated = new Set(files.map(file => dirname(file.path)))
      const numbers = new Set([...discs].map(disc => Number(discFolder.exec(basename(disc))[1])))
      check(numbers.size === discs.size && [...discs].every(disc => populated.has(disc)) &&
        [...numbers].every(n => n >= 1 && n <= numbers.size), 422, incomplete)
    }
    if (files.length === 1 && !discs.size && !known && !playlists.length) return
    const directories = [path, ...discs].map(path => ({ path, stamp: folders.get(path) }))
    let ordered
    if (playlists.length) {
      const { tracks, playlist } = await playlistTracks(root, path, playlists, files, signal)
      ordered = tracks
      directories.push(playlist)
    } else {
      try {
        ordered = orderedTracks(files)
      } catch (error) {
        if (error.code !== 'audio_order') throw error
        check(!error.numbered, 422, 'Use consecutive track and disc numbers or separate the recordings.')
        if (files.length < 2) return
        try {
          ordered = await orderByTags(root, files, signal)
        } catch (failure) {
          signal.throwIfAborted()
          if (failure.code === 'incomplete_audio' || failure.status !== 422) throw failure
        }
      }
    }
    if (!ordered) {
      const members = files.map(({ path, parts }) => ({
        path, disc: parts.length > 1 ? Number(discFolder.exec(parts[0])[1]) : 1, track: null,
      })).sort((a, b) => a.disc - b.disc || names.compare(a.path, b.path) || (a.path < b.path ? -1 : 1))
      return { suggestion: { directories, members, name: basename(path) } }
    }
    const tracks = []
    let bytes = 0
    for (const entry of ordered) {
      signal.throwIfAborted()
      const source = await openSource(root, entry.path, entry.tagStamp)
      try {
        bytes += source.bytes
        check(bytes <= maxBytes, 413, 'The audiobook exceeds 8 GiB.')
        tracks.push({ path: entry.path, stamp: source.stamp, bytes: source.bytes, disc: entry.disc, track: entry.track })
      } finally {
        await source.file.close()
      }
    }
    const version = digest(JSON.stringify(tracks))
    const fileName = basename(path) + '.' + ordered[0].format
    let metadata
    if (previous?.stamp === version && known?.directories.at(-1)?.stamp === directories.at(-1).stamp) {
      metadata = JSON.parse(previous.metadata)
    } else {
      const discs = Map.groupBy(tracks, entry => entry.disc)
      for (const [index, entry] of tracks.entries()) {
        signal.throwIfAborted()
        const source = await openSource(root, entry.path, entry.stamp)
        try {
          const item = await audioInfo(source.file, signal, false)
          checkTrackDuration(ordered[index].expectedDurationMs, item.info.durationMs, index)
          checkTrackTotals(item, tracks.length, discs.size, discs.get(entry.disc).length)
          if (!metadata) {
            const { authors, seriesName, seriesNumber, publisher, language } = item.metadata
            metadata = { title: item.album || basename(path), authors, seriesName, seriesNumber, publisher, language }
          }
        } finally {
          await source.file.close()
        }
      }
    }
    await verifyEntries(root, [...directories, ...tracks])
    if (tracks.length === 1) return playlists.length ? { single: directories } : undefined
    metadata.album = { fileName, directories, tracks }
    return { version, bytes, metadata: JSON.stringify(metadata) }
  }

  return { directory, exclude, add, albums, stage }
}
