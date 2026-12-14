import { check } from './common.mjs'
import { sourceManifest } from './audio.mjs'
import { exportPositionProof, maxPositionFiles, positionFingerprintBudget } from './position-transfer.mjs'
import { grimmoryProgress } from './grimmory-progress.mjs'
import { grimmoryMarks } from './grimmory-marks.mjs'

export function grimmoryLocations(read, userId, signal, { includeMarks, includePositions }) {
  const source = {
    request: path => read(path, 'verify'),
    async get(path) {
      const info = await read(path)
      if (info.folderBased) {
        check(Array.isArray(info.tracks) && info.tracks.length <= maxPositionFiles && info.tracks.every((track, index) =>
          track?.index === index && Number.isSafeInteger(track.durationMs) && track.durationMs > 0 &&
          typeof track.fileName === 'string'), 409, 'Check the source track order before importing.')
      }
      return { ...info, chapters: [] }
    },
  }
  const hash = positionFingerprintBudget(source, signal)
  let count = 0

  return async (raw, book, skipped) => {
    let media
    async function audioOffset(index, positionMs) {
      if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(positionMs) || positionMs < 0) return null
      media ??= await sourceManifest(source, book)
      const asset = media.assets[index]
      return asset?.trackIndex === index && positionMs <= asset.durationMs ? asset.startMs + positionMs : null
    }
    const progress = raw.audiobookProgress
    if (includePositions && progress?.trackIndex != null && book.files.filter(file => file.kind === 'AUDIOBOOK').length === 1) {
      const positionMs = await audioOffset(progress.trackIndex, progress.positionMs)
      if (positionMs == null) skipped.positions++
      raw = { ...raw, audiobookProgress: positionMs == null ? null : { ...progress, trackIndex: null, positionMs } }
    }
    const { positions, audio, skipped: unsupported } = includePositions
      ? grimmoryProgress(raw, book) : { positions: [], audio: null, skipped: 0 }
    skipped.positions += unsupported
    if (includeMarks) {
      const { marks, skipped: omitted } = await grimmoryMarks(read, book, userId, audioOffset)
      count += marks.length + omitted
      check(count <= 10000, 413, 'Choose up to 10,000 bookmarks and highlights.')
      skipped.marks += omitted
      book.marks = marks
    }
    if (!positions.length && !audio && !book.marks?.length) return
    let audioPosition
    if (audio) {
      media ??= await sourceManifest(source, book)
      const asset = media.assets.findLast(track => track.startMs <= audio.globalPositionMs)
      if (asset && audio.globalPositionMs <= media.totalDurationMs && asset.fileId === audio.fileId) {
        audioPosition = { manifestRevision: media.revision, assetId: asset.assetId,
          positionMs: audio.globalPositionMs - asset.startMs, capturedAt: audio.capturedAt }
      }
    }
    const proof = await exportPositionProof(source, book, { positions, audioPosition, manifest: media },
      { manifest: sourceManifest }, hash, book.marks)
    book.positionProof = proof
    book.positions = positions.filter(point => proof.reading.some(file => file.fileId === point.fileId))
    skipped.positions += positions.length - book.positions.length
    if (audio) {
      if (proof.audio?.sequence != null && proof.audio.fileId === audio.fileId) book.audiobookPosition = audioPosition
      else skipped.positions++
    }
    if (book.marks) {
      const kept = book.marks.filter(mark => (mark.kind === 'annotations' && !mark.geometry) || (mark.kind === 'audio'
        ? proof.audio?.fileId === mark.fileId : proof.reading.some(file => file.fileId === mark.fileId)))
      skipped.marks += book.marks.length - kept.length
      book.marks = kept
    }
  }
}
