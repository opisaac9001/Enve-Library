import { accountPage } from './abs-account-page.mjs'
import { fold } from './contributors.mjs'
import { check, digest, integer } from './common.mjs'
import { absVisibility } from './abs-visibility.mjs'
import { absProgress } from './abs-playback.mjs'
import { card } from './catalog.mjs'
import { absItem, absMetadata, ebookFormats, ebooks, kinds } from './abs-items.mjs'

const directories = new Map([['authors', 'abs_authors'], ['narrators', 'abs_narrators'], ['series', 'abs_series']])
const displayName = ({ name, label }) => label ? name + ' (' + label + ')' : name
const sorts = new Map([
  ['sequence', "CAST(json_extract(b.metadata,'$.seriesNumber') AS REAL)"],
  ['media.metadata.title', "enve_fold(json_extract(b.metadata,'$.title'))"],
  ['media.metadata.authorName', "enve_fold(json_extract(b.metadata,'$.authors[0]'))"],
  ['media.metadata.authorNameLF', "enve_fold(json_extract(b.metadata,'$.authors[0]'))"],
  ['media.metadata.publishedYear', "json_extract(b.metadata,'$.publishedDate')"],
  ['media.duration', "json_extract(b.info,'$.durationMs')"],
  ['addedAt', 'b.added'], ['size', 'b.bytes'],
])
const facets = new Map([
  ['authors', 'authors'], ['series', 'seriesName'], ['narrators', 'narrator'],
  ['genres', 'categories'], ['tags', 'tags'], ['languages', 'language'], ['publishers', 'publisher'],
])

export const absFinished = `(EXISTS(SELECT 1 FROM reader_state f WHERE f.user=$user AND f.book=b.id AND f.status='read')
  OR b.id IN (SELECT book FROM abs_text WHERE user=$user AND finishedAt IS NOT NULL)
  OR EXISTS(SELECT 1 FROM playback p WHERE p.user=$user AND p.book=b.id
    AND json_extract(p.state,'$.completed')=1 AND json_extract(p.state,'$.resetAt') IS NULL))`
const started = `(EXISTS(SELECT 1 FROM reader_state f WHERE f.user=$user AND f.book=b.id AND f.status IN ('reading','rereading'))
  OR EXISTS(SELECT 1 FROM playback p WHERE p.user=$user AND p.book=b.id
    AND json_extract(p.state,'$.globalPositionMs')>0 AND json_extract(p.state,'$.resetAt') IS NULL)
  OR b.id IN (SELECT book FROM abs_text WHERE user=$user AND percentage>0))`
export const absUntouched = `(NOT ${started} AND NOT ${absFinished})`
const progressFilters = new Map([
  ['finished', absFinished], ['not-finished', 'NOT ' + absFinished],
  ['in-progress', `(${started} AND NOT ${absFinished})`],
  ['not-started', absUntouched],
])

export function absFilter(filter, user, library) {
  if (!filter || filter === 'all') return { condition: '', args: {} }
  if (filter === 'audiobooks') return { condition: "b.type='AUDIOBOOK'", args: {} }
  if (filter === 'ebooks') return { condition: ebooks, args: {} }
  const [name, encoded, extra] = filter.split('.')
  check((facets.has(name) || name === 'progress') && encoded && encoded.length <= 2048 && extra == null,
    400, 'Unsupported library filter')
  let value
  try {
    value = /^[a-f0-9]{64}$/.test(encoded) ? encoded : decodeURIComponent(Buffer.from(encoded, 'base64').toString())
  } catch {
    check(false)
  }
  check(value)
  if (name === 'progress') {
    const condition = progressFilters.get(value)
    check(condition, 400, 'Unsupported progress filter')
    return { condition, args: { $user: user }, all: value === 'finished' || value === 'not-started' }
  }
  const directory = directories.get(name)
  if (directory) {
    const predicate = /^[a-f0-9]{64}$/.test(value) ? 'id=$value'
      : "enve_fold(name || CASE WHEN label='' THEN '' ELSE ' ('||label||')' END)=enve_fold($value)"
    return { condition: `b.id IN (SELECT book FROM ${directory} WHERE library=$scope AND ${predicate})`,
      args: { $scope: library, $value: value } }
  }
  return { condition: 'EXISTS (SELECT 1 FROM json_each(b.metadata, $path) v WHERE v.value=$value)',
    args: { $path: '$.' + facets.get(name), $value: value } }
}

export function absCatalog(db, books, player) {
  db.function('abs_version', { deterministic: true }, (id, type, name, bytes, added) =>
    card({ id, primaryFile: { id, bookType: type, fileName: name, fileSizeKb: Math.floor(bytes / 1024), addedOn: added } }).files[0].version)
  db.function('abs_order', { deterministic: true }, text => fold(text).replace(/\d+/g, digits => {
    const number = digits.replace(/^0+(?=\d)/, '')
    return String(number.length).padStart(6, '0') + number
  }))
  db.function('abs_series_id', { deterministic: true }, (library, name, label) =>
    digest(JSON.stringify([library, name, label])))
  db.exec(`
    CREATE TEMP VIEW abs_text_positions AS
      SELECT p.user,p.book,b.library,p.version,p.data->>'$.text.updatedAt' started,p.data->>'$.text.percentage' percentage,
        CASE WHEN b.type='CBX' THEN p.data->>'$.text.page' END page,
        CASE WHEN b.type='CBX' THEN b.info->>'$.count' END pages
      FROM progress p JOIN catalog_books b ON b.id=p.book
        LEFT JOIN local_file_originals o ON o.book=b.id
      WHERE ${ebooks} AND p.data->>'$.text.updatedAt' IS NOT NULL
        AND (p.data->>'$.resetAt' IS NULL OR p.data->>'$.text.updatedAt' > p.data->>'$.resetAt')
        AND p.version=abs_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added);
    CREATE TEMP VIEW abs_text AS
      SELECT p.user,p.book,p.library,p.version,p.started,p.percentage,p.page,p.pages,
        EXISTS(SELECT 1 FROM abs_hidden_reading h WHERE h.user=p.user AND h.book=p.book AND h.version=p.version) hidden,
        max(p.started,coalesce(r.statusUpdatedAt,'')) updated,
        CASE WHEN r.status='read' THEN r.statusUpdatedAt
          WHEN p.percentage>=100 AND coalesce(r.statusUpdatedAt,'')<p.started THEN p.started END finishedAt
      FROM abs_text_positions p LEFT JOIN reader_state r ON r.book=p.book AND r.user=p.user
      UNION ALL
      SELECT r.user,r.book,b.library,abs_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added),
        r.statusUpdatedAt,0,NULL,NULL,0,r.statusUpdatedAt,r.statusUpdatedAt
      FROM reader_state r JOIN catalog_books b ON b.id=r.book
        LEFT JOIN local_file_originals o ON o.book=b.id
      WHERE r.status='read' AND ${ebooks} AND r.statusUpdatedAt IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM abs_text_positions p WHERE p.user=r.user AND p.book=r.book
          AND p.version=abs_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added));
    CREATE TEMP VIEW abs_covers AS
      SELECT book FROM local_cover_edits WHERE jpeg IS NOT NULL
      UNION ALL SELECT book FROM local_folder_covers
      UNION ALL SELECT book FROM local_audio_covers;
    CREATE TEMP VIEW abs_series AS SELECT b.id book, b.library,
      abs_series_id(b.library, enve_fold(b.metadata->>'$.seriesName'), enve_fold(s.label)) id,
      b.metadata->>'$.seriesName' name, coalesce(s.label,'') label, b.added,
      b.metadata->>'$.seriesNumber' sequence
      FROM catalog_books b LEFT JOIN local_series_labels s ON s.book=b.id
      WHERE ${kinds} AND json_type(b.metadata,'$.seriesName')='text' AND b.metadata->>'$.seriesName'<>'';
    CREATE TEMP VIEW abs_credits AS SELECT b.id book, b.library, c.person id, c.name, c.label, c.role, c.folded, b.added
      FROM local_contributor_credits c JOIN catalog_books b ON b.id=c.book
      WHERE ${kinds} AND c.role IN ('author','narrator');
    CREATE TEMP VIEW abs_authors AS SELECT * FROM abs_credits WHERE role='author';
    CREATE TEMP VIEW abs_narrators AS SELECT * FROM abs_credits WHERE role='narrator';
  `)
  const visibility = absVisibility(db)
  function audioProgress(user, id, state) {
    return absProgress(id, state, visibility.hidden(user, id))
  }

  const textState = db.prepare('SELECT * FROM abs_text WHERE user=? AND book=? AND version=?')
  function ebookProgress(row) {
    if (!row) return null
    const at = Date.parse(row.updated)
    const id = String(row.book)
    const finished = !!row.finishedAt
    const page = row.page >= 1 && row.page <= row.pages ? row.page : null
    return {
      id, libraryItemId: id, bookId: id, episodeId: null, duration: 0, currentTime: 0, progress: 0,
      ebookProgress: page ? (page - 1) / row.pages : row.percentage / 100,
      ebookLocation: page ? String(page) : null, isFinished: finished,
      hideFromContinueListening: !!row.hidden, lastUpdate: at, startedAt: Date.parse(row.started), finishedAt: finished ? Date.parse(row.finishedAt) : null,
    }
  }

  const creditRows = db.prepare('SELECT id,name,label,role,folded FROM abs_credits WHERE book=?')
  const seriesRow = db.prepare('SELECT id,name,label FROM abs_series WHERE book=?')
  function credits(book) {
    const people = new Map(creditRows.all(book.id).map(row => [row.role + ':' + row.folded, row]))
    const person = (role, name) => people.get(role + ':' + fold(name))
    const series = seriesRow.get(book.id)
    const authors = book.authors.map(name => person('author', name)).filter(Boolean)
    const narrators = book.narrators.map(name => person('narrator', name)).filter(Boolean)
    return {
      authors: authors.map(row => ({ id: row.id, name: displayName(row) })),
      narrators: narrators.map(displayName),
      series: series && { id: series.id, name: displayName(series) },
    }
  }

  function historyMetadata(row) {
    const book = card({ id: row.id, metadata: JSON.parse(row.metadata) })
    const duration = (JSON.parse(row.info)?.durationMs ?? 0) / 1000
    book.description = null
    return { metadata: absMetadata(book, credits(book), true), duration }
  }

  const bytes = db.prepare('SELECT bytes FROM visible_local_books WHERE id=?')
  const summarize = db.prepare('SELECT count(*) count,max(b.added) last,min(b.added) first FROM catalog_books b WHERE b.library=? AND ' + kinds)

  function libraries(account) {
    return account.assignedLibraries.map(({ id, name }, displayOrder) => {
      const row = summarize.get(id)
      return {
        id: String(id), name, displayOrder, icon: 'books-1', mediaType: 'book', provider: 'Enve Library',
        folders: [], settings: { markAsFinishedPercentComplete: 100, markAsFinishedTimeRemaining: 0 },
        numItems: row.count, createdAt: Date.parse(row.first) || 0, lastUpdate: Date.parse(row.last) || 0,
      }
    })
  }

  function filters(id) {
    const result = {}
    for (const [name, field] of facets) {
      const directory = directories.get(name)
      if (directory) {
        const entries = db.prepare(`SELECT id,min(name) name,min(label) label FROM ${directory} WHERE library=?
          GROUP BY id ORDER BY enve_fold(min(name)),id LIMIT 500`).all(id)
        result[name] = entries.map(row => name === 'narrators' ? displayName(row) : { id: row.id, name: displayName(row) })
        continue
      }
      const rows = db.prepare("SELECT DISTINCT v.value name FROM catalog_books b, json_each(b.metadata, ?) v " +
        "WHERE b.library=? AND " + kinds + " AND v.type='text' AND v.value<>'' ORDER BY name COLLATE NOCASE LIMIT 500")
        .all('$.' + field, id)
      result[name] = rows.map(row => row.name)
    }
    return result
  }

  async function edition(client, book) {
    const audio = book.files[0].kind === 'AUDIOBOOK'
    check(audio || ebookFormats.has(book.files[0].format), 404)
    const media = audio ? await player.manifest(client, book) : null
    const state = media && player.read(client.user, book)
    let progress = null
    if (!audio) progress = ebookProgress(textState.get(client.user, book.id, book.files[0].version))
    else if (state?.manifestRevision === media.revision) progress = audioProgress(client.user, book.id, state)
    return { book, media, progress, credits: credits(book), sizeBytes: bytes.get(book.id)?.bytes }
  }

  async function items(client, rows, expanded = false) {
    const output = []
    for (let n = 0; n < rows.length; n += 50) {
      const ids = rows.slice(n, n + 50).map(r => r.id)
      const cards = await books.batch(client, ids)
      for (const id of ids) {
        const book = cards.get(id)
        if (!book) continue
        const entry = await edition(client, book)
        output.push(absItem(book, entry.media, { ...entry, expanded }))
      }
    }
    return output
  }

  async function page(client, id, query, search = false) {
    const limit = integer(+(query.get('limit') ?? 50), 0, 200) || 200
    const page = integer(+(query.get('page') ?? 0), 0, Math.floor(1000000 / limit))
    const values = [id]
    let where = 'b.library=? AND ' + kinds
    const term = query.get('q')?.trim()
    if (search) check(term && term.length <= 256)
    if (term) {
      check(term.length <= 256)
      where += ` AND (EXISTS (SELECT 1 FROM json_tree(b.metadata) v WHERE v.type='text' AND instr(enve_fold(v.value),enve_fold(?))>0)
        OR EXISTS (SELECT 1 FROM abs_credits c WHERE c.book=b.id AND instr(enve_fold(c.label),enve_fold(?))>0)
        OR EXISTS (SELECT 1 FROM local_series_labels s WHERE s.book=b.id AND instr(enve_fold(s.label),enve_fold(?))>0))`
      values.push(term, term, term)
    }
    const filter = query.get('filter')
    const { condition, args } = absFilter(filter, client.user, id)
    if (condition) where += ' AND ' + condition
    const sort = query.get('sort') || (filter?.startsWith('series.') ? 'sequence' : 'media.metadata.title')
    const field = sorts.get(sort)
    check(field, 400, 'Unsupported library sort')
    const desc = query.get('desc') === '1' || query.get('desc') === 'true'
    const from = ' FROM catalog_books b WHERE ' + where
    const total = db.prepare('SELECT count(*) total' + from).get(args, ...values).total
    const rows = db.prepare('SELECT b.id' + from + ' ORDER BY ' + field + (desc ? ' DESC' : '') + ' NULLS LAST,b.id LIMIT ? OFFSET ?')
      .all(args, ...values, limit, page * limit)
    const minified = !search && !['0', 'false'].includes(query.get('minified'))
    const results = await items(client, rows, !minified)
    if (search) {
      const labels = field => db.prepare(`SELECT v.value name,count(DISTINCT b.id) numItems
        FROM catalog_books b,json_each(b.metadata,?) v WHERE b.library=? AND ${kinds}
        AND v.type='text' AND instr(enve_fold(v.value),enve_fold(?))>0
        GROUP BY v.value ORDER BY numItems DESC,name LIMIT ? OFFSET ?`).all('$.' + field, id, term, limit, page * limit)
      return { book: results.map(libraryItem => ({ libraryItem })), tags: labels('tags'), genres: labels('categories') }
    }
    return { results, total, limit, page, sortBy: sort, sortDesc: desc, mediaType: 'book', minified, filterBy: filter }
  }

  function recent(account, limit, library, unfinished = false) {
    const ids = account.assignedLibraries.map(row => row.id).filter(id => !library || id === library)
    return db.prepare("SELECT b.id,p.state FROM playback p JOIN catalog_books b ON b.id=p.book " +
      "LEFT JOIN local_file_originals o ON o.book=b.id " +
      "WHERE p.version=abs_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added) " +
      "AND p.user=? AND b.type='AUDIOBOOK' AND b.library IN (SELECT value FROM json_each(?)) " +
      (unfinished ? "AND json_extract(p.state,'$.completed')=0 AND json_extract(p.state,'$.globalPositionMs')>0 " +
        "AND json_extract(p.state,'$.resetAt') IS NULL " +
        (library ? "AND NOT EXISTS (SELECT 1 FROM abs_hidden_items h WHERE h.user=p.user AND h.book=p.book) " : '') : '') +
      'ORDER BY p.updated DESC,b.id LIMIT ?').all(account.id, JSON.stringify(ids), limit)
  }

  function progress(account, query, unfinished = false) {
    const source = `
      SELECT b.id book,p.updated,p.state,NULL started,NULL percentage,NULL page,NULL pages,NULL finishedAt,
        EXISTS(SELECT 1 FROM abs_hidden_items h WHERE h.user=p.user AND h.book=p.book) hidden
      FROM playback p JOIN catalog_books b ON b.id=p.book
        LEFT JOIN local_file_originals o ON o.book=b.id
      WHERE p.user=$user AND b.type='AUDIOBOOK' AND b.library IN (SELECT value FROM json_each($libraries))
        AND p.version=abs_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)
        ${unfinished ? "AND p.state->>'$.completed'=0 AND p.state->>'$.globalPositionMs'>0 AND p.state->>'$.resetAt' IS NULL" : ''}
      UNION ALL
      SELECT book,updated,NULL,started,percentage,page,pages,finishedAt,hidden FROM abs_text
      WHERE user=$user AND library IN (SELECT value FROM json_each($libraries))
        ${unfinished ? 'AND percentage>0 AND percentage<100 AND finishedAt IS NULL' : ''}`
    return accountPage(db, account, query, unfinished ? 25 : 50000, source, 'updated DESC,book', 'mediaProgress',
      row => row.state ? absProgress(row.book, JSON.parse(row.state), !!row.hidden) : ebookProgress(row))
  }

  return { libraries, filters, edition, items, page, recent, progress, historyMetadata, visibility, audioProgress }
}
