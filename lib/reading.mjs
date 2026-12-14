import { check, integer, timestamp, transaction } from './common.mjs'

function fraction(value, max = 1) {
  check(Number.isFinite(value) && value >= 0 && value <= max)
  return value
}

export function locator(value, file) {
  check(['epub', 'kepub'].includes(file.format) && typeof value?.href === 'string')
  const { href, type, locations, text, title } = value
  check(['application/xhtml+xml', 'text/html'].includes(type))
  let path
  try {
    path = decodeURIComponent(href)
  } catch {
    check(false)
  }
  check(
    path.length <= 2048 &&
      !/[\\:?#%\x00-\x1f]/.test(path) &&
      path.split('/').every((p) => p && p !== '.' && p !== '..'),
  )
  check(locations === undefined || (locations && typeof locations === 'object' && !Array.isArray(locations)))
  const anchors = locations ?? {}
  const clean = {}
  for (const key of ['progression', 'totalProgression'])
    if (key in anchors) clean[key] = fraction(anchors[key])
  if ('position' in anchors) clean.position = integer(anchors.position)
  if ('fragments' in anchors) {
    check(
      Array.isArray(anchors.fragments) &&
        anchors.fragments.length <= 16 &&
        anchors.fragments.every((f) => typeof f === 'string' && f.length <= 512 && /^[^()\s]+$/.test(f)),
    )
    clean.fragments = anchors.fragments
  }
  if ('cssSelector' in anchors) {
    check(typeof anchors.cssSelector === 'string' && anchors.cssSelector.length <= 1024)
    clean.cssSelector = anchors.cssSelector
  }
  check(Object.keys(clean).length === Object.keys(anchors).length)
  check(Object.keys(clean).length || (typeof text?.highlight === 'string' && text.highlight.trim()))
  check(title == null || (typeof title === 'string' && title.length <= 1000))
  if (text != null)
    check(
      typeof text === 'object' &&
        !Array.isArray(text) &&
        Object.entries(text).every(
          ([k, v]) =>
            ['before', 'highlight', 'after'].includes(k) && typeof v === 'string' && v.length <= 4096,
        ),
    )
  return { href, type, locations: clean, title, text }
}

function change(write, file) {
  const { kind, text, narration } = write
  check(file.kind !== 'AUDIOBOOK')
  const updatedAt = timestamp(write.editedAt)
  check(Date.parse(updatedAt) <= Date.now() + 300000)
  const percentage = fraction(write.percentage, 100)
  check(
    Object.keys(write).every((key) =>
      ['kind', 'text', 'narration', 'fileId', 'percentage', 'editedAt'].includes(key),
    ),
  )
  if (kind === 'text' && !text && !narration) return { percentage, updatedAt }
  if (kind === 'text') {
    check(!narration && text && Object.keys(text).length === 1)
    if (!text.locator) check(['pdf', 'cbz', 'cbr', 'cb7', 'djvu'].includes(file.format))
    const position = text.locator ? { locator: locator(text.locator, file) } : { page: integer(text.page, 1, file.comic?.count) }
    return { percentage, updatedAt, ...position }
  }
  check(kind === 'narration' && narration)
  if (text != null) check(text.locator && Object.keys(text).length === 1)
  check(narration.seconds == null || (Number.isFinite(narration.seconds) && narration.seconds >= 0))
  check(narration.seconds != null || (narration.fragment && narration.sectionIndex != null))
  const { seconds, fragment, sectionIndex } = narration
  if (fragment != null) check(typeof fragment === 'string' && fragment.length <= 1024)
  if (sectionIndex != null) integer(sectionIndex, 0)
  return { seconds, fragment, sectionIndex, percentage, updatedAt }
}

export function reading(db, catalog, audio) {
  db.exec(`CREATE TABLE IF NOT EXISTS progress (
    user INTEGER, book INTEGER, version TEXT, updated TEXT, data TEXT, PRIMARY KEY(user,version)
  );
  CREATE INDEX IF NOT EXISTS progress_recent ON progress(user,updated DESC)`)
  const lookup = db.prepare('SELECT data FROM progress WHERE user=? AND version=?')
  const put = db.prepare('INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?)')
  const remove = db.prepare('DELETE FROM progress WHERE user=? AND version=?')
  function read(user, file) {
    const row = lookup.get(user, file.version)
    return row ? JSON.parse(row.data) : { fileId: file.id, percentage: 0, text: {}, narration: {} }
  }
  function persist(user, book, file, progress) {
    progress.percentage = progress.text.percentage ?? progress.narration.percentage
    progress.updatedAt = [progress.text.updatedAt, progress.narration.updatedAt].filter(Boolean).sort().at(-1)
    put.run(user, book.id, file.version, progress.updatedAt, JSON.stringify(progress))
  }

  function importPositions(user, book, file, writes) {
    const progress = read(user, file)
    const imported = {}
    if (progress.resetAt) return imported
    for (const write of writes) {
      if (progress[write.kind].updatedAt) continue
      try {
        const edit = change(write, file)
        progress[write.kind] = imported[write.kind] = edit
      } catch (error) {
        if (error.status !== 400) throw error
      }
    }
    if (Object.keys(imported).length) persist(user, book, file, progress)
    return imported
  }

  function undoPositions(user, book, { fileId, version, saved }) {
    const file = book.files.find(candidate => candidate.id === fileId && candidate.version === version)
    if (!file) return 0
    const current = read(user, file)
    let count = 0
    for (const [kind, position] of Object.entries(saved)) {
      if (JSON.stringify(current[kind]) !== JSON.stringify(position)) continue
      current[kind] = {}
      count++
    }
    if (count) {
      if (current.text.updatedAt || current.narration.updatedAt) persist(user, book, file, current)
      else remove.run(user, file.version)
    }
    return count
  }

  async function list(client, query) {
    const id = query.get('fileId')
    check(!!id !== query.has('bookId'))
    const files = id
      ? [(await catalog.byFiles(client, [+id]))[0].file]
      : (await catalog.detail(client, +query.get('bookId'))).files
    return {
      items: files
        .filter((f) => f.kind !== 'AUDIOBOOK')
        .map((f) => {
          const progress = read(client.user, f)
          if (progress.updatedAt) delete progress.resetAt
          return progress
        }),
    }
  }
  async function save(client, writes, { source, allow, onSaved } = {}) {
    check(Array.isArray(writes) && writes.length && writes.length <= 50)
    const ids = writes.map((w) => integer(w?.fileId))
    check(new Set(ids).size === ids.length)
    const editions = await catalog.byFiles(client, ids)
    const results = transaction(db, () =>
      writes.map((write, index) => {
        const { book, file } = editions[index]
        const { fileId, kind } = write
        const edit = change(write, file)
        const progress = read(client.user, file)
        if ((allow && !allow(file)) || [progress[kind].updatedAt, progress.resetAt].some((t) => t && t >= edit.updatedAt))
          return { fileId, status: 'superseded', progress }
        if ((source === 'kobo' || source === 'koreader' || (source === 'silo' && !edit.locator)) && kind === 'text') {
          if (source === 'kobo' || edit.locator) edit.source = source
          const previous = progress.text
          if (previous.locator && !previous.source) {
            edit.lastLocator = {
              locator: previous.locator, percentage: previous.percentage, updatedAt: previous.updatedAt,
            }
          } else if (previous.lastLocator) edit.lastLocator = previous.lastLocator
        }
        progress[kind] = edit
        if (kind === 'narration' && write.text?.locator) {
          const synced = locator(write.text.locator, file)
          if (!progress.text.updatedAt || progress.text.updatedAt < edit.updatedAt)
            progress.text = { locator: synced, percentage: edit.percentage, updatedAt: edit.updatedAt }
        }
        persist(client.user, book, file, progress)
        onSaved?.()
        return { fileId, status: 'saved', progress: { ...progress, resetAt: undefined } }
      }),
    )
    return { results }
  }
  async function reset(client, id) {
    const [{ book, file }] = await catalog.byFiles(client, [id])
    check(file.kind !== 'AUDIOBOOK')
    const resetAt = new Date().toISOString()
    put.run(
      client.user,
      book.id,
      file.version,
      resetAt,
      JSON.stringify({ fileId: id, resetAt, percentage: 0, text: {}, narration: {} }),
    )
  }

  function snapshot(user, book) {
    const positions = [],
      resets = []
    for (const file of book.files) {
      const { fileId, percentage, text, narration, updatedAt, resetAt } = read(user, file)
      if (resetAt && !updatedAt) resets.push({ bookId: book.id, fileIds: [fileId], kind: 'text', resetAt })
      if (updatedAt)
        positions.push({
          fileId,
          percentage,
          updatedAt,
          textUpdatedAt: text.updatedAt,
          pageNumber: text.page,
          locator: text.locator,
          narrationUpdatedAt: narration.updatedAt,
          positionSeconds: narration.seconds,
          mediaOverlayFragment: narration.fragment,
          mediaOverlaySectionIndex: narration.sectionIndex,
          narrationPercentage: narration.percentage,
        })
    }
    positions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const audioFile = book.files.find((f) => f.kind === 'AUDIOBOOK') ?? null
    const saved = audio.read(user, book)
    if (saved?.resetAt)
      resets.push({ bookId: book.id, fileIds: [saved.currentFileId], kind: 'audio', resetAt: saved.resetAt })
    const audioPosition = saved?.resetAt ? null : (saved ?? null)
    const reader =
      book.files.find((f) => f.id === positions[0]?.fileId) ?? book.files.find((f) => f.kind !== 'AUDIOBOOK')
    const selected = positions.length ? reader : (audioFile ?? reader)
    return {
      bookId: book.id,
      canonicalBookId: book.id,
      status: 'available',
      title: book.title,
      authors: book.authors,
      fileId: selected?.id,
      fileFormat: selected?.format,
      readFileId: reader?.id,
      readFileFormat: reader?.format,
      progress: positions[0]?.percentage ?? 0,
      positions,
      audioFile,
      audioPosition,
      resets,
    }
  }
  async function positions(client, ids) {
    check(Array.isArray(ids) && ids.length && ids.length <= 50 && ids.length === new Set(ids).size)
    const rows = await catalog.batch(client, ids)
    return {
      books: ids.map((bookId) =>
        rows.has(bookId) ? snapshot(client.user, rows.get(bookId)) : { bookId, status: 'unavailable' },
      ),
    }
  }
  async function recent(client) {
    const ids = db
      .prepare(
        `SELECT book,max(updated) FROM (
      SELECT * FROM (SELECT book,updated FROM progress WHERE user=? ORDER BY updated DESC LIMIT 50)
      UNION ALL SELECT * FROM (SELECT book,updated FROM playback WHERE user=? ORDER BY updated DESC LIMIT 50)
    ) GROUP BY book ORDER BY max(updated) DESC LIMIT 50`,
      )
      .all(client.user, client.user)
      .map((row) => row.book)
    if (!ids.length) return { books: [], resets: [] }
    const { books } = await positions(client, ids)
    return {
      books: books
        .filter(
          (b) =>
            b.positions?.some((p) => p.percentage < 100) || (b.audioPosition && !b.audioPosition.completed),
        )
        .slice(0, 10),
      resets: books.flatMap((b) => b.resets ?? []),
    }
  }
  function textChangedAt(user, file) {
    const { text, resetAt } = read(user, file)
    return text.updatedAt ?? resetAt
  }
  return { list, save, reset, positions, recent, snapshot, importPositions, undoPositions, textChangedAt, textPosition: (user, file) => read(user, file).text }
}
