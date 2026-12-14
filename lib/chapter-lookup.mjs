import { sourceChapters } from './audio.mjs'
import { check } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const regions = new Set(['us', 'uk', 'de', 'fr', 'it', 'es', 'ca', 'au', 'jp', 'in'])
const duration = value => Number.isSafeInteger(value) && value >= 0
const badResponse = 'Invalid chapter data from Audnexus'

function parse(data, asin, region) {
  check(data?.asin === asin && data.region === region, 502, badResponse)
  const { runtimeLengthMs: runtimeMs, brandIntroDurationMs: intro = 0, brandOutroDurationMs: outro = 0 } = data
  check(duration(runtimeMs) && duration(intro) && duration(outro) && intro + outro < runtimeMs, 502, badResponse)
  if (Array.isArray(data.chapters) && !data.chapters.length) throw new HTTPError(422, 'No chapters found')
  const chapters = sourceChapters(data.chapters, row => row.startOffsetMs)
  check(chapters && chapters.at(-1).startMs < runtimeMs, 502, badResponse)
  const variants = [{ trimmed: false, runtimeMs, chapters }]
  if (intro || outro) {
    const end = runtimeMs - outro
    const trimmed = chapters.filter((row, i) => row.startMs < end && (chapters[i + 1]?.startMs ?? runtimeMs) > intro)
      .map(({ title, startMs }) => ({ title, startMs: Math.max(0, startMs - intro) }))
    variants.push({ trimmed: true, runtimeMs: end - intro, chapters: trimmed })
  }
  return { asin, region, accurate: data.isAccurate === true, variants }
}

export function chapterLookup(read, editableBook, policies) {
  const busy = new Set()
  return async (user, id, body, signal, verify, manifest) => {
    const { asin: input, region, chapterRevision } = body
    check(Object.keys(body).every(key => ['asin', 'region', 'chapterRevision'].includes(key)) &&
      typeof input === 'string' && /^[a-z0-9]{10}$/i.test(input) && regions.has(region) && typeof chapterRevision === 'string')
    const asin = input.toUpperCase()
    const book = editableBook(user, id)
    check(book.type === 'AUDIOBOOK', 404)
    const validate = () => {
      signal.throwIfAborted()
      verify()
      const current = editableBook(user, id)
      check(current.library === book.library && current.info === book.info && current.metadata === book.metadata, 409)
      check(policies.chapterRegion(book.library), 403, 'Chapter lookup is disabled in this library')
    }
    const recording = async () => {
      const media = await manifest()
      validate()
      check(media.chapterRevision === chapterRevision, 409, 'Reload the chapter list')
      return media.totalDurationMs
    }
    check(!busy.has(user) && busy.size < 4, 429, 'A chapter lookup is in progress')
    busy.add(user)
    try {
      await recording()
      const url = new URL('https://api.audnex.us/books/' + asin + '/chapters')
      url.searchParams.set('region', region)
      let result
      try {
        result = await read('Audnexus', url, signal, validate, data => parse(data, asin, region))
      } catch (error) {
        if (error instanceof HTTPError) throw error
        throw new HTTPError(502, 'Audnexus is unavailable')
      }
      const total = await recording()
      return { ...result, variants: result.variants.map(variant => ({
        ...variant,
        canUseTimings: result.accurate && Math.abs(variant.runtimeMs - total) <= 2000 && variant.chapters.at(-1).startMs < total,
      })) }
    } finally {
      busy.delete(user)
    }
  }
}
