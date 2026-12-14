import { check, digest, integer, transaction } from './common.mjs'
import { epub } from './epub.mjs'
import { chapterBytes } from './kepub.mjs'
import { passagePage, speechIndex } from './speech-passages.mjs'
import { renderSpeech, serverVoices } from './speech-audio.mjs'

export function epubSpeech(db, books) {
  db.exec('CREATE TABLE IF NOT EXISTS speech(user INTEGER, file INTEGER, version TEXT, data TEXT, PRIMARY KEY(user,file))')
  const find = db.prepare('SELECT data FROM speech WHERE user=? AND file=? AND version=?')
  const save = db.prepare('INSERT OR REPLACE INTO speech(user,file,version,data) VALUES (?,?,?,?)')
  const cache = new Map()

  return async function handle(req, res, client, method, bookId, fileId, action, body) {
    check(action ? method === 'POST' : ['GET', 'PUT'].includes(method), 405)
    const { version, readingOrder, layout, language } = await epub(req, res, client, books, bookId, fileId)
    check(layout === 'reflowable', 422, 'Speech needs a reflowable EPUB')
    function current() {
      const row = find.get(client.user, fileId, version)
      return row ? JSON.parse(row.data) : { version, revision: 0, voice: '', speed: 1, position: null }
    }
    if (method === 'GET') return { ...current(), voices: serverVoices }
    check(body?.version === version, 412, 'Reopen this edition')
    async function read(section) {
      const chapter = readingOrder[integer(section, 0, readingOrder.length - 1)]
      const bytes = await chapterBytes(client, { id: bookId }, chapter.href)
      check(bytes, 422, 'Chapter unavailable or too large')
      const stamp = digest(bytes)
      const key = stamp + ':' + language
      const index = cache.get(key) ?? speechIndex(bytes, language)
      cache.delete(key)
      cache.set(key, index)
      if (cache.size > 4) cache.delete(cache.keys().next().value)
      return { stamp, index }
    }
    if (action === 'passages') {
      const { stamp, index } = await read(body.section)
      if (body.stamp != null) check(stamp === body.stamp, 412)
      return { stamp, ...passagePage(index, readingOrder, body.section, body) }
    }

    let position = body.position
    if (position != null) {
      const { section, sentence, stamp } = position
      const { stamp: actual, index } = await read(section)
      check(stamp === actual, 412, 'This chapter has changed')
      const [start, end] = index.spans[integer(sentence, 0, index.spans.length - 1)]
      if (action === 'audio') return renderSpeech(res, body.voice, index.text.slice(start, end))
      position = { section, sentence, stamp }
    }
    check(!action)
    const { voice, speed, revision } = body
    check(typeof voice === 'string' && (voice === '' || /^device:[^\p{C}]{1,512}$/u.test(voice) ||
      serverVoices.some(item => item.id === voice)))
    check(Number.isFinite(speed) && speed >= 0.5 && speed <= 2 && Number.isInteger(speed * 4))
    integer(revision, 0)
    return transaction(db, () => {
      const saved = current()
      check(revision === saved.revision, 409, 'Speech was updated elsewhere')
      const next = { version, revision: revision + 1, voice, speed,
        position: position === undefined ? saved.position : position }
      save.run(client.user, fileId, version, JSON.stringify(next))
      return next
    })
  }
}
