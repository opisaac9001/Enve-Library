import type { BookCard, CurrentlyReadingBook, EnveResumeBook } from '@bookorbit/types'

export interface ResumeAction {
  label: 'Read' | 'Listen' | 'Read along'
  fileId: number
  format: string
  percentage?: number
}

export interface ShelfBook {
  id: number
  title: string
  byline: string
  formats: string[]
  progress?: number
  actions?: ResumeAction[]
  hasCover: boolean
}

type SearchHit = Pick<BookCard, 'id' | 'title' | 'authors'> & { formats: string[] }

export function localBook(book: CurrentlyReadingBook | BookCard | SearchHit): ShelfBook {
  const reading = 'bookId' in book
  const formats = reading
    ? [book.readFileFormat, book.hasAudio ? 'Audio' : null]
    : 'files' in book
      ? book.files.map((file) => file.format)
      : book.formats
  return {
    id: reading ? book.bookId : book.id,
    title: book.title || 'Untitled',
    byline: book.authors.join(', '),
    formats: [...new Set(formats.filter((format): format is string => !!format))],
    progress: reading ? book.progress : undefined,
    hasCover: 'hasCover' in book ? book.hasCover : true,
  }
}

export function resumeBook(book: EnveResumeBook): ShelfBook {
  const actions: ResumeAction[] = []
  if (book.readFileId && book.readFileFormat) {
    const position = book.positions.find((item) => item.fileId === book.readFileId)
    actions.push({ label: 'Read', fileId: book.readFileId, format: book.readFileFormat, percentage: position?.percentage })
  }
  if (book.audioFile) {
    actions.push({ label: 'Listen', fileId: book.audioFile.id, format: book.audioFile.format, percentage: book.audioPosition?.percentage })
  }
  if (book.readAlongFileId) {
    const position = book.positions.find((item) => item.fileId === book.readAlongFileId)
    actions.push({ label: 'Read along', fileId: book.readAlongFileId, format: 'epub', percentage: position?.narrationPercentage ?? undefined })
  }
  return { ...localBook(book), actions }
}
