import { absUntouched } from './abs-catalog.mjs'
import { check, integer } from './common.mjs'
import { ebooks, kinds } from './abs-items.mjs'

const order = 's.sequence IS NULL,s.sequence,s.added,s.book'
const live = "json_extract(p.state,'$.resetAt') IS NULL"
const hidden = 'SELECT series FROM abs_hidden_series WHERE user=$user'
const display = ({ name, label }) => label ? name + ' (' + label + ')' : name
const shelf = (id, label, key, type, entities) => ({ id, label, labelStringKey: key, type, entities })

export function absHome(db, native, catalog, people, series) {
  const reading = db.prepare(`SELECT book id FROM abs_text WHERE user=$user AND library=$library
    AND hidden=0 AND percentage>0 AND percentage<100 AND finishedAt IS NULL ORDER BY updated DESC,book LIMIT $limit`)
  const continuing = db.prepare(`WITH members AS (
      SELECT s.id,s.book,s.name,s.label,s.sequence,s.added,b.type='AUDIOBOOK' audio,
        max(coalesce(p.updated,''),coalesce(t.updated,''),coalesce(r.statusUpdatedAt,'')) updated,
        (r.book IS NOT NULL OR t.finishedAt IS NOT NULL OR
          coalesce(json_extract(p.state,'$.completed')=1 AND ${live},0)) finished,
        (coalesce(t.percentage>0 AND t.percentage<100 AND t.finishedAt IS NULL,0) OR
          coalesce(json_extract(p.state,'$.completed')=0 AND ${live} AND json_extract(p.state,'$.globalPositionMs')>0,0)) active
      FROM abs_series s JOIN catalog_books b ON b.id=s.book
      LEFT JOIN playback p ON p.user=$user AND p.book=s.book
      LEFT JOIN reader_state r ON r.user=$user AND r.book=s.book AND r.status='read'
      LEFT JOIN abs_text t ON t.user=$user AND t.book=s.book
      WHERE s.library=$library AND s.id NOT IN (${hidden})),
    eligible AS (SELECT id,audio,max(updated) recent FROM members GROUP BY id,audio HAVING max(finished)=1 AND max(active)=0),
    candidates AS (SELECT m.*,e.recent,
        row_number() OVER (PARTITION BY m.id ORDER BY e.recent DESC,m.audio DESC,m.sequence IS NULL,m.sequence,m.added,m.book) n
      FROM members m JOIN eligible e ON e.id=m.id AND e.audio=m.audio WHERE NOT m.finished)
    SELECT c.id series,c.book id,c.name,c.label,c.sequence,c.recent FROM candidates c
    WHERE n=1 ORDER BY recent DESC,series LIMIT $limit`)
  const added = db.prepare(`SELECT b.id FROM catalog_books b WHERE b.library=$library AND ${kinds}
    ORDER BY b.added DESC NULLS LAST,b.id LIMIT $limit`)
  const discover = db.prepare(`WITH books AS (
      SELECT b.id,s.id series,NOT ${absUntouched} touched,
        row_number() OVER (PARTITION BY s.id ORDER BY ${order}) n
      FROM catalog_books b LEFT JOIN abs_series s ON s.book=b.id WHERE b.library=$library AND ${kinds})
    SELECT id FROM books WHERE NOT touched AND (series IS NULL OR (n=1
      AND series NOT IN (SELECT series FROM books WHERE series IS NOT NULL AND touched)))
    ORDER BY random() LIMIT $limit`)
  const again = type => db.prepare(`SELECT b.id,max(coalesce(p.updated,''),coalesce(t.updated,''),coalesce(r.statusUpdatedAt,'')) stamp FROM catalog_books b
    LEFT JOIN playback p ON p.user=$user AND p.book=b.id AND json_extract(p.state,'$.completed')=1 AND ${live}
    LEFT JOIN reader_state r ON r.user=$user AND r.book=b.id AND r.status='read'
    LEFT JOIN abs_text t ON t.user=$user AND t.book=b.id AND t.finishedAt IS NOT NULL
    WHERE b.library=$library AND ${type} AND (p.book IS NOT NULL OR r.book IS NOT NULL OR t.book IS NOT NULL)
    ORDER BY stamp DESC,b.id LIMIT $limit`)
  const listened = again("b.type='AUDIOBOOK'")
  const read = again(ebooks)

  function scope(client, verify, library) {
    verify()
    const account = native.account(client.user)
    check(account?.assignedLibraries.some(row => row.id === library), 404)
    return account
  }

  return async function home(client, verify, libraryId, query) {
    const library = integer(libraryId)
    const limit = integer(+(query.get('limit') ?? 25), 1, 200)
    const account = scope(client, verify, library)
    const args = { $user: client.user, $library: library, $limit: limit }
    const ids = {
      listening: catalog.recent(account, limit, library, true),
      reading: reading.all(args),
      series: continuing.all(args),
      added: added.all({ $library: library, $limit: limit }),
      discover: discover.all(args),
      listened: listened.all(args),
      read: read.all(args),
    }
    const unique = [...new Map(Object.values(ids).flat().map(row => [row.id, { id: row.id }])).values()]
    const hydrated = []
    let budget = 16 * 1024 * 1024
    for (let i = 0; i < unique.length; i += 50) {
      scope(client, verify, library)
      const batch = await catalog.items(client, unique.slice(i, i + 50))
      budget -= Buffer.byteLength(JSON.stringify(batch))
      check(budget >= 0, 413, 'Choose a smaller shelf limit.')
      hydrated.push(...batch)
    }
    scope(client, verify, library)
    const items = new Map(hydrated.filter(item => item.libraryId === String(library)).map(item => [+item.id, item]))
    const pick = rows => rows.map(row => items.get(row.id)).filter(Boolean)

    const resume = rows => pick(rows).map(item => ({ ...item, progressLastUpdate: item.userMediaProgress?.lastUpdate }))
    const replay = rows => rows.filter(row => items.has(row.id)).map(row => ({
      ...items.get(row.id), finishedAt: Date.parse(row.stamp),
    }))
    const nextInSeries = ids.series.filter(row => items.has(row.id)).map(row => ({
      ...items.get(row.id),
      prevBookInProgressLastUpdate: Date.parse(row.recent),
      series: { id: row.series, name: display(row), sequence: row.sequence == null ? null : String(row.sequence) },
    }))
    const recentSeries = await series.list(client, verify, library,
      new URLSearchParams({ limit: String(Math.min(5, limit)), sort: 'addedAt', desc: '1' }), true)
    scope(client, verify, library)
    const authors = people.list(client, verify, library,
      new URLSearchParams({ limit: String(limit), sort: 'addedAt', desc: '1' }), 'author')

    return [
      shelf('continue-listening', 'Continue Listening', 'LabelContinueListening', 'book', resume(ids.listening)),
      shelf('continue-reading', 'Continue Reading', 'LabelContinueReading', 'book', resume(ids.reading)),
      shelf('continue-series', 'Continue Series', 'LabelContinueSeries', 'book', nextInSeries),
      shelf('recently-added', 'Recently Added', 'LabelRecentlyAdded', 'book', pick(ids.added)),
      shelf('recent-series', 'Recent Series', 'LabelRecentSeries', 'series', recentSeries.results.filter(row => row.books.length)),
      shelf('discover', 'Discover', 'LabelDiscover', 'book', pick(ids.discover)),
      shelf('listen-again', 'Listen Again', 'LabelListenAgain', 'book', replay(ids.listened)),
      shelf('read-again', 'Read Again', 'LabelReadAgain', 'book', replay(ids.read)),
      shelf('newest-authors', 'Newest Authors', 'LabelNewestAuthors', 'authors', authors.results),
    ].filter(row => row.entities.length)
  }
}
