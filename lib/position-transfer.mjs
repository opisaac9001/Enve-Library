import { check } from './common.mjs'
import { mediaFingerprint } from './media-fingerprint.mjs'

const maxFile = 2 * 1024 ** 3
const maxBytes = 8 * 1024 ** 3
export const maxPositionFiles = 500
const hashPattern = /^[0-9a-f]{64}$/
const formatPattern = /^[a-z0-9]{2,12}$/
const orderedEvidence = 'ordered-track-metadata-v1'
const safeId = value => Number.isSafeInteger(value) && value > 0
const format = value => typeof value === 'string' && formatPattern.test(value)
const owns = (proof) => typeof proof?.sha256 === 'string' && hashPattern.test(proof.sha256) &&
  safeId(proof.bytes) && proof.bytes <= maxFile

export async function mayVerifyPositions(client) {
  const account = await client.get('users/me')
  check(account.id === client.user, 401)
  return !account.permissions?.demoUser && Boolean(account.permissions?.admin || account.permissions?.canDownload)
}

export function positionFingerprintBudget(client, signal) {
  let bytes = 0
  let files = 0
  return (path, limit = maxFile) => {
    check(!signal.aborted, 408, 'File verification timed out')
    check(++files <= maxPositionFiles, 413, 'Choose fewer books to verify their resume positions')
    return mediaFingerprint(client, path, signal, Math.min(limit, maxFile), size => {
      bytes += size
      check(bytes <= maxBytes, 413, 'Choose fewer books to verify their resume positions')
    })
  }
}

export function positionProbeBudget(client, signal) {
  let remaining = maxPositionFiles
  return async path => {
    check(!signal.aborted, 408, 'Media verification timed out')
    check(remaining-- > 0, 413, 'Choose fewer books to verify their files')
    const response = await client.request(path, 'bytes=0-0', signal)
    const size = response.status === 206 && /^bytes 0-0\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]
    await response.body?.cancel()
    return size ? Number(size) : null
  }
}

function textResource(book, file) {
  return 'books/' + book.id + '/content?bookType=' + encodeURIComponent(file.kind)
}

function audioResource(book, asset) {
  return 'audiobooks/' + book.id + '/stream?bookType=AUDIOBOOK' +
    (asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex)
}

function uniqueTextFile(book, file) {
  return file && file.kind !== 'AUDIOBOOK' && !file.folder &&
    book.files.filter(other => other.kind === file.kind).length === 1
}

function validAudioAssets(media) {
  return media.assets.length <= maxPositionFiles && media.assets.every(asset =>
    safeId(asset.durationMs) && format(asset.format) &&
    (asset.trackIndex == null || (Number.isSafeInteger(asset.trackIndex) && asset.trackIndex >= 0)))
}

async function optional(read) {
  try {
    return await read()
  } catch (error) {
    if ([404, 412, 422].includes(error.status)) return null
    throw error
  }
}

export async function exportPositionProof(client, book, saved, player, hash, marks = []) {
  const reading = []
  const requested = new Set(saved.positions.filter(point => point.textUpdatedAt || point.narrationUpdatedAt)
    .map(point => point.fileId))
  for (const mark of marks) if (mark.locator || mark.page != null) requested.add(mark.fileId)
  for (const fileId of requested) {
    const file = book.files.find(file => file.id === fileId)
    if (!uniqueTextFile(book, file)) continue
    const identity = await optional(() => hash(textResource(book, file)))
    if (identity) reading.push({ fileId, format: file.format, ...identity })
  }
  let audio
  if (saved.audioPosition || marks.some(mark => mark.kind === 'audio')) {
    const media = saved.manifest ?? await optional(() => player.manifest(client, book))
    if (media && validAudioAssets(media)) {
      const fileId = media.assets[0]?.fileId
      const sequence = saved.audioPosition?.manifestRevision === media.revision ?
        media.assets.findIndex(asset => asset.assetId === saved.audioPosition.assetId) : -1
      if (sequence >= 0 || marks.some(mark => mark.kind === 'audio' && mark.fileId === fileId)) {
        const tracks = []
        for (const asset of media.assets) {
          const identity = await optional(() => hash(audioResource(book, asset)))
          if (!identity) break
          tracks.push({ format: asset.format, durationMs: asset.durationMs, ...identity })
        }
        const latest = tracks.length === media.assets.length ? await optional(() => player.manifest(client, book)) : null
        if (latest?.revision === media.revision) audio = { fileId, tracks, ...(sequence >= 0 && { sequence }) }
      }
    }
  }
  return { reading, ...(audio && { audio }) }
}

function portableWrites(point) {
  const writes = []
  if (typeof point.textUpdatedAt === 'string' && (point.locator || point.pageNumber != null || Number.isFinite(point.percentage))) {
    const text = point.locator ? { locator: point.locator } : point.pageNumber != null ? { page: point.pageNumber } : null
    writes.push({ kind: 'text', editedAt: point.textUpdatedAt, percentage: point.percentage, ...(text && { text }) })
  }
  if (typeof point.narrationUpdatedAt === 'string') {
    writes.push({ kind: 'narration', editedAt: point.narrationUpdatedAt, percentage: point.narrationPercentage,
      narration: { seconds: point.positionSeconds, fragment: point.mediaOverlayFragment, sectionIndex: point.mediaOverlaySectionIndex } })
  }
  return writes
}

export function readPositionTransfer(book, marks = []) {
  const raw = book.positionProof
  const points = Array.isArray(book.positions) ? book.positions.slice(0, 50) : []
  const fingerprints = new Map()
  for (const entry of Array.isArray(raw?.reading) ? raw.reading.slice(0, 50) : []) {
    if (owns(entry) && safeId(entry.fileId) && format(entry.format)) {
      if (fingerprints.has(entry.fileId)) fingerprints.set(entry.fileId, null)
      else fingerprints.set(entry.fileId, entry)
    }
  }
  const requested = new Map()
  for (const mark of marks) {
    if (mark.locator || mark.page != null) requested.set(mark.fileId, [])
  }
  const seen = new Set()
  const chapters = new Set()
  for (const point of points) {
    if (!safeId(point?.fileId) || seen.has(point.fileId)) continue
    seen.add(point.fileId)
    if (point.resolveChapter === true && typeof point.locator?.href === 'string') chapters.add(point.fileId)
    requested.set(point.fileId, portableWrites(point))
  }
  const reading = []
  let unverified = 0
  for (const [sourceId, writes] of requested) {
    const proof = fingerprints.get(sourceId)
    if (proof) {
      const { sha256, bytes, format } = proof
      reading.push({ sourceId, sha256, bytes, format, writes, ...(chapters.has(sourceId) && { resolveChapter: true }) })
    } else unverified += writes.length
  }
  if (book.ebookPosition) {
    const { bytes, format, percentage, capturedAt } = book.ebookPosition
    if (!points.length && !book.files?.length && book.editionKind !== 'audio' && ['epub', 'pdf', 'cbz', 'cbr', 'cb7'].includes(format) &&
        safeId(bytes) && bytes <= maxFile && Number.isFinite(percentage) && percentage > 0 && percentage <= 100 &&
        typeof capturedAt === 'string' && Number.isFinite(Date.parse(capturedAt))) {
      reading.push({ evidence: 'ebook-size-v1', bytes, format,
        writes: [{ kind: 'text', editedAt: capturedAt, percentage }] })
    } else unverified++
  }
  let audio
  const { fileId, sequence, tracks, evidence } = raw?.audio ?? {}
  const ordered = evidence === orderedEvidence
  const validTracks = Array.isArray(tracks) && tracks.length > 0 && tracks.length <= maxPositionFiles &&
    tracks.every(track => (ordered ? safeId(track?.bytes) : owns(track)) && safeId(track.durationMs) && format(track.format))
  const wantsBookmarks = safeId(fileId) && marks.some(mark => mark.kind === 'audio' && mark.fileId === fileId)
  const { capturedAt, positionMs, globalPositionMs } = book.audiobookPosition ?? {}
  const validPosition = validTracks && typeof capturedAt === 'string' && (ordered ?
    Number.isSafeInteger(globalPositionMs) && globalPositionMs >= 0 &&
      globalPositionMs <= tracks.reduce((sum, track) => sum + track.durationMs, 0) :
    Number.isSafeInteger(sequence) && sequence >= 0 && sequence < tracks.length &&
      Number.isSafeInteger(positionMs) && positionMs >= 0 && positionMs <= tracks[sequence].durationMs)
  if (validTracks && (wantsBookmarks || validPosition)) {
    audio = {
      ...(safeId(fileId) && { sourceId: fileId }),
      ...(ordered && { evidence }),
      ...(validPosition && (ordered ? { globalPositionMs, capturedAt } : { sequence, positionMs, capturedAt })),
      tracks: tracks.map(({ sha256, bytes, durationMs, format }) => ({ sha256, bytes, durationMs, format })),
    }
  }
  if (book.audiobookPosition && !validPosition) unverified++
  const proven = reading.reduce((count, entry) => count + entry.writes.length, 0) + Number(validPosition)
  return { reading, audio, proven, unverified }
}

export async function verifyPositionTransfer(client, book, positions, player, hash, probe) {
  const reading = []
  const associated = new Map()
  let rejected = positions.unverified
  for (const proof of positions.reading) {
    const files = book.files.filter(file => file.format === proof.format && uniqueTextFile(book, file))
    if (files.length !== 1) {
      rejected += proof.writes.length
      continue
    }
    const [file] = files
    if (!associated.has(file.id)) associated.set(file.id, [])
    associated.get(file.id).push({ file, proof })
  }
  for (const candidates of associated.values()) {
    if (candidates.length !== 1) {
      rejected += candidates.reduce((count, { proof }) => count + proof.writes.length, 0)
      continue
    }
    const [{ file, proof }] = candidates
    if (proof.evidence === 'ebook-size-v1') {
      // A byte count can carry a fraction, never a locator or a mark's source file ID.
      if (probe && await optional(() => probe(textResource(book, file))) === proof.bytes)
        reading.push({ file, writes: proof.writes })
      else rejected++
      continue
    }
    const identity = await optional(() => hash(textResource(book, file), proof.bytes))
    if (identity?.sha256 !== proof.sha256 || identity.bytes !== proof.bytes) {
      rejected += proof.writes.length
      continue
    }
    let writes = proof.writes
    if (proof.resolveChapter && file.kind === 'EPUB') {
      const info = await optional(() => client.get('epub/' + book.id + '/info?bookType=EPUB'))
      writes = writes.flatMap(write => {
        const anchor = write.text?.locator
        if (!anchor) return [write]
        let path
        try { path = decodeURIComponent(anchor.href) } catch { return [] }
        const matches = (info?.spine ?? []).filter(item => item.linear !== false &&
          ['application/xhtml+xml', 'text/html'].includes(item.mediaType) &&
          (item.href === path || item.href === info.rootPath + path))
        if (matches.length !== 1) return []
        const href = matches[0].href.split('/').map(encodeURIComponent).join('/')
        return [{ ...write, text: { locator: { ...anchor, href, type: matches[0].mediaType } } }]
      })
      rejected += proof.writes.length - writes.length
    }
    reading.push({ file, sourceId: proof.sourceId, writes })
  }
  let audio
  if (positions.audio) {
    const proof = positions.audio
    const ordered = proof.evidence === orderedEvidence
    const audioFiles = book.files.filter(file => file.kind === 'AUDIOBOOK')
    const media = (ordered ? audioFiles.length === 1 && probe : audioFiles.length) ?
      await optional(() => player.manifest(client, book)) : null
    const sourceDuration = proof.tracks.reduce((total, track) => total + track.durationMs, 0)
    // Grimmory can round a single recording to whole seconds. Still require its exact SHA-256.
    const tolerance = !ordered && proof.tracks.length === 1 && sourceDuration % 1000 === 0 ? 999 : 50
    if (media && validAudioAssets(media) && media.assets.length === proof.tracks.length &&
        (!ordered || Math.abs(media.totalDurationMs - sourceDuration) <= 1000) &&
        media.assets.every((asset, i) => asset.format === proof.tracks[i].format &&
          Math.abs(asset.durationMs - proof.tracks[i].durationMs) <= tolerance)) {
      let complete = true
      for (const [i, asset] of media.assets.entries()) {
        const track = proof.tracks[i]
        const path = audioResource(book, asset)
        if (ordered) complete = await probe(path) === track.bytes
        else {
          const identity = await optional(() => hash(path, track.bytes))
          complete = identity?.sha256 === track.sha256 && identity.bytes === track.bytes
        }
        if (!complete) break
      }
      const latest = complete ? await optional(() => player.manifest(client, book)) : null
      if (latest?.revision === media.revision) {
        audio = { media, ...proof }
        if (proof.globalPositionMs != null && proof.globalPositionMs <= media.totalDurationMs) {
          const asset = media.assets.findLast(track => track.startMs <= proof.globalPositionMs)
          if (asset) Object.assign(audio, { sequence: asset.sequence, positionMs: proof.globalPositionMs - asset.startMs })
        }
      }
    }
    if ((proof.sequence != null || proof.globalPositionMs != null) && audio?.sequence == null) rejected++
  }
  return { reading, audio, rejected }
}

