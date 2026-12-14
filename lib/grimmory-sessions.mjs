import { check } from './common.mjs'
import { catalogSession } from './catalog-import-matches.mjs'

const changed = 'The source reading history changed. Preview again.'

export async function grimmorySessions(get, document, verify) {
  const seen = new Set()
  let records = document.books.reduce((sum, book) => sum + (book.finishedDates?.length ?? 0), 0)
  let bytes = Buffer.byteLength(JSON.stringify(document))
  async function read(book) {
    const sessions = []
    let total
    for (let page = 0; ; page++) {
      verify()
      const data = await get('reading-sessions/book/' + book.id + '?size=100&page=' + page)
      const count = data.page?.totalElements
      check(Number.isSafeInteger(count) && count >= 0 && data.page.number === page &&
        Array.isArray(data.content) && data.content.length === Math.min(100, count - page * 100) &&
        (page === 0 || count === total), 409, changed)
      total = count
      if (!page) {
        records += total
        check(records <= 20000, 413, 'Choose up to 20,000 sessions and finish dates.')
      }
      for (const entry of data.content) {
        check(entry?.bookId === book.id && Number.isSafeInteger(entry.id) && entry.id > 0 && !seen.has(entry.id), 409, changed)
        seen.add(entry.id)
        const audio = entry.bookType === 'AUDIOBOOK'
        const files = book.files.filter(file => entry.bookType && file.kind === entry.bookType)
        const session = files.length === 1 && catalogSession({
          sessionType: audio ? 'listen' : 'read', source: 'Grimmory', format: audio ? 'audiobook' : files[0].format,
          startedAt: entry.startTime, endedAt: entry.endTime, durationSeconds: entry.durationSeconds,
          progressDelta: entry.progressDelta, endProgress: entry.endProgress,
        })
        if (session) sessions.push({ ...session, bookFileId: files[0].id })
        else document.skipped.sessions++
      }
      if ((page + 1) * 100 >= total) break
    }
    if (sessions.length) {
      bytes += Buffer.byteLength(JSON.stringify(sessions)) + 12
      check(bytes <= 16 * 1024 ** 2, 413)
      book.sessions = sessions
    }
  }

  for (let index = 0; index < document.books.length; index += 4) {
    await Promise.all(document.books.slice(index, index + 4).map(read))
  }
}
