export function chapterList(rows, duration, start = row => row.startMs) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) return null
  const chapters = []
  for (const row of rows) {
    const title = typeof row?.title === 'string' && row.title.trim()
    if (!title || title.length > 300 || /[\x00-\x1f\x7f]/.test(title)) return null
    const startMs = start(row)
    if (!Number.isSafeInteger(startMs) || startMs >= duration ||
      (chapters.length ? startMs <= chapters.at(-1).startMs : startMs !== 0)) return null
    chapters.push({ title, startMs })
  }
  return chapters
}

function checked(rows, totalMs) {
  const outside = rows.findIndex(row => row?.startMs >= totalMs)
  if (outside !== -1) throw new Error('Chapter ' + (outside + 1) + ' starts at or beyond the end of this recording.')
  const chapters = chapterList(rows, totalMs)
  if (!Number.isSafeInteger(totalMs) || !chapters) {
    throw new Error('Use 1–2,000 named chapters of up to 300 characters each. Start at zero and increase times within the recording.')
  }
  return chapters
}

function milliseconds(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(Math.round(seconds * 1000))) {
    throw new Error('Chapter times must be nonnegative numbers in seconds.')
  }
  return Math.round(seconds * 1000)
}

function fromJson(text, totalMs) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('Invalid JSON. Choose a chapter list or Audiobookshelf metadata.json.')
  }
  const rows = Array.isArray(value) ? value : value?.chapters
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) throw new Error('Choose a JSON file with 1–2,000 chapters.')
  const chapters = checked(rows.map(row => ({ title: row?.title, startMs: milliseconds(row?.start) })), totalMs)
  let runtimeMs = null
  for (const [i, row] of rows.entries()) {
    if (row.end == null) continue
    const end = milliseconds(row.end)
    if (end <= chapters[i].startMs || end > (chapters[i + 1]?.startMs ?? Infinity)) {
      throw new Error('Check the end time for chapter ' + (i + 1) + '.')
    }
    if (i === rows.length - 1) runtimeMs = end
  }
  return { chapters, runtimeMs, format: Array.isArray(value) ? 'json' : 'abs' }
}

function fromCue(text, totalMs) {
  const rows = []
  let file = false
  let track
  for (const line of text.split(/\r\n?|\n/)) {
    const command = line.trim()
    if (!command || /^(?:REM|PERFORMER|SONGWRITER|CATALOG|ISRC|FLAGS|CDTEXTFILE)\s/i.test(command)) continue
    if (/^FILE\s+(?:"[^"]+"|\S+)\s+\w+$/i.test(command)) {
      if (file || track) throw new Error('Choose a CUE sheet for a single audio file.')
      file = true
      continue
    }
    const header = /^TRACK\s+(\d+)\s+AUDIO$/i.exec(command)
    if (header) {
      if (!file || +header[1] !== rows.length + 1 || rows.length === 2000) throw new Error('Use one FILE and consecutive AUDIO tracks starting at 01.')
      track = { title: 'Track ' + (rows.length + 1) }
      rows.push(track)
      continue
    }
    const title = /^TITLE\s+(.+)$/i.exec(command)
    if (title) {
      if (track) track.title = title[1].replace(/^"(.*)"$/, '$1')
      continue
    }
    const index = /^INDEX\s+(\d{2})\s+(\d+):([0-5]\d):([0-7]\d)$/i.exec(command)
    if (!track || !index || +index[4] >= 75) throw new Error('Choose a single-file CUE sheet with valid INDEX 01 times.')
    if (index[1] !== '01') continue
    if (track.startMs != null) throw new Error('Each CUE track needs exactly one INDEX 01.')
    track.startMs = (+index[2] * 60 + +index[3]) * 1000 + Math.round(+index[4] * 1000 / 75)
  }
  return { chapters: checked(rows, totalMs), runtimeMs: null, format: 'cue' }
}

export function parseChapterFile(text, totalMs) {
  const source = text.trim()
  return /^[\[{]/.test(source) ? fromJson(source, totalMs) : fromCue(source, totalMs)
}

export function chapterFileJson(rows, totalMs) {
  const chapters = checked(rows, totalMs)
  return JSON.stringify({ chapters: chapters.map(({ title, startMs }, id) => ({
    id, title, start: startMs / 1000, end: (chapters[id + 1]?.startMs ?? totalMs) / 1000,
  })) }, null, 2) + '\n'
}
