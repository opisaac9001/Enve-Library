import type { EnveDiscoveryBook, EnveDiscoveryMode } from '@bookorbit/types'

export function editionActions(book: EnveDiscoveryBook, mode: EnveDiscoveryMode) {
  const actions = []
  if (book.readFileId && book.readFileFormat) {
    actions.push({ label: 'Read', fileId: book.readFileId, format: book.readFileFormat, percentage: book.readPercentage })
  }
  if (book.audioFile) {
    const audio = { label: 'Listen', fileId: book.audioFile.id, format: book.audioFile.format, percentage: book.audioPercentage }
    if (mode === 'listen' || (mode !== 'read' && !book.readPercentage && book.audioPercentage)) actions.unshift(audio)
    else actions.push(audio)
  }
  if (book.readAlongFileId) {
    const narration = { label: 'Read along', fileId: book.readAlongFileId, format: 'epub', percentage: book.narrationPercentage }
    if (mode === 'read-along') actions.unshift(narration)
    else actions.push(narration)
  }
  return actions.map(({ label, fileId, format, percentage }) => ({
    label,
    percentage,
    to: {
      name: 'reader',
      params: { bookId: book.id, fileId },
      query: {
        format,
        readAlong: label === 'Read along' ? '1' : undefined,
        at: label === 'Listen' && percentage === 100 ? '0' : undefined,
      },
    },
  }))
}
