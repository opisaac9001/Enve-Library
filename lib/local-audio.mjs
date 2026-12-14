import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { checkAudioContainer, incompleteAudio } from './audio-containers.mjs'
import { incompleteFrames } from './audio-frames.mjs'
import { check, digest } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

export const discFolder = /^(?:disc|disk|cd|part)[ ._-]*(\d{1,3})$/i

const input = ['-v', 'error', '-protocol_whitelist', 'file',
  '-format_whitelist', 'aac,flac,mp3,ogg,wav,mov,mp4,m4a,3gp,3g2,mj2']
const path = process.platform === 'linux' ? '/proc/self/fd/3' : '/dev/fd/3'

function read(file, program, args, maxBytes, signal, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...input, ...args], {
      stdio: ['ignore', 'pipe', 'ignore', file.fd], signal, timeout, killSignal: 'SIGKILL',
    })
    const chunks = []
    let size = 0
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size <= maxBytes) chunks.push(chunk)
      else child.kill('SIGKILL')
    })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 && size <= maxBytes) resolve(Buffer.concat(chunks, size))
      else reject(new HTTPError(422, 'This audiobook could not be read'))
    })
  })
}

export async function recordingFingerprint(source, signal) {
  const file = typeof source === 'string' ? await open(source, 'r') : source
  try {
    const timeout = Math.min(1800000, 20000 + Math.ceil((await file.stat()).size / 5000))
    const output = await read(file, 'ffmpeg', ['-nostdin', '-xerror', '-i', path, '-map', '0:a:0',
      '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', 'pipe:1'], 128, signal, timeout)
    const match = /^SHA256=([a-f0-9]{64})$/.exec(output.toString().trim())
    check(match && match[1] !== digest(''), 422, 'Audio verification failed')
    return match[1]
  } finally {
    if (typeof source === 'string') await file.close()
  }
}

async function artwork(file, stream, signal) {
  if (!stream) return
  try {
    const jpeg = await read(file, 'ffmpeg', ['-nostdin', '-max_pixels', '16777216', '-threads', '1', '-i', path,
      '-map', '0:' + stream.index, '-frames:v', '1', '-filter_threads', '1',
      '-vf', "scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease",
      '-c:v', 'mjpeg', '-q:v', '4', '-threads', '1', '-f', 'image2pipe', 'pipe:1'], 512 * 1024, signal)
    if (jpeg.length) return jpeg
  } catch {
    signal?.throwIfAborted()
  }
}

const creditTags = {
  editors: ['editor', 'editors'], translators: ['translator', 'translators'],
  illustrators: ['illustrator', 'illustrators'], coverArtists: ['cover_artist', 'coverartist', 'cover artist'],
}

function creditNames(values) {
  const names = new Map()
  for (const value of values) {
    const name = value.trim().slice(0, 120).toWellFormed()
    const key = name.normalize('NFKC').toLowerCase()
    if (name && !names.has(key)) names.set(key, name)
    if (names.size === 80) break
  }
  return [...names.values()]
}

function audioTags(audio, format) {
  return Object.fromEntries(Object.entries({ ...audio.tags, ...format.tags })
    .map(([key, value]) => [key.toLowerCase(), value.trim()]).filter(([, value]) => value))
}

function audioCredits(tags) {
  const credits = {}
  for (const [key, aliases] of Object.entries(creditTags)) {
    const people = creditNames(aliases.flatMap(alias => tags[alias]?.split(/[;\r\n]/) ?? []))
    if (people.length) credits[key] = people
  }
  return credits
}

export function albumCredits(records) {
  const metadata = {}
  for (const key of Object.keys(creditTags)) {
    const people = creditNames(records.flatMap(record => record[key] ?? []))
    if (people.length) metadata[key] = people
  }
  return metadata
}

export async function readAudioCredits(source, signal) {
  const file = typeof source === 'string' ? await open(source, 'r') : source
  try {
    const bytes = await read(file, 'ffprobe', ['-select_streams', 'a:0', '-show_entries', 'stream_tags:format_tags',
      '-print_format', 'json', path], 2 * 1024 * 1024, signal)
    const { streams, format } = JSON.parse(bytes)
    check(streams?.length && format, 422, 'Missing audio stream')
    return audioCredits(audioTags(streams[0], format))
  } finally {
    if (file !== source) await file.close()
  }
}

export function mediaFingerprint(tracks) {
  return tracks.length === 1 ? tracks[0].hash : digest(JSON.stringify(tracks.map(file => file.hash)))
}

export function checkTrackDuration(expected, actual, index) {
  if (expected && expected - actual > Math.max(2000, expected * 0.05))
    throw new HTTPError(422, 'Track ' + (index + 1) + ' is incomplete. Check the playlist duration.', 'incomplete_audio')
}

export function checkTrackTotals(item, count, discs, discSize = count) {
  if ((item.trackTotal > discSize && item.trackTotal !== count) || item.discTotal > discs)
    throw new HTTPError(422, 'Missing tracks or discs. Finish copying the book and rescan.', 'incomplete_audio')
}

export function audioAlbum(title, items) {
  let durationMs = 0
  const chapters = []
  const tracks = items.map((item, index) => {
    const label = item.metadata.title || 'Track ' + (index + 1)
    const markers = item.info.chapters
    if (!markers.length || markers[0].startTimeMs > 0) chapters.push({ title: label, startTimeMs: durationMs })
    for (const marker of markers) {
      const startTimeMs = durationMs + marker.startTimeMs
      if (startTimeMs <= chapters.at(-1)?.startTimeMs) continue
      if (chapters.length >= 2000 - (items.length - index - 1)) break
      chapters.push({ title: marker.title || label, startTimeMs })
    }
    durationMs += item.info.durationMs
    return { index, fileName: item.name, fileSizeBytes: item.bytes, durationMs: item.info.durationMs }
  })
  const metadata = { ...items[0].metadata, ...albumCredits(items.map(item => item.metadata)), title: items[0].album || title,
    narrator: creditNames(items.flatMap(item => item.metadata.narrator)) }
  const editions = new Set(items.map(item => item.metadata.audibleId).filter(Boolean))
  if (editions.size === 1) metadata.audibleId = [...editions][0]
  else delete metadata.audibleId
  return { metadata, cover: items.find(item => item.cover)?.cover, info: {
    tracks, chapters, durationMs, folderBased: true, trackCodecs: items.map(item => item.info.audioCodec),
  } }
}

function number(value) {
  return /^\d{1,5}$/.test(value?.trim()) ? Number(value) : undefined
}

// Raw AAC duration is a bitrate estimate and streamed FLAC may have no sample count.
export async function packetDurationMs(source, demuxer, signal) {
  const file = typeof source === 'string' ? await open(source, 'r') : source
  try {
    const timeout = Math.min(1800000, 20000 + Math.ceil((await file.stat()).size / 5000))
    const result = await read(file, 'ffmpeg', ['-nostdin', '-xerror', '-f', demuxer, '-i', path, '-map', '0:a:0',
      '-c:a', 'copy', '-stats_period', '30', '-progress', 'pipe:1', '-f', 'null', '-'], 64 * 1024, signal, timeout)
    const end = [...result.toString().matchAll(/^out_time_us=(\d+)$/gm)].at(-1)
    return Math.round(Number(end?.[1]) / 1000)
  } finally {
    if (typeof source === 'string') await file.close()
  }
}

async function checkFlacEnd(file, durationMs, signal) {
  const last = Math.min(durationMs, 1000)
  try {
    const result = await read(file, 'ffmpeg', ['-nostdin', '-xerror', '-err_detect', 'crccheck+explode',
      '-ss', String((durationMs - last) / 1000), '-f', 'flac', '-i', path, '-map', '0:a:0',
      '-progress', 'pipe:1', '-f', 'null', '-'], 65536, signal)
    const end = [...result.toString().matchAll(/^out_time_us=(\d+)$/gm)].at(-1)
    if (!end || Number(end[1]) < (last - 2) * 1000) throw incompleteAudio()
  } catch (error) {
    signal?.throwIfAborted()
    if (error.status === 422) throw incompleteAudio()
    throw error
  }
}

export async function audioInfo(source, signal, includeCover = true) {
  const file = typeof source === 'string' ? await open(source, 'r') : source
  try {
    const bytes = await read(file, 'ffprobe', ['-show_streams', '-show_format', '-show_chapters',
      '-print_format', 'json', path], 2 * 1024 * 1024, signal)
    const { format, streams, chapters } = JSON.parse(bytes)
    const audio = streams?.find(stream => stream.codec_type === 'audio')
    let durationMs = Math.round(Number(format?.duration ?? audio?.duration) * 1000)
    if (format?.format_name === 'aac' || (!durationMs && format?.format_name === 'flac' && audio?.codec_name === 'flac'))
      durationMs = await packetDurationMs(file, format.format_name, signal)
    check(audio && Number.isSafeInteger(durationMs) && durationMs > 0, 422, 'This audiobook has no readable audio track')
    const size = (await file.stat()).size
    if (format.format_name === 'mp3' || format.format_name === 'aac') {
      if (await incompleteFrames(file, size, format.format_name, signal)) throw incompleteAudio()
    } else if (format.format_name === 'flac') {
      await checkFlacEnd(file, durationMs, signal)
    } else {
      await checkAudioContainer(file, size, format.format_name, signal)
    }
    const tags = audioTags(audio, format)
    const [track, trackCount] = (tags.track ?? tags.tracknumber ?? '').split('/')
    const [disc, discCount] = (tags.disc ?? tags.discnumber ?? '').split('/')
    const author = tags.album_artist ?? tags.artist ?? tags.author
    const asin = (tags.audible_asin ?? tags.asin)?.toUpperCase()
    const seriesNumber = Number(tags.series_part ?? tags.series_index)
    const picture = streams.find(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic)
    return {
      chapterWritable: (chapters?.length ?? 0) <= 2000 &&
        streams.filter(stream => stream.codec_type === 'audio').length === 1 &&
        streams.every(stream => stream.codec_type === 'audio' || stream.disposition?.attached_pic ||
          (stream.codec_type === 'data' && stream.codec_tag_string === 'text' && chapters?.length)),
      album: tags.album,
      trackNumber: number(track),
      discNumber: number(disc),
      trackTotal: number(trackCount) ?? number(tags.tracktotal ?? tags.totaltracks),
      discTotal: number(discCount) ?? number(tags.disctotal ?? tags.totaldiscs),
      cover: includeCover ? await artwork(file, picture, signal) : undefined,
      metadata: {
        ...audioCredits(tags),
        ...(/^[A-Z0-9]{10}$/.test(asin) && { audibleId: asin }),
        title: tags.title ?? tags.album, authors: author ? [author] : [], description: tags.description ?? tags.comment,
        narrator: creditNames((tags.narrator ?? tags.narrators ?? tags.composer ?? '').split(/[;\r\n]/)),
        categories: tags.genre ? [tags.genre] : [],
        language: tags.language === 'und' ? undefined : tags.language, publisher: tags.publisher,
        publishedDate: tags.date?.match(/^\d{4}(?:-\d\d(?:-\d\d)?)?/)?.[0],
        seriesName: tags.series, seriesNumber: tags.series && Number.isFinite(seriesNumber) ? seriesNumber : undefined,
      },
      info: {
        durationMs, audioCodec: audio.codec_name,
        chapters: (chapters ?? []).slice(0, 2000).map((chapter) => ({
          title: chapter.tags?.title, startTimeMs: Math.round(Number(chapter.start_time) * 1000),
        })).filter(chapter => Number.isSafeInteger(chapter.startTimeMs) && chapter.startTimeMs >= 0 && chapter.startTimeMs < durationMs)
          .sort((a, b) => a.startTimeMs - b.startTimeMs),
      },
    }
  } catch (error) {
    signal?.throwIfAborted()
    check(error.code !== 'ENOENT', 503, 'Install FFmpeg to ingest audiobooks')
    if (error instanceof HTTPError) throw error
    throw new HTTPError(422, 'This audiobook could not be read')
  } finally {
    if (typeof source === 'string') await file.close()
  }
}
