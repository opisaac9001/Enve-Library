import { playlistLimit, playlistOrder } from './audio-playlist.js'

const SELECTION_LIMIT = 1000
const PLAYLIST_FORMATS = ['m3u', 'm3u8']
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const encoder = new TextEncoder()

class UploadError extends Error {}

function extension(name) {
  return name.includes('.') ? name.split('.').at(-1).toLowerCase() : ''
}

function comparePaths(a, b) {
  const left = a.split('/')
  const right = b.split('/')
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = collator.compare(left[index], right[index])
    if (order) return order
  }
  return left.length - right.length || (a < b ? -1 : a > b ? 1 : 0)
}

function relativePath(file) {
  return file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name
}

function isPlaylist(file) {
  return PLAYLIST_FORMATS.includes(extension(file.name))
}

function atRoot(file) {
  return !file.webkitRelativePath || file.webkitRelativePath.split('/').length === 2
}

function formatSize(bytes) {
  return bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GiB` : `${Math.max(1, Math.ceil(bytes / 1048576))} MiB`
}

function titleProblem(title) {
  if (!title) return 'Enter a book title.'
  if (/[/\\"]/.test(title) || title.startsWith('.')) return 'Avoid slashes, double quotes and leading dots in the title.'
  if (/[\u0000-\u001f\u007f]/.test(title) || title === '.' || title === '..') return 'Enter a plain book title.'
  if (encoder.encode(title).length > 200) return 'The book title is too long.'
  return ''
}

async function readJson(response) {
  try { return await response.json() } catch { return {} }
}

function uploadProblem(row, status) {
  if (status === 413) return `Too large. Limit ${Math.floor(row.limit / 1048576)} MiB`
  if (row.converts && (status === 415 || status === 422)) return 'Couldn’t convert to EPUB. The file may have DRM or be damaged.'
  return 'Upload failed'
}

export function uploadDialog({ $, api }) {
  const open = $('#upload-open')
  const dialog = $('#upload-books')
  const form = $('#upload-form')
  const destination = $('#upload-destination')
  const files = $('#upload-files')
  const filesLabel = $('#upload-files-label')
  const conversionNote = $('#upload-conversion')
  const queue = $('#upload-queue')
  const status = $('#upload-status')
  const send = $('#upload-start')
  const done = $('#upload-done')
  const combineOption = $('#upload-combine-option')
  const combine = $('#upload-combine')
  const audiobook = $('#upload-audiobook')
  const folderPick = $('#upload-folder-pick')
  const folderInput = $('#upload-folder')
  const title = $('#upload-book-title')
  const summary = $('#upload-track-summary')
  const removeInvalid = $('#upload-remove-invalid')
  const trackList = $('#upload-tracks')
  const progress = $('#upload-progress')
  const discard = $('#upload-discard')
  const pendingLabel = $('#upload-pending')
  const resume = $('#upload-resume')
  const libraryFolders = new Map()
  const targets = new Map()
  let controller
  let attempt
  let rows = []
  let tracks = []
  let selection = []
  let playlist = null
  let selectionRun = 0
  let oversized = 0
  let session = null
  let restoring = null
  let titleAuto = true
  let uploading = false
  let busy = false

  const audiobookLimits = () => libraryFolders.get(destination.value)?.audiobookUpload
  const totalBytes = () => tracks.reduce((sum, track) => sum + track.file.size, 0)

  function trackInfo({ file }) {
    return { name: file.name.normalize('NFC'), bytes: file.size, lastModified: file.lastModified }
  }

  function manifest() {
    const { libraryId, pathId } = targets.get(destination.value) ?? {}
    return {
      libraryId,
      pathId,
      title: title.value.trim().normalize('NFC'),
      tracks: tracks.map(track => ({ ...trackInfo(track), expectedDurationMs: track.expectedDurationMs })),
    }
  }

  function audiobookProblem() {
    const library = libraryFolders.get(destination.value)
    const limits = library?.audiobookUpload
    if (!limits) return 'This library folder doesn’t accept combined audiobooks.'
    if (oversized) return `This selection has ${oversized} files. Choose at most ${limits.maxTracks} audio tracks.`
    if (playlist?.problem) return playlist.problem
    if (!tracks.length) return 'Choose audio files or a folder.'
    const invalid = tracks.filter((track) => track.invalid).length
    if (invalid && playlist) return 'A playlist track is empty or unsupported. Replace it and choose the files again.'
    if (invalid) return `${invalid} ${invalid === 1 ? 'file isn’t a' : 'files aren’t'} supported audio. Remove ${invalid === 1 ? 'it' : 'them'} to continue.`
    if (tracks.length < 2) return 'Choose at least 2 audio tracks, or turn off combining to upload a single file.'
    if (tracks.length > limits.maxTracks) return `Choose at most ${limits.maxTracks} tracks. This selection has ${tracks.length}.`
    const total = totalBytes()
    if (total > library.maxBytes) return `These tracks total ${formatSize(total)}. This library accepts up to ${formatSize(library.maxBytes)} per book.`
    if (session?.incomplete && session.key === JSON.stringify(manifest())) return 'Discard this upload before retrying these tracks.'
    if (restoring && JSON.stringify(manifest()) !== session.key)
      return 'Choose the original tracks in their saved order. To start a different upload, select New upload.'
    return titleProblem(title.value.trim())
  }

  function updateAction() {
    if (!combine.checked) {
      send.textContent = 'Upload files'
      send.disabled = uploading || !destination.value || !rows.some((row) => !row.uploaded && !row.invalid)
      return
    }
    const problem = audiobookProblem()
    const order = playlist && !playlist.adjusted ? `ordered by ${playlist.name}` : 'uploaded in the order below'
    summary.textContent = problem || `${tracks.length} tracks · ${formatSize(totalBytes())} · ${order}`
    summary.classList.toggle('upload-problem', Boolean(problem))
    send.textContent = session && session.key === JSON.stringify(manifest()) ? 'Retry upload' : 'Upload audiobook'
    send.disabled = uploading || busy || Boolean(problem)
  }

  function syncControls() {
    const locked = uploading || busy
    files.disabled = resume.disabled = locked
    title.readOnly = Boolean(restoring)
    destination.disabled = combine.disabled = locked || Boolean(restoring)
    audiobook.disabled = locked || !combine.checked
    discard.hidden = !combine.checked || !session || uploading
    discard.disabled = busy
    updateAction()
  }

  function showConversion({ conversion }, converting) {
    conversionNote.hidden = !conversion || (rows.length > 0 && !converting)
    if (conversionNote.hidden) return
    const formats = new Intl.ListFormat(undefined, { type: 'conjunction' })
      .format(conversion.formats.map((format) => format.toUpperCase()))
    conversionNote.textContent = (converting
      ? `${converting} ${converting === 1 ? 'file' : 'files'} will be converted to EPUB. `
      : `${formats} files are converted to EPUB. `)
      + `Up to ${formatSize(conversion.maxBytes)} each. Files with DRM can’t be converted. `
      + 'The original is kept and can be downloaded from the book’s details.'
  }

  function checkFiles() {
    const folder = libraryFolders.get(destination.value)
    if (!folder) {
      conversionNote.hidden = true
      return updateAction()
    }
    const convertible = folder.conversion?.formats ?? []
    files.accept = [...new Set([...folder.formats, ...convertible])].map((format) => '.' + format).join(',')
    let converting = 0
    for (const row of rows) {
      if (row.uploaded) continue
      const format = extension(row.file.name)
      row.converts = convertible.includes(format)
      row.limit = row.converts ? Math.min(folder.maxBytes, folder.conversion.maxBytes) : folder.maxBytes
      row.invalid = !row.file.size || row.file.size > row.limit || !(row.converts || folder.formats.includes(format))
      if (row.converts && !row.invalid) converting++
      row.item.classList.toggle('upload-failed', row.invalid)
      row.result.textContent = row.file.size > row.limit
        ? `Limit ${Math.floor(row.limit / 1048576)} MiB ${row.converts ? 'for conversion' : 'per file'}`
        : !row.file.size ? 'Empty file'
          : row.invalid ? 'Unsupported format for this library'
            : row.converts ? 'Will convert to EPUB' : 'Pending'
    }
    showConversion(folder, converting)
    updateAction()
  }

  function showFiles() {
    queue.replaceChildren()
    rows = Array.from(files.files, (file) => {
      const item = document.createElement('li')
      item.className = 'upload-file'
      const name = document.createElement('span')
      name.textContent = file.name
      const result = document.createElement('small')
      result.textContent = 'Pending'
      item.append(name, result)
      queue.append(item)
      return { file, item, result, uploaded: false }
    })
    if (destination.value) status.textContent = ''
    checkFiles()
  }

  function renumber() {
    tracks.forEach((track, index) => {
      track.position.value = String(index + 1)
      track.position.max = String(tracks.length)
      track.up.disabled = index === 0
      track.down.disabled = index === tracks.length - 1
    })
  }

  function resetTrackResults() {
    for (const track of tracks) {
      track.uploaded = false
      track.result.textContent = track.invalid || 'Pending'
    }
    progress.hidden = true
  }

  function refreshTracks() {
    const formats = audiobookLimits()?.formats ?? []
    files.accept = [...formats, ...PLAYLIST_FORMATS].map((format) => '.' + format).join(',')
    for (const track of tracks) {
      track.invalid = !track.file.size ? 'Empty file' : formats.includes(extension(track.file.name)) ? '' : 'Not a supported audio format'
      track.item.classList.toggle('upload-invalid', Boolean(track.invalid))
    }
    const invalid = tracks.filter((track) => track.invalid).length
    removeInvalid.hidden = !invalid || Boolean(playlist)
    removeInvalid.textContent = `Remove ${invalid} unsupported ${invalid === 1 ? 'file' : 'files'}`
    resetTrackResults()
    renumber()
    updateAction()
  }

  function moveTrack(track, target, control) {
    const from = tracks.indexOf(track)
    if (Number.isNaN(target)) return renumber()
    const to = Math.min(Math.max(Math.trunc(target), 0), tracks.length - 1)
    if (to === from) return renumber()
    const focused = control === document.activeElement
    tracks.splice(from, 1)
    tracks.splice(to, 0, track)
    trackList.insertBefore(track.item, tracks[to + 1]?.item ?? null)
    if (playlist) playlist.adjusted = true
    resetTrackResults()
    renumber()
    updateAction()
    if (focused) (control.disabled ? track.position : control).focus()
    track.item.scrollIntoView({ block: 'nearest' })
    status.textContent = `Moved ${track.label} to position ${to + 1} of ${tracks.length}.`
  }

  function iconButton(text, label) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = text
    button.setAttribute('aria-label', label)
    return button
  }

  function createTrack(file) {
    const path = file.webkitRelativePath || file.name
    const label = relativePath(file)
    const item = document.createElement('li')
    item.className = 'upload-track'
    const position = document.createElement('input')
    position.type = 'number'
    position.min = '1'
    position.inputMode = 'numeric'
    position.setAttribute('aria-label', `Position of ${label}`)
    const name = document.createElement('span')
    name.className = 'upload-track-name'
    name.textContent = label
    const up = iconButton('↑', `Move ${label} earlier`)
    const down = iconButton('↓', `Move ${label} later`)
    const result = document.createElement('small')
    item.append(position, name, up, down, result)
    const track = { file, path, label, item, position, up, down, result, invalid: '', uploaded: false }
    position.onchange = () => moveTrack(track, Number(position.value) - 1, position)
    position.onkeydown = (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      moveTrack(track, Number(position.value) - 1, position)
    }
    up.onclick = () => moveTrack(track, tracks.indexOf(track) - 1, up)
    down.onclick = () => moveTrack(track, tracks.indexOf(track) + 1, down)
    return track
  }

  function audioFiles() {
    const formats = audiobookLimits()?.formats ?? []
    return selection.filter((file) => formats.includes(extension(file.name)))
  }

  function setTracks(selected) {
    const run = ++selectionRun
    selection = selected
    playlist = null
    oversized = selected.length > SELECTION_LIMIT ? selected.length : 0
    const playlists = oversized ? [] : selected.filter(isPlaylist)
    const listed = playlists.some(atRoot)
    if (listed && !restoring) return loadPlaylist(playlists, run)
    const chosen = oversized ? [] : listed ? audioFiles() : selected
    showTracks(chosen.map(createTrack).sort((a, b) => comparePaths(a.path, b.path)))
  }

  async function loadPlaylist(playlists, run) {
    const file = playlists.find(atRoot)
    const readable = playlists.length === 1 && file.size <= playlistLimit
    playlist = {
      name: file.name,
      bytes: null,
      adjusted: false,
      problem: playlists.length > 1 ? `This selection has ${playlists.length} playlists. Choose files or a folder with only one playlist.`
        : !readable ? `${file.name} is larger than 256 KiB. Choose files or a folder with a smaller playlist.`
          : `Reading ${file.name}…`,
    }
    showTracks([])
    if (!readable) return
    let bytes
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch {
      if (run !== selectionRun) return
      playlist.problem = `Couldn’t read ${file.name}. Choose the files or folder again.`
      return updateAction()
    }
    if (run !== selectionRun) return
    playlist.bytes = bytes
    applyPlaylist()
  }

  function applyPlaylist() {
    const audio = audioFiles()
    let order = []
    playlist.adjusted = false
    try {
      order = playlistOrder(playlist.bytes, audio.map(relativePath))
      playlist.problem = ''
    } catch (error) {
      playlist.problem = `${playlist.name}: ${error.message} Choose the files or folder again.`
    }
    showTracks(order.map(({ index, expectedDurationMs }) => {
      const track = createTrack(audio[index])
      track.expectedDurationMs = expectedDurationMs
      return track
    }))
    if (playlist.problem) return
    const ignored = selection.length - audio.length - 1
    status.textContent = ignored ? `Skipped ${ignored} other ${ignored === 1 ? 'file' : 'files'}.` : ''
  }

  function showTracks(list) {
    trackList.replaceChildren()
    tracks = list
    if (restoring) {
      const order = new Map()
      for (const [index, track] of restoring.tracks.entries()) {
        const { name, bytes, lastModified } = track
        const key = JSON.stringify({ name, bytes, lastModified })
        if (!order.has(key)) order.set(key, [])
        order.get(key).push(index)
      }
      for (const track of tracks) {
        track.savedIndex = order.get(JSON.stringify(trackInfo(track)))?.shift() ?? Infinity
        track.expectedDurationMs = restoring.tracks[track.savedIndex]?.expectedDurationMs
      }
      tracks.sort((a, b) => a.savedIndex - b.savedIndex)
    }
    trackList.append(...tracks.map((track) => track.item))
    status.textContent = ''
    refreshTracks()
  }

  function applyMode() {
    const combined = combine.checked
    dialog.classList.toggle('upload-combined', combined)
    audiobook.hidden = !combined
    queue.hidden = combined
    files.required = !combined
    filesLabel.textContent = combined ? 'Audio tracks' : 'Book or audiobook files'
    folderInput.value = ''
    progress.hidden = true
    status.textContent = ''
    if (combined) {
      conversionNote.hidden = true
      if (rows.some((row) => row.uploaded)) files.value = ''
      rows = []
      queue.replaceChildren()
      setTracks(Array.from(files.files))
    } else {
      selectionRun++
      tracks = []
      selection = []
      playlist = null
      oversized = 0
      trackList.replaceChildren()
      showFiles()
    }
    syncControls()
  }

  function clearPrivate() {
    attempt?.abort()
    form.reset()
    restoring = null
    pendingLabel.hidden = true
    resume.replaceChildren()
    rows = []
    session = null
    titleAuto = true
    uploading = busy = false
    removeInvalid.hidden = true
    summary.textContent = ''
    done.textContent = 'Close'
    applyMode()
  }

  function onDestination() {
    const supported = Boolean(audiobookLimits())
    combineOption.hidden = !supported
    if (combine.checked && !supported) {
      combine.checked = false
      applyMode()
      status.textContent = 'This library folder takes separate files only.'
    } else if (playlist?.bytes && !playlist.adjusted) applyPlaylist()
    else if (combine.checked) refreshTracks()
    else checkFiles()
  }

  function attemptFailed(message, active, activeText = 'Failed') {
    if (active) active.result.textContent = activeText
    uploading = false
    done.textContent = 'Close'
    const resumable = session && session.key === JSON.stringify(manifest())
    const saved = tracks.filter((track) => track.uploaded).length
    status.textContent = resumable
      ? `${message} ${saved} of ${tracks.length} tracks are saved until ${new Date(session.expiresAt).toLocaleString()}. `
        + 'Retry with the same files, order and title to continue where it stopped, or discard the partial upload.'
      : message
    syncControls()
  }

  async function uploadAudiobook() {
    const current = controller
    const run = new AbortController()
    attempt = run
    const { signal } = run
    const key = JSON.stringify(manifest())
    const total = totalBytes()
    let active = null
    const halted = () => {
      if (!current.signal.aborted) attemptFailed('Upload stopped.', active, 'Not uploaded')
    }
    uploading = true
    done.textContent = 'Stop upload'
    status.textContent = 'Starting the audiobook upload…'
    progress.value = 0
    progress.hidden = false
    syncControls()
    try {
      const created = await api('/enve/uploads/audiobooks', { method: 'POST', headers: JSON_HEADERS, body: key, signal })
      const result = await readJson(created)
      if (signal.aborted) return halted()
      if (!created.ok) throw new UploadError(result.message || 'Could not start the audiobook upload.')
      const freshSelection = session?.id !== result.id || !session.confirmed
      session = { id: result.id, key, expiresAt: result.expiresAt }
      if (result.uploaded.length && freshSelection &&
          !confirm('Reuse ' + result.uploaded.length + ' saved tracks? Only continue if the files and their order are unchanged.')) {
        attemptFailed('Review the files before retrying.')
        return
      }
      session.confirmed = true
      const kept = new Set(result.uploaded)
      let sent = 0
      tracks.forEach((track, index) => {
        track.uploaded = kept.has(index)
        if (!track.uploaded) return
        sent += track.file.size
        track.result.textContent = 'Uploaded'
      })
      progress.value = sent / total
      const base = `/enve/uploads/audiobooks/${encodeURIComponent(result.id)}`
      for (const [index, track] of tracks.entries()) {
        if (track.uploaded) continue
        active = track
        status.textContent = `Uploading track ${index + 1} of ${tracks.length}…`
        track.result.textContent = 'Uploading'
        const response = await api(`${base}/tracks/${index}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: track.file, signal,
        })
        const reply = await readJson(response)
        if (signal.aborted) return halted()
        if (!response.ok) throw new UploadError(reply.message || `Track ${index + 1} didn’t upload.`)
        track.uploaded = true
        track.result.textContent = 'Uploaded'
        sent += track.file.size
        progress.value = sent / total
      }
      active = null
      status.textContent = 'Creating the audiobook…'
      const finished = await api(`${base}/finish`, { method: 'POST', headers: JSON_HEADERS, body: '{}', signal })
      const book = await readJson(finished)
      if (signal.aborted) return halted()
      if (!finished.ok && book.code === 'incomplete_audio') {
        session.incomplete = true
        progress.hidden = true
        uploading = false
        done.textContent = 'Close'
        status.textContent = book.message + ' Select the complete files again after discarding.'
        syncControls()
        return
      }
      if (!finished.ok) throw new UploadError(book.message || 'Could not create the audiobook.')
      session = null
      dialog.close()
      location.hash = '#/book/' + encodeURIComponent(book.bookId)
    } catch (error) {
      if (signal.aborted) return halted()
      attemptFailed(error instanceof UploadError ? error.message : 'The connection was interrupted.', active)
    }
  }

  async function loadPending(signal) {
    try {
      const response = await api('/enve/uploads/audiobooks', { signal })
      if (!response.ok) return
      const list = await response.json()
      if (signal.aborted) return
      resume.replaceChildren(new Option('New upload', ''))
      for (const item of list) {
        const library = libraryFolders.get(item.libraryId + '/' + item.pathId)
        if (!library) continue
        const option = new Option(item.title + ' · ' + library.name + ' · ' + item.completed + '/' + item.trackCount, item.id)
        option.dataset.expires = item.expiresAt
        resume.add(option)
      }
      pendingLabel.hidden = resume.options.length < 2
    } catch {
      if (!signal.aborted && !uploading) status.textContent = 'Could not load unfinished audiobooks. You can still upload files.'
    }
  }

  resume.onchange = async () => {
    const { signal } = controller
    const id = resume.value
    const expiresAt = resume.selectedOptions[0].dataset.expires
    restoring = session = null
    files.value = title.value = ''
    titleAuto = !id
    combine.checked = false
    busy = Boolean(id)
    applyMode()
    if (!id) return
    status.textContent = 'Loading saved order…'
    try {
      const response = await api('/enve/uploads/audiobooks/' + encodeURIComponent(id), { signal })
      if (!response.ok) throw new UploadError()
      const saved = await response.json()
      if (signal.aborted) return
      session = { id, key: JSON.stringify(saved), expiresAt }
      restoring = saved
      destination.value = saved.libraryId + '/' + saved.pathId
      title.value = saved.title
      combineOption.hidden = false
      combine.checked = true
      applyMode()
      status.textContent = 'Select the same files or folder to restore the track order. Saved until ' +
        new Date(expiresAt).toLocaleString() + '.'
    } catch {
      if (signal.aborted) return
      resume.value = ''
      status.textContent = 'Could not reopen this upload. It may have expired.'
    }
    busy = false
    syncControls()
  }

  open.onclick = async () => {
    controller?.abort()
    const current = new AbortController()
    controller = current
    destination.replaceChildren()
    libraryFolders.clear()
    targets.clear()
    combineOption.hidden = true
    clearPrivate()
    status.textContent = 'Loading library folders…'
    $('#drawer').close()
    dialog.showModal()
    try {
      const response = await api('/enve/uploads/destinations', { signal: current.signal })
      if (!response.ok) throw new Error('Could not load library folders.')
      const libraries = await response.json()
      if (current.signal.aborted) return
      for (const library of libraries) {
        for (const path of library.paths) {
          const key = library.id + '/' + path.id
          libraryFolders.set(key, library)
          targets.set(key, { libraryId: library.id, pathId: path.id })
          destination.add(new Option(library.name + ' · ' + path.label, key))
        }
      }
      status.textContent = destination.options.length ? '' : 'There are no writable library destinations for this account.'
    } catch {
      if (current.signal.aborted) return
      status.textContent = 'Could not load library folders.'
    }
    onDestination()
    if (Array.from(libraryFolders.values()).some(library => library.audiobookUpload))
      await loadPending(current.signal)
  }

  files.onchange = () => {
    if (!combine.checked) return showFiles()
    folderInput.value = ''
    setTracks(Array.from(files.files))
  }
  folderPick.onclick = () => folderInput.click()
  folderInput.onchange = () => {
    if (!folderInput.files.length) return
    files.value = ''
    const root = folderInput.files[0].webkitRelativePath.split('/')[0]
    if (titleAuto && root) title.value = root
    setTracks(Array.from(folderInput.files))
  }
  title.oninput = () => {
    titleAuto = !title.value.trim()
    resetTrackResults()
    updateAction()
  }
  combine.onchange = applyMode
  removeInvalid.onclick = () => {
    const removed = tracks.filter((track) => track.invalid)
    tracks = tracks.filter((track) => !track.invalid)
    for (const track of removed) track.item.remove()
    refreshTracks()
    status.textContent = `Removed ${removed.length} unsupported ${removed.length === 1 ? 'file' : 'files'}.`
    title.focus()
  }
  discard.onclick = async () => {
    const current = controller
    if (!confirm('Discard the saved tracks for “' + JSON.parse(session.key).title + '”?')) return
    const { id } = session
    busy = true
    status.textContent = 'Discarding the partial upload…'
    syncControls()
    try {
      const response = await api(`/enve/uploads/audiobooks/${encodeURIComponent(id)}`, { method: 'DELETE', signal: current.signal })
      const result = response.ok ? {} : await readJson(response)
      if (current.signal.aborted) return
      if (!response.ok && response.status !== 404) throw new UploadError(result.message || 'Could not discard the partial upload.')
      restoring = session = null
      resume.value = ''
      for (const option of Array.from(resume.options)) if (option.value === id) option.remove()
      pendingLabel.hidden = resume.options.length < 2
      resetTrackResults()
      status.textContent = 'Partial upload discarded.'
    } catch (error) {
      if (current.signal.aborted) return
      status.textContent = error instanceof UploadError ? error.message : 'Could not discard the partial upload.'
    }
    busy = false
    syncControls()
    ;(discard.hidden ? (send.disabled ? done : send) : discard).focus()
  }
  destination.onchange = onDestination
  done.onclick = () => {
    if (combine.checked && uploading) attempt.abort()
    else dialog.close()
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    controller?.abort()
    clearPrivate()
  })

  form.onsubmit = async (event) => {
    event.preventDefault()
    if (send.disabled) return
    if (combine.checked) return uploadAudiobook()
    const current = controller
    const { libraryId, pathId } = targets.get(destination.value)
    const pending = rows.filter((row) => !row.uploaded && !row.invalid)
    uploading = true
    syncControls()
    done.textContent = 'Stop uploads'
    for (const [index, row] of pending.entries()) {
      if (current.signal.aborted) return
      status.textContent = `Uploading ${index + 1} of ${pending.length}…`
      row.result.textContent = row.converts ? 'Uploading and converting' : 'Uploading'
      const query = new URLSearchParams({ libraryId, pathId, filename: row.file.name })
      try {
        const response = await api('/enve/uploads?' + query, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: row.file, signal: current.signal,
        })
        if (current.signal.aborted) return
        const result = await readJson(response)
        if (current.signal.aborted) return
        row.uploaded = response.ok
        row.scanRequired = response.ok && result.scanRequired
        row.result.textContent = !response.ok ? result.message || uploadProblem(row, response.status)
          : result.filename && result.filename !== row.file.name ? `Uploaded as ${result.filename}` : 'Uploaded'
      } catch {
        if (current.signal.aborted) return
        row.result.textContent = 'Upload failed. Check your connection and try again.'
      }
      row.item.classList.toggle('upload-failed', !row.uploaded)
    }
    if (current.signal.aborted) return
    conversionNote.hidden = true
    const remaining = rows.filter((row) => !row.uploaded).length
    const completion = remaining ? `${remaining} ${remaining === 1 ? 'file needs' : 'files need'} attention.` : 'Upload complete.'
    status.textContent = rows.some((row) => row.scanRequired)
      ? completion + ' Run a library scan to add the uploaded files to the catalog.' : completion
    uploading = false
    syncControls()
    done.textContent = 'Close'
  }

  return {
    setPermission(canUpload) { open.hidden = !canUpload },
    close() { dialog.close() },
  }
}
