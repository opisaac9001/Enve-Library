export const durations = () => ({ readingSeconds: 0, listeningSeconds: 0 })

function row(label, kind) {
  return { label, kind, current: durations(), previous: durations() }
}

export function genreComparison(totals, visible) {
  const named = new Map()
  const missing = row('Unclassified', 'unclassified')
  const periods = ['current', 'previous']
  const fields = ['readingSeconds', 'listeningSeconds']
  function add(result, source, share = 1) {
    for (const period of periods)
      for (const field of fields) result[period][field] += source[period][field] / share
  }
  for (const [id, times] of totals) {
    const labels = new Map()
    for (const value of visible.get(id).genres ?? []) {
      if (typeof value !== 'string') continue
      const label = value.trim().normalize('NFC')
      if (label) labels.set(label.toLowerCase(), label)
    }
    if (!labels.size) add(missing, times)
    for (const [key, label] of labels) {
      if (!named.has(key)) named.set(key, row(label, 'genre'))
      add(named.get(key), times, labels.size)
    }
  }

  function seconds({ current, previous }) {
    return current.readingSeconds + current.listeningSeconds + previous.readingSeconds + previous.listeningSeconds
  }
  const ranked = [...named.values()].sort((a, b) => seconds(b) - seconds(a) || a.label.localeCompare(b.label, 'en'))
  const result = ranked.slice(0, 12)
  if (ranked.length > result.length) {
    const other = row('Other genres', 'other')
    for (const item of ranked.slice(result.length)) add(other, item)
    result.push(other)
  }
  if (seconds(missing)) result.push(missing)

  // Allocate leftover seconds to the largest fractions so every column matches the calendar.
  for (const period of periods) {
    for (const field of fields) {
      let remainder = 0
      const fractions = result.map(item => {
        const value = item[period][field]
        const whole = Math.floor(value)
        item[period][field] = whole
        remainder += value - whole
        return { item, fraction: value - whole }
      })
      fractions.sort((a, b) => b.fraction - a.fraction)
      for (const { item } of fractions.slice(0, Math.round(remainder))) item[period][field]++
    }
  }
  return result
}
