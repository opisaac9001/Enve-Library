const MAX_BACKUP_BYTES = 512 * 1024 * 1024
const BACKUP_ACCEPT = '.audiobookshelf,.zip,application/zip'
const BACKUP_ERRORS = {
  400: 'This file is not a valid Audiobookshelf backup. Choose a .audiobookshelf file made from a SQLite-based Audiobookshelf server.',
  404: 'No matching data was found in this backup. Check the Audiobookshelf username and library name.',
  413: 'This backup has too much to convert at once. Choose a backup of 512 MiB or less, or enter a single library name.',
}
const LIVE_ERRORS = {
  400: 'Audiobookshelf could not use this request. Check the API key and library, then try again.',
  403: 'Audiobookshelf refused this API key, or live import is not allowed for your account. Check that the key is current.',
  404: 'No book library or data was found for this API key. Load libraries again.',
  409: 'Audiobookshelf changed during the import. Load libraries and preview again.',
  413: 'This Audiobookshelf source is too large to convert. Choose a single library.',
  429: 'Another Audiobookshelf import is running. Wait a moment, then try again.',
  502: 'The Audiobookshelf server returned an unexpected response. Try again later.',
  504: 'The Audiobookshelf server did not respond in time. Try again or choose a single library.',
}
const LIVE_FAILED = 'The Audiobookshelf import failed. Try again.'
const COVER_LIMIT = 50
const COVER_TOO_MANY = `Cover art is limited to ${COVER_LIMIT} Audiobookshelf books. Enter a cover title filter, choose a batch of ${COVER_LIMIT} or fewer, choose a smaller library, or turn off cover art.`
const ACTIVITY_LABEL = 'Only books with activity'
const ACTIVITY_HINT = 'Includes only titles with progress, bookmarks or listening sessions. Collections and playlists keep only those books.'
const ACTIVITY_TOO_MANY = ` You can also turn on ${ACTIVITY_LABEL}.`
const BATCH_SIZES = [25, 50, 100, 250, 500, 1000, 2500]
const BATCH_MAX_NUMBER = 50000
const BATCH_HINT = 'Keep the same source, filters and batch size until you finish. Collections and playlists include only books in each batch.'
const BATCH_UNSUPPORTED = 'This server did not convert the requested batch. Update Enve Library and try again.'
const PLAYLIST_MAX = 100
const PLAYLIST_HINT = 'Enter an exact name for playlist order and repeats only. Leave blank to import reading history or use batches.'
const PLAYLIST_EXCLUSIVE = 'A playlist import cannot be combined with batches, activity or cover art. Clear the playlist name or turn those off.'
const PLAYLIST_UNSUPPORTED = 'This server did not import the requested playlist. Update Enve Library and try again.'
const PLAYLIST_ERRORS = {
  413: 'Choose one library and a playlist with up to 5,000 entries.',
  404: 'No playlist with books has this exact name. Check the spelling, capitalization and account, then try again.',
  409: 'Check for duplicate playlist names or changes in Audiobookshelf. Choose one library and try again.',
}
const SESSION_CHOICES = [['', 'All sessions'], ['range', 'Date range'], ['none', 'Skip sessions']]
const SESSION_DAY = /^\d{4}-\d{2}-\d{2}$/
const SESSION_HINT = 'Choose a date range for large histories. Both dates count, based on the day each session started in UTC. Progress, bookmarks and finish dates stay in the preview.'
const SESSION_INVALID = 'Enter a valid start and end date for listening sessions, with the start on or before the end.'
const SESSION_UNSUPPORTED = 'This server did not filter listening sessions. Update Enve Library and try again.'

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((child) => child != null))
  return node
}

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`

function validDay(day) {
  const time = Date.parse(`${day}T00:00:00Z`)
  return SESSION_DAY.test(day) && Number.isFinite(time) && new Date(time).toISOString().startsWith(day)
}

const EDITION_KINDS = {
  audio: { label: 'Audiobook', note: 'Audiobook edition · ebook listed separately' },
  ebook: { label: 'Ebook', note: 'Ebook edition · audiobook listed separately' },
}

export function pairedEdition(item, title) {
  const kind = EDITION_KINDS[item.editionKind]
  return kind ? { name: `${title} (${kind.label})`, label: kind.label, note: kind.note } : { name: title, label: '', note: '' }
}

function liveError(error, covers) {
  if (!error.status) return error
  if (covers && error.status === 413) return new Error(COVER_TOO_MANY)
  return new Error(LIVE_ERRORS[error.status] ?? LIVE_FAILED)
}

function batchSummary(batch) {
  const { size, number, total, pages } = batch
  const start = (number - 1) * size + 1
  const end = Math.min(number * size, total)
  return `Batch ${number} of ${pages} · books ${start}–${end} of ${total}.`
}

function verifyPlaylist(result, name) {
  if (!name) return
  const source = result.source
  if (source?.playlistName !== name || !Number.isSafeInteger(source.playlistEntries) || source.playlistEntries < 1
    || !Array.isArray(result.document?.books) || result.document.books.length !== source.books
    || result.document.books.some(book => book.collections?.length !== 1 || book.collections[0].name !== name
      || !Array.isArray(book.collections[0].positions))
    || source.playlistEntries < source.books || source.batch || source.activityOnly || source.sessions || source.bookmarks) {
    throw new Error(PLAYLIST_UNSUPPORTED)
  }
}

export function audiobookshelfSource({ prefix, file, fileField, fileLabel, allowed, canTransferCovers, perform, includeReading, requireUsername, note, classes, extras = [] }) {
  const jsonLabel = fileLabel.textContent
  const jsonAccept = file.accept
  const picker = el('select', { id: `${prefix}-abs-source` })
  function field(control, text) {
    const id = control.id + '-label'
    control.setAttribute('aria-labelledby', id)
    return el('label', { className: classes.field, htmlFor: control.id }, el('span', { id, textContent: text }), control)
  }
  const option = field(picker, 'Import from')

  function textField(name, label, optional) {
    const input = el('input', {
      id: `${prefix}-abs-${name}`, type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxLength: 150,
      placeholder: optional ? 'Optional' : '',
    })
    return [input, field(input, label)]
  }

  const [username, usernameField] = textField('user', 'Audiobookshelf username', !requireUsername)
  const [libraryName, libraryField] = textField('library', 'Audiobookshelf library name', true)
  const backupFields = requireUsername ? [usernameField, libraryField] : [libraryField]

  const apiKey = el('input', {
    id: `${prefix}-abs-key`, type: 'password', autocomplete: 'new-password', autocapitalize: 'none', spellcheck: false, maxLength: 4096,
  })
  const keyField = field(apiKey, 'Audiobookshelf API key')
  const keyHint = el('p', { className: classes.hint,
    textContent: 'Enve uses this key for the import and discards it. The key selects the Audiobookshelf account.' })
  const loadButton = el('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: 'Load libraries' })
  const sourceLibrary = el('select', { id: `${prefix}-abs-source-library` })
  const sourceLibraryField = field(sourceLibrary, 'Audiobookshelf library')
  const liveFields = [keyField, keyHint, el('div', {}, loadButton), sourceLibraryField]

  const coverBox = el('input', { id: `${prefix}-abs-covers`, type: 'checkbox' })
  const coverToggle = el('label', { className: classes.toggle ?? '', htmlFor: coverBox.id }, coverBox, el('span', { textContent: 'Include cover art' }))
  const coverHint = el('p', { className: classes.hint })
  const coverHints = {
    live: `Adds book and audiobook covers for up to ${COVER_LIMIT} Audiobookshelf books. Use the title filter or a batch of ${COVER_LIMIT} or fewer for larger libraries.`,
    backup: `Adds metadata-folder covers for up to ${COVER_LIMIT} books. Use the title filter or a batch of ${COVER_LIMIT} or fewer for larger backups.`,
  }
  const [coverQuery, coverQueryField] = textField('cover-query', 'Cover title filter', true)
  const coverFields = [coverToggle, coverHint, coverQueryField]
  let coversAllowed = false

  const activityAllowed = includeReading && requireUsername
  const playlistHintId = `${prefix}-abs-playlist-hint`
  const [playlistName, playlistNameField] = textField('playlist', 'Audiobookshelf playlist name', true)
  playlistName.setAttribute('aria-describedby', playlistHintId)
  const playlistFields = activityAllowed ? [playlistNameField, el('p', { id: playlistHintId, className: classes.hint, textContent: PLAYLIST_HINT })] : []
  const activityMode = () => activityAllowed && (mode() === 'backup' || mode() === 'live')
  const requestedPlaylist = () => activityMode() ? playlistName.value.trim() : ''

  const activityBox = el('input', { id: `${prefix}-abs-activity`, type: 'checkbox' })
  const activityFields = activityAllowed ? [
    el('label', { className: classes.toggle ?? 'catalog-import-option', htmlFor: activityBox.id }, activityBox, el('span', { textContent: ACTIVITY_LABEL })),
    el('p', { className: classes.hint, textContent: ACTIVITY_HINT }),
  ] : []
  const activityOnly = () => activityMode() && activityBox.checked

  const sessionHintId = `${prefix}-abs-session-hint`
  const sessionChoice = el('select', { id: `${prefix}-abs-sessions`, 'aria-describedby': sessionHintId },
    ...SESSION_CHOICES.map(([value, label]) => new Option(label, value)))
  const sessionChoiceField = field(sessionChoice, 'Listening sessions')
  function dayField(name, label) {
    const input = el('input', { id: `${prefix}-abs-session-${name}`, type: 'date', autocomplete: 'off', 'aria-describedby': sessionHintId })
    return [input, field(input, label)]
  }
  const [sessionFrom, sessionFromField] = dayField('from', 'Sessions from')
  const [sessionTo, sessionToField] = dayField('to', 'Sessions through')
  const sessionHint = el('p', { id: sessionHintId, className: classes.hint, textContent: SESSION_HINT })
  const sessionFields = includeReading ? [sessionChoiceField, sessionFromField, sessionToField, sessionHint] : []
  const sessionMode = () => includeReading && batchMode() && !requestedPlaylist()
  const sessionRange = () => sessionMode() && sessionChoice.value === 'range'
  const requestedSessionWindow = () => {
    if (!sessionMode() || !sessionChoice.value) return ''
    return sessionRange() ? `${sessionFrom.value}/${sessionTo.value}` : 'none'
  }

  const batchHintId = `${prefix}-abs-batch-hint`
  const batchSize = el('select', { id: `${prefix}-abs-batch-size`, 'aria-describedby': batchHintId },
    new Option('All', ''), ...BATCH_SIZES.map((size) => new Option(`${size} books`, String(size))))
  const batchSizeField = field(batchSize, 'Batch size')
  const batchNumber = el('input', {
    id: `${prefix}-abs-batch-number`, type: 'number', min: '1', max: String(BATCH_MAX_NUMBER), step: '1', value: '1',
    inputMode: 'numeric', autocomplete: 'off', 'aria-describedby': batchHintId,
  })
  const batchNumberField = field(batchNumber, 'Batch number')
  const batchHint = el('p', { id: batchHintId, className: classes.hint, textContent: BATCH_HINT })
  const batchFields = [batchSizeField, batchNumberField, batchHint]
  const batchMode = () => mode() === 'backup' || mode() === 'live'
  const batchActive = () => batchMode() && Boolean(batchSize.value)
  const requestedBatch = () => batchActive() ? { size: Number(batchSize.value), number: Number(batchNumber.value) } : null
  let revision

  const tooLarge = (message) => {
    let text = activityMode() && !activityBox.checked ? message + ACTIVITY_TOO_MANY : message
    text += batchActive() ? ' You can also choose a smaller batch size.' : ' You can also convert in numbered batches.'
    if (activityMode() && sessionChoice.value !== 'none') text += ' For large histories, choose a shorter date range or skip sessions.'
    return new Error(text)
  }

  const noteNode = note && el('p', { className: classes.hint, textContent: note })
  const fields = [...backupFields, ...liveFields, ...playlistFields, ...activityFields, ...sessionFields, ...batchFields, ...coverFields, noteNode, ...extras.flatMap((extra) => extra.fields)].filter(Boolean)

  function clearKey() {
    apiKey.value = ''
    sourceLibrary.replaceChildren()
    sourceLibraryField.hidden = true
  }

  const mode = () => picker.value || 'document'
  const coverMode = () => coversAllowed && (mode() === 'backup' || mode() === 'live')
  const includeCovers = () => coverMode() && coverBox.checked

  function syncCovers() {
    coverToggle.hidden = coverHint.hidden = !coverMode()
    coverHint.textContent = coverHints[mode()] ?? ''
    coverQueryField.hidden = !includeCovers()
    for (const option of batchSize.options) option.disabled = includeCovers() && Number(option.value) > COVER_LIMIT
  }

  function syncBatch() {
    batchSizeField.hidden = !batchMode()
    batchHint.hidden = batchNumber.disabled = !batchActive()
    batchNumberField.hidden = !batchActive()
    batchNumber.required = batchActive()
  }

  function syncPlaylist() {
    const shown = activityMode()
    for (const node of playlistFields) node.hidden = !shown
    const filled = Boolean(requestedPlaylist())
    activityBox.disabled = filled
    batchSize.disabled = filled
    playlistName.disabled = shown && !filled && (activityBox.checked || batchActive() || Boolean(sessionChoice.value))
    syncSessions()
  }

  function syncSessions() {
    const shown = sessionMode()
    sessionChoiceField.hidden = !shown
    sessionHint.hidden = !shown || sessionChoice.value === 'none'
    const range = sessionRange()
    sessionFromField.hidden = sessionToField.hidden = !range
    sessionFrom.required = sessionTo.required = range
  }

  function sync() {
    const current = mode()
    for (const node of backupFields) node.hidden = current !== 'backup'
    for (const node of liveFields) node.hidden = current !== 'live'
    activityBox.checked = false
    for (const node of activityFields) node.hidden = !activityMode()
    batchSize.value = ''
    batchNumber.value = '1'
    revision = undefined
    syncBatch()
    sessionChoice.value = ''
    sessionFrom.value = sessionTo.value = ''
    playlistName.value = ''
    syncPlaylist()
    coverBox.checked = false
    coverQuery.value = ''
    syncCovers()
    const elsewhere = extras.some((extra) => extra.value === current)
    for (const extra of extras) {
      extra.reset()
      for (const node of extra.fields) node.hidden = current !== extra.value
    }
    if (noteNode) noteNode.hidden = current === 'document' || elsewhere
    username.required = current === 'backup' && requireUsername
    fileField.hidden = current === 'live' || elsewhere
    file.required = current !== 'live' && !elsewhere
    fileLabel.textContent = current === 'backup' ? 'Audiobookshelf backup' : jsonLabel
    file.accept = current === 'backup' ? BACKUP_ACCEPT : jsonAccept
    file.value = ''
    clearKey()
  }
  picker.onchange = sync
  coverBox.onchange = () => {
    syncCovers()
    if (includeCovers() && Number(batchSize.value) > COVER_LIMIT) {
      batchSize.value = String(COVER_LIMIT)
      batchSize.onchange()
    }
  }
  batchSize.onchange = () => {
    batchNumber.value = '1'
    revision = undefined
    syncBatch()
    syncPlaylist()
  }
  activityBox.onchange = () => {
    revision = undefined
    syncPlaylist()
  }
  playlistName.oninput = syncPlaylist
  sessionChoice.onchange = () => {
    revision = undefined
    syncPlaylist()
  }
  sessionFrom.onchange = sessionTo.onchange = () => {
    revision = undefined
  }
  apiKey.oninput = () => {
    sourceLibrary.replaceChildren()
    sourceLibraryField.hidden = true
  }

  function checkBatch() {
    if (!batchActive()) return ''
    if (includeCovers() && Number(batchSize.value) > COVER_LIMIT) return COVER_TOO_MANY
    const number = Number(batchNumber.value)
    if (!Number.isInteger(number) || number < 1 || number > BATCH_MAX_NUMBER) return 'Enter a whole batch number of 1 or more.'
    return ''
  }

  function checkPlaylist() {
    const name = requestedPlaylist()
    if (!name) return ''
    if (name.length > PLAYLIST_MAX) return `Enter a playlist name of ${PLAYLIST_MAX} characters or fewer.`
    if (activityBox.checked || batchActive() || includeCovers()) return PLAYLIST_EXCLUSIVE
    return ''
  }

  function checkSessions() {
    if (!sessionRange()) return ''
    const from = sessionFrom.value
    const to = sessionTo.value
    return validDay(from) && validDay(to) && from <= to ? '' : SESSION_INVALID
  }

  function verifyBatch(result, batch) {
    if (!batch) return
    const got = result.source?.batch
    if (!got || got.size !== batch.size || got.number !== batch.number
      || !Number.isSafeInteger(got.total) || got.pages !== Math.ceil(got.total / got.size) || got.pages < got.number
      || !/^[a-f0-9]{64}$/.test(got.revision) || (batch.revision && batch.revision !== got.revision)) {
      throw new Error(BATCH_UNSUPPORTED)
    }
    revision = got.revision
  }

  loadButton.onclick = () => perform(async (request) => {
    const key = apiKey.value.trim()
    if (!key) throw new Error('Enter the Audiobookshelf API key.')
    let result
    try {
      result = await request('/enve/sources/audiobookshelf/live/libraries', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: key }),
      })
    } catch (error) {
      throw liveError(error)
    }
    const { libraries } = result
    sourceLibrary.replaceChildren(new Option('All accessible book libraries', ''),
      ...libraries.map(({ id, name }) => new Option(name, id)))
    sourceLibraryField.hidden = false
    return libraries.length
      ? `${plural(libraries.length, 'book library', 'book libraries')} available to this API key.`
      : 'This API key has no accessible book libraries.'
  })

  return {
    option,
    fields,
    reset() {
      const { backup, live } = allowed()
      const others = extras.filter((extra) => extra.allowed())
      picker.replaceChildren(...[new Option(jsonLabel, 'document'),
        backup && new Option('Audiobookshelf backup file', 'backup'),
        live && new Option('Audiobookshelf server', 'live'),
        ...others.map((extra) => new Option(extra.label, extra.value))].filter(Boolean))
      option.hidden = !backup && !live && !others.length
      coversAllowed = (backup || live) && !includeReading && Boolean(canTransferCovers?.())
      picker.value = 'document'
      username.value = libraryName.value = ''
      sync()
    },
    mode,
    active: () => mode() !== 'document' && Boolean(allowed()[mode()]),
    progress() {
      const batch = requestedBatch()
      const part = batch ? ` batch ${batch.number}` : ''
      return mode() === 'live' ? `Reading${part} from Audiobookshelf…` : `Converting${part} of the Audiobookshelf backup…`
    },
    check() {
      if (mode() === 'live') return apiKey.value.trim() ? checkPlaylist() || checkSessions() || checkBatch() : 'Enter the Audiobookshelf API key.'
      const picked = file.files[0]
      if (!picked) return 'Choose an Audiobookshelf backup.'
      if (picked.size > MAX_BACKUP_BYTES) return 'Choose a backup of 512 MiB or less.'
      if (requireUsername && !username.value.trim()) return 'Enter the Audiobookshelf username.'
      return checkPlaylist() || checkSessions() || checkBatch()
    },
    async convert(request) {
      const playlist = requestedPlaylist()
      const filtered = activityOnly()
      const batch = requestedBatch()
      const sessionWindow = requestedSessionWindow()
      if (playlist && (filtered || batch || includeCovers())) throw new Error(PLAYLIST_EXCLUSIVE)
      if (batch?.number > 1 && revision) batch.revision = revision
      async function requestConversion(path, options) {
        let result
        try {
          result = await request(path, options)
        } catch (error) {
          if (playlist && PLAYLIST_ERRORS[error.status]) throw new Error(PLAYLIST_ERRORS[error.status])
          if (batch && error.status === 409) throw new Error('The selection changed. Check the source and filters, then restart at batch 1.')
          if (batch && error.status === 404) throw new Error('No books found for this batch. Check the source, filters and batch number.')
          throw error
        }
        if (filtered && !result.source?.activityOnly) throw new Error('This server did not filter books by activity. Update Enve Library and try again.')
        if (sessionWindow && (result.source?.sessionWindow !== sessionWindow || (sessionWindow === 'none' && result.source.sessions))) throw new Error(SESSION_UNSUPPORTED)
        verifyPlaylist(result, playlist)
        verifyBatch(result, batch)
        return result
      }
      if (mode() === 'live') {
        const payload = { apiKey: apiKey.value.trim(), includeReading }
        if (sourceLibrary.value) payload.libraryId = sourceLibrary.value
        if (playlist) payload.playlistName = playlist
        if (filtered) payload.activityOnly = true
        if (sessionWindow) payload.sessionWindow = sessionWindow
        if (batch) payload.batch = batch
        const covers = includeCovers()
        if (covers) {
          payload.includeCovers = true
          const query = coverQuery.value.trim()
          if (query) payload.coverQuery = query
        }
        let result
        try {
          result = await requestConversion('/enve/sources/audiobookshelf/live', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
          })
        } catch (error) {
          if (filtered && error.status === 404) throw new Error('No books with activity found. Check your library selection and the account for this key.')
          if (!covers && error.status === 413) throw tooLarge(LIVE_ERRORS[413])
          throw liveError(error, covers)
        }
        clearKey()
        return result
      }
      const headers = { 'Content-Type': 'application/octet-stream' }
      const user = username.value.trim()
      if (requireUsername && user) headers['X-Enve-Source-User'] = encodeURIComponent(user)
      if (libraryName.value.trim()) headers['X-Enve-Source-Library'] = encodeURIComponent(libraryName.value)
      if (playlist) headers['X-Enve-Playlist-Name'] = encodeURIComponent(playlist)
      if (filtered) headers['X-Enve-Activity-Only'] = '1'
      if (sessionWindow) headers['X-Enve-Session-Window'] = sessionWindow
      if (batch) {
        if (batch.revision) headers['X-Enve-Batch-Revision'] = batch.revision
        headers['X-Enve-Batch-Size'] = String(batch.size)
        headers['X-Enve-Batch-Number'] = String(batch.number)
      }
      const covers = includeCovers()
      if (covers) {
        headers['X-Enve-Include-Covers'] = '1'
        const query = coverQuery.value.trim()
        if (query) headers['X-Enve-Cover-Query'] = encodeURIComponent(query)
      }
      try {
        return await requestConversion('/enve/sources/audiobookshelf/backup', { method: 'POST', headers, body: file.files[0] })
      } catch (error) {
        if (filtered && error.status === 404) throw new Error('No books with activity found. Check the username and library name in this backup.')
        if (covers && error.status === 413) throw new Error(COVER_TOO_MANY)
        if (error.status === 413) throw tooLarge(BACKUP_ERRORS[413])
        if (!BACKUP_ERRORS[error.status]) throw error
        throw new Error(BACKUP_ERRORS[error.status])
      }
    },
    summary(source) {
      const from = [source.libraryName, source.username].filter(Boolean).join(' · ')
      const playlist = source.playlistName
      const split = source.editions > source.books
      const books = split ? `${plural(source.books, 'book')} as ${plural(source.editions, 'edition')}` : plural(source.books, 'book')
      const counts = playlist ? [books] : [books, plural(source.sessions, 'listening session'), plural(source.bookmarks, 'bookmark')]
      if (typeof source.coverCount === 'number') counts.push(plural(source.coverCount, 'cover'))
      const origin = playlist ? ` from playlist “${playlist}” (${plural(source.playlistEntries, 'entry', 'entries')})` : ''
      const text = `Converted ${counts.join(', ')}${origin}${from ? ` from ${from}` : ''}.`
      const batch = source.batch
      const batchNotes = batch ? [
        batchSummary(batch),
        batch.number < batch.pages && `Next, import batch ${batch.number + 1} with the same settings.`,
      ] : []
      return [text, ...batchNotes,
        source.skippedPlaylistEntries && `Skipped ${plural(source.skippedPlaylistEntries, 'unavailable or non-book entry', 'unavailable or non-book entries')} from the source playlist.`,
        playlist && 'Reading history stays unchanged. Mixed titles use the audiobook.',
        split && 'Review the ebook and audiobook separately. Listening activity and playlist order stay with the audiobook.',
        source.activityOnly && 'Only books with progress, bookmarks or listening sessions were included.', source.missingCovers && `${plural(source.missingCovers, 'edition')} had no usable cover in this backup.`,
        source.sessionWindow === 'none' && 'Listening sessions were skipped. Progress, bookmarks and finished books are unaffected.',
        source.sessionWindow?.includes('/') && `Included listening sessions that started ${source.sessionWindow.replace('/', ' through ')} (UTC).`,
        !playlist && source.missingSessions && 'This backup has no listening session table.',
        source.skippedSessions && `${plural(source.skippedSessions, 'session')} could not be carried.`].filter(Boolean).join(' ')
    },
  }
}
