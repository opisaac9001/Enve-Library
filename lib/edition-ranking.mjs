import { isbn } from './duplicate-matches.mjs'

const normalize = value => (value ?? '').normalize('NFKD').toLowerCase()
  .replace(/\p{M}/gu, '').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const names = values => [values].flat().filter(Boolean).map(name => normalize(name).split(' ').sort().join(' '))
const code = value => isbn(value.isbn13) || isbn(value.isbn10)

export function shortTitle(title) {
  return title.replace(/\s*\([^()]*\)/g, '').split(/:\s+|\s+[-–—]\s+/, 1)[0].trim() || title
}

function similarity(left, right) {
  if (!left || !right) return 0
  if (left === right) return 1
  const a = Array.from(left.slice(0, 200))
  const b = Array.from(right.slice(0, 200))
  const costs = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 0; i < a.length; i++) {
    let diagonal = costs[0]
    costs[0] = i + 1
    for (let j = 0; j < b.length; j++) {
      const above = costs[j + 1]
      costs[j + 1] = a[i] === b[j] ? diagonal : 1 + Math.min(diagonal, above, costs[j])
      diagonal = above
    }
  }
  return 1 - costs[b.length] / Math.max(a.length, b.length)
}

function recordingScore(minutes) {
  if (minutes <= 1) return 1
  if (minutes <= 5) return 1 - (minutes - 1) / 10
  return Math.max(0, (10 - minutes) * 0.12)
}

export function rankEditions(metadata, durationMs, matches) {
  const authors = names(metadata.authors)
  const voices = names(metadata.narrator).sort()
  const title = normalize(metadata.title)
  const main = normalize(shortTitle(metadata.title))
  return matches.map(match => {
    const evidence = []
    const warnings = []
    const full = [match.title, match.subtitle].filter(Boolean).join(' ')
    const titleFit = Math.max(similarity(title, normalize(match.title)), similarity(title, normalize(full)),
      similarity(main, normalize(shortTitle(match.title))) * 0.94)
    if (titleFit === 1) evidence.push('Same title')
    else if (titleFit >= 0.7) evidence.push('Similar title')
    else warnings.push('Different title')
    let identified = false
    let conflict = false
    for (const [label, local, remote] of [
      ['ISBN', code(metadata), code(match)],
      ['ASIN', metadata.audibleId ?? metadata.asin, match.audibleId],
      ['Google Books ID', metadata.googleId, match.googleId],
      ['Apple Books ID', metadata.applebooksId, match.applebooksId],
    ]) {
      if (!local || !remote) continue
      if (local === remote) {
        identified = true
        evidence.push('Same ' + label)
      } else {
        conflict = true
        warnings.push('Different ' + label)
      }
    }
    const credits = names(match.authors)
    const sameAuthor = credits.some(author => authors.includes(author))
    const authorFit = sameAuthor || !authors.length ? 1 :
      Math.max(0, ...credits.slice(0, 8).map(name => similarity(authors[0], name)))
    if (authors.length && credits.length) {
      if (sameAuthor) evidence.push('Same author')
      else warnings.push('Different author')
    }
    if (metadata.language && match.language && normalize(metadata.language).split(' ')[0] !== normalize(match.language).split(' ')[0])
      warnings.push('Different language')
    if (voices.length && match.narrator?.length) {
      if (JSON.stringify(voices) === JSON.stringify(names(match.narrator).sort())) evidence.push('Same narrator')
      else warnings.push('Different narrator')
    }
    const text = (2 * titleFit + authorFit) / 3
    let confidence = text
    if (durationMs && match.minutes) {
      const delta = match.minutes - durationMs / 60000
      confidence = 0.7 * recordingScore(Math.abs(delta)) + 0.3 * text
      if (Math.abs(delta) <= Math.max(2, durationMs / 60000 * 0.02)) evidence.push('Similar length')
      else warnings.push(Math.round(Math.abs(delta)) + ' min ' + (delta > 0 ? 'longer' : 'shorter'))
    }
    if (identified && !warnings.length) confidence = 1
    if (conflict) confidence = Math.min(confidence, 0.49)
    const score = Number(identified && !conflict) * 2 + confidence
    return { match, score, confidence, evidence, warnings, conflict, identified, titleFit, authorFit }
  }).sort((a, b) => b.score - a.score || a.warnings.length - b.warnings.length || b.evidence.length - a.evidence.length)
}
