import { check } from './common.mjs'

const finishedCovers = 5
const listenedCovers = 25
const excludedGenre = "instr(lower(g.value),'audiobook')=0 AND instr(lower(g.value),'audio book')=0"
const display = (name, label) => label ? `${name} (${label})` : name

const visible = `b.type='AUDIOBOOK' AND b.library IN (SELECT value FROM json_each($libraries))`
const scope = (join = '') => `FROM activity a JOIN catalog_books b ON b.id=a.book ${join}
  WHERE a.user=$user AND a.seconds>0 AND json_extract(a.data,'$.sessionType')='listen'
  AND a.started>=$from AND a.started<=$to AND ${visible}`
const listens = scope()
const credited = view => scope(`JOIN ${view} c ON c.book=a.book`)
const finishes = `WITH done AS (SELECT f.book,max(f.at) at FROM (
    SELECT book,finishedAt at FROM book_finishes WHERE user=$user AND finishedAt>=$from AND finishedAt<=$to
    UNION ALL SELECT book,json_extract(state,'$.updatedAt') FROM playback WHERE user=$user
      AND json_extract(state,'$.completed')=1 AND json_extract(state,'$.resetAt') IS NULL
      AND json_extract(state,'$.updatedAt')>=$from AND json_extract(state,'$.updatedAt')<=$to
  ) f JOIN catalog_books b ON b.id=f.book WHERE ${visible} GROUP BY f.book)`

export function absYear(db, native, catalog) {
  const cache = new Map()
  const statement = sql => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql)

  function people(args, view, limit) {
    return statement(`SELECT min(c.name) name,min(c.label) label,total(a.seconds) time ${credited(view)}
      GROUP BY c.id ORDER BY time DESC,enve_fold(min(c.name)),c.id LIMIT ${limit}`).all(args)
      .map(row => ({ name: display(row.name, row.label), time: Math.round(row.time) }))
  }

  return (client, year) => {
    check(/^\d{4}$/.test(String(year)) && +year >= 2000, 400, 'Choose a year from 2000 to 9999.')
    const account = native.account(client.user)
    check(account, 401)
    const args = {
      $user: client.user, $libraries: JSON.stringify(account.assignedLibraries.map(library => library.id)),
      $from: `${year}-01-01`, $to: `${year}-12-31T23:59:59.999Z`,
    }

    const totals = statement(`SELECT count(*) sessions,total(a.seconds) time,count(DISTINCT a.book) books ${listens}`).get(args)
    const month = statement(`SELECT CAST(substr(a.started,6,2) AS INTEGER)-1 month,total(a.seconds) time ${listens}
      GROUP BY month ORDER BY time DESC,month LIMIT 1`).get(args)
    const genres = statement(`SELECT g.value genre,total(a.seconds) time ${scope("JOIN json_each(b.metadata,'$.categories') g")}
      AND g.type='text' AND g.value<>'' AND ${excludedGenre} GROUP BY g.value ORDER BY time DESC,g.value LIMIT 3`).all(args)
    const narrator = people(args, 'abs_narrators', 1)[0] ?? null

    const finished = statement(`${finishes} SELECT count(*) n FROM done`).get(args).n
    const longest = statement(`${finishes} SELECT d.book,d.at,b.metadata,b.info FROM done d JOIN catalog_books b ON b.id=d.book
      WHERE json_extract(b.info,'$.durationMs')>0 ORDER BY json_extract(b.info,'$.durationMs') DESC,d.at,d.book LIMIT 1`).get(args)
    const finishedIds = statement(`${finishes} SELECT book FROM done WHERE book IN (SELECT book FROM abs_covers) ORDER BY at DESC,book LIMIT ${finishedCovers}`)
      .all(args).map(row => String(row.book))
    const listenedIds = statement(`SELECT a.book ${listens} AND a.book IN (SELECT book FROM abs_covers) GROUP BY a.book ORDER BY max(a.started) DESC,a.book
      LIMIT ${listenedCovers + finishedCovers}`).all(args).map(row => String(row.book))
      .filter(id => !finishedIds.includes(id)).slice(0, listenedCovers)

    let longestAudiobookFinished = null
    if (longest) {
      const { metadata, duration } = catalog.historyMetadata({ id: longest.book, metadata: longest.metadata, info: longest.info })
      longestAudiobookFinished = {
        id: String(longest.book), title: metadata.title, duration: Math.round(duration), finishedAt: Date.parse(longest.at),
      }
    }

    const time = Math.round(totals.time)
    return {
      totalListeningSessions: totals.sessions,
      totalListeningTime: time,
      totalBookListeningTime: time,
      totalPodcastListeningTime: 0,
      topAuthors: people(args, 'abs_authors', 3),
      topGenres: genres.map(row => ({ genre: row.genre, time: Math.round(row.time) })),
      mostListenedNarrator: narrator,
      mostListenedMonth: month ? { month: month.month, time: Math.round(month.time) } : null,
      numBooksFinished: finished,
      numBooksListened: totals.books,
      longestAudiobookFinished,
      booksWithCovers: listenedIds,
      finishedBooksWithCovers: finishedIds,
    }
  }
}
