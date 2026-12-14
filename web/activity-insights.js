const dayMs = 86400000
const parse = (date) => Date.parse(date + 'T00:00:00Z')
const iso = (time) => new Date(time).toISOString().slice(0, 10)
const shift = (date, days) => iso(parse(date) + days * dayMs)
const clamp = (date, from, to) => (date < from ? from : date > to ? to : date)
const monthStart = (date) => date.slice(0, 8) + '01'

function monthEnd(date) {
  const [year, month] = date.split('-').map(Number)
  return iso(Date.UTC(year, month, 0))
}

function addMonths(date, count) {
  const [year, month, day] = date.split('-').map(Number)
  const length = new Date(Date.UTC(year, month + count, 0)).getUTCDate()
  return iso(Date.UTC(year, month - 1 + count, Math.min(day, length)))
}

function seconds(entry, mode) {
  if (mode === 'reading') return entry.readingSeconds
  if (mode === 'listening') return entry.listeningSeconds
  return entry.readingSeconds + entry.listeningSeconds
}

const level = (value, max) => (value > 0 ? Math.min(4, Math.max(1, Math.ceil((value / max) * 4))) : 0)

function duration(value) {
  const minutes = Math.round(value / 60)
  if (value > 0 && minutes === 0) return 'under 1 min'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (!hours) return `${rest} min`
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`
}

function timeChange(now, before) {
  const diff = now - before
  if (diff === 0) return { text: 'Same as before', trend: 'flat' }
  return diff > 0
    ? { text: `${duration(diff)} more`, trend: 'up' }
    : { text: `${duration(-diff)} less`, trend: 'down' }
}

function dayChange(now, before) {
  const diff = now - before
  if (!diff) return { text: 'Same as before', trend: 'flat' }
  const days = Math.abs(diff) === 1 ? 'day' : 'days'
  return diff > 0
    ? { text: `${diff} more ${days}`, trend: 'up' }
    : { text: `${-diff} fewer ${days}`, trend: 'down' }
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

export function activityInsights({ $, apiJson, state, AuthError }) {
  const dialog = $('#activity-insights')
  const content = $('#activity-insights-content')
  const body = $('#activity-insights-body')
  const status = $('#activity-insights-status')
  const failure = $('#activity-insights-failure')
  const failureText = $('#activity-insights-failure-text')
  const retry = $('#retry-activity-insights')
  const empty = $('#activity-insights-empty')
  const summary = $('#activity-insights-summary')
  const monthTitle = $('#activity-insights-month')
  const previousMonth = $('#activity-insights-previous-month')
  const nextMonth = $('#activity-insights-next-month')
  const grid = $('#activity-insights-days')
  const legend = $('#activity-insights-legend')
  const detail = $('#activity-insights-day')
  const genres = $('#activity-insights-genres')
  const genreNote = $('#activity-insights-genre-note')
  const rhythm = $('#activity-insights-rhythm')
  const rhythmEmpty = $('#activity-insights-rhythm-empty')
  const rhythmCharts = $('#activity-insights-rhythm-charts')
  const hourFacts = $('#activity-insights-hour-facts')
  const hourList = $('#activity-insights-hours')
  const weekdayFacts = $('#activity-insights-weekday-facts')
  const weekdayList = $('#activity-insights-weekday-list')
  const finishes = $('#activity-insights-finishes')
  const finishNote = $('#activity-insights-finish-note')
  const finishFacts = $('#activity-insights-finish-facts')
  const monthList = $('#activity-insights-months')
  const ranges = [...dialog.querySelectorAll('input[name="activity-insights-range"]')]
  const modes = [...dialog.querySelectorAll('input[name="activity-insights-mode"]')]

  const longDate = new Intl.DateTimeFormat(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  })
  const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const locale = new Intl.Locale(navigator.language)
  const weekInfo = locale.getWeekInfo?.() ?? locale.weekInfo
  const firstWeekday = (weekInfo?.firstDay ?? 7) % 7
  const weekend = new Set((weekInfo?.weekend ?? [6, 7]).map((day) => day % 7))
  const hourName = new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' })
  const monthShort = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' })
  const monthNarrow = new Intl.DateTimeFormat(undefined, { month: 'narrow', timeZone: 'UTC' })
  const percent = new Intl.NumberFormat(undefined, { style: 'percent' })
  const hourAt = (hour) => hourName.format(new Date(Date.UTC(2023, 0, 1, hour % 24)))
  const hourSpan = (start, length) => `${hourAt(start)} – ${hourAt(start + length)}`
  const monthDate = (month) => new Date(parse(month + '-01'))
  const weekdayOf = (date) => new Date(parse(date)).getUTCDay()
  const finishCount = (count) => `${count} ${count === 1 ? 'finish' : 'finishes'}`

  let owner = null
  let request = null
  let data = null
  let byDate = new Map()
  let selected = null

  const range = () => ranges.find((input) => input.checked).value
  const mode = () => modes.find((input) => input.checked).value
  const span = (from, to) => shortDate.formatRange(new Date(parse(from)), new Date(parse(to)))

  const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'UTC' })
  const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'narrow', timeZone: 'UTC' })
  const shortName = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' })
  $('#activity-insights-weekdays').replaceChildren(
    ...Array.from({ length: 7 }, (_, index) => {
      const day = new Date(Date.UTC(2023, 0, 1 + ((firstWeekday + index) % 7)))
      const header = element('th', null, weekdayShort.format(day))
      header.scope = 'col'
      header.abbr = weekdayLong.format(day)
      header.setAttribute('aria-label', header.abbr)
      return header
    }),
  )
  $('#activity-insights-hour-ticks').replaceChildren(...[0, 6, 12, 18].map((hour) => element('span', null, hourAt(hour))))

  function clear() {
    data = null
    byDate = new Map()
    selected = null
    summary.replaceChildren()
    grid.replaceChildren()
    legend.replaceChildren()
    detail.replaceChildren()
    genres.replaceChildren()
    genreNote.textContent = ''
    hourFacts.replaceChildren()
    hourList.replaceChildren()
    weekdayFacts.replaceChildren()
    weekdayList.replaceChildren()
    rhythmEmpty.textContent = ''
    rhythmEmpty.hidden = true
    rhythmCharts.hidden = false
    delete rhythm.dataset.empty
    finishNote.textContent = ''
    finishFacts.replaceChildren()
    monthList.replaceChildren()
    finishes.hidden = true
    monthTitle.textContent = ''
    status.textContent = ''
    failureText.textContent = ''
    empty.textContent = ''
    body.hidden = true
    empty.hidden = true
    failure.hidden = true
    content.removeAttribute('aria-busy')
  }

  function reset() {
    request?.abort()
    request = null
    owner = null
    clear()
    ranges.forEach((input) => { input.checked = input.value === '30' })
    modes.forEach((input) => { input.checked = input.value === 'both' })
    dialog.dataset.mode = 'both'
    retry.hidden = false
  }

  const live = (user, controller) =>
    request === controller && !controller.signal.aborted && dialog.open && state.user === user && owner === user

  async function load() {
    const user = state.user
    if (!user) return close()
    request?.abort()
    const controller = new AbortController()
    request = controller
    const days = range()
    if (owner !== user || data?.days.length !== Number(days)) clear()
    owner = user
    failure.hidden = true
    content.setAttribute('aria-busy', 'true')
    status.textContent = `Loading the last ${days} days…`
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
      const result = await apiJson('/enve/activity-insights?' + new URLSearchParams({ days, timeZone }), {
        signal: controller.signal,
      })
      if (!live(user, controller)) return
      content.removeAttribute('aria-busy')
      data = result
      byDate = new Map(result.days.map((day) => [day.date, day]))
      selected = clamp(selected ?? result.current.to, result.current.from, result.current.to)
      const focused = grid.contains(document.activeElement)
      render()
      if (focused) grid.querySelector('button[tabindex="0"]')?.focus({ preventScroll: true })
      request = null
    } catch (error) {
      if (!live(user, controller) || error instanceof AuthError) return
      request = null
      clear()
      const tooMuch = error.status === 422
      failureText.textContent = tooMuch
        ? `There is too much activity to compare these periods. ${days === '7' ? 'The calendar can compare up to 500 books at a time.' : 'Choose a shorter period.'}`
        : 'Your activity could not be loaded.'
      retry.hidden = tooMuch
      failure.hidden = false
    }
  }

  function render() {
    const { current, previous } = data
    const days = range()
    status.textContent = `Last ${days} days, ${span(current.from, current.to)}. Compared with ${span(previous.from, previous.to)}.`
    const any = current.readingSeconds + current.listeningSeconds + previous.readingSeconds + previous.listeningSeconds
    if (!any) {
      const { months, totalFinishes } = data
      clear()
      status.textContent = `Last ${days} days`
      empty.textContent = 'No reading or listening time recorded in either period.'
      empty.hidden = false
      if (totalFinishes) renderFinishes(months, current, totalFinishes)
      return
    }
    empty.hidden = true
    body.hidden = false
    renderSummary()
    renderLegend()
    renderCalendar(false)
    renderGenres()
    renderRhythm()
    renderFinishes(data.months, current, data.totalFinishes)
  }

  function describe(entry, view) {
    const total = seconds(entry, view)
    if (!total) return 'none'
    if (view !== 'both') return duration(total)
    return `${duration(total)} · Reading ${duration(entry.readingSeconds)}, listening ${duration(entry.listeningSeconds)}`
  }

  function stack(entry, view, max, className) {
    const bar = element('span', className)
    bar.setAttribute('aria-hidden', 'true')
    for (const [name, value] of [['reading', entry.readingSeconds], ['listening', entry.listeningSeconds]]) {
      if ((view !== 'both' && view !== name) || !value) continue
      const part = element('span', `ai-part ai-part-${name}`)
      part.style.flexBasis = `${(value / max) * 100}%`
      bar.append(part)
    }
    return bar
  }

  function facts(list, rows) {
    list.replaceChildren(
      ...rows.map(([label, value]) => {
        const item = element('div')
        item.append(element('dt', null, label), element('dd', null, value))
        return item
      }),
    )
  }

  function renderRhythm() {
    const view = mode()
    const values = data.hours.map((hour) => seconds(hour, view))
    const total = values.reduce((sum, value) => sum + value, 0)
    rhythmCharts.hidden = !total
    rhythmEmpty.hidden = !!total
    if (!total) {
      const activity = { both: 'reading or listening', reading: 'reading', listening: 'listening' }[view]
      rhythmEmpty.textContent = `No ${activity} in the last ${range()} days.`
      rhythm.dataset.empty = ''
      hourFacts.replaceChildren()
      hourList.replaceChildren()
      weekdayFacts.replaceChildren()
      weekdayList.replaceChildren()
      return
    }
    delete rhythm.dataset.empty
    renderHours(view, values, total)
    renderWeekdays(view)
  }

  function renderHours(view, values, total) {
    const max = Math.max(...values)
    const peak = values.indexOf(max)
    let stretch = 0
    let stretchTotal = -1
    for (let hour = 0; hour < 24; hour++) {
      const sum = values[hour] + values[(hour + 1) % 24] + values[(hour + 2) % 24]
      if (sum > stretchTotal || (sum === stretchTotal && !values[stretch] && values[hour]))
        [stretch, stretchTotal] = [hour, sum]
    }
    facts(hourFacts, [
      ['Busiest hour', `${hourSpan(peak, 1)} · ${duration(max)}`],
      ['Busiest 3 hours', `${hourSpan(stretch, 3)} · ${percent.format(stretchTotal / total)} of time`],
    ])
    hourList.replaceChildren(
      ...data.hours.map((entry) => {
        const item = element('li', 'ai-hour')
        const label = `${hourSpan(entry.hour, 1)}: ${describe(entry, view)}`
        item.title = label
        item.append(element('span', 'visually-hidden', label), stack(entry, view, max, 'ai-column'))
        return item
      }),
    )
  }

  function renderWeekdays(view) {
    const totals = Array.from({ length: 7 }, () => ({ readingSeconds: 0, listeningSeconds: 0, count: 0 }))
    for (const day of data.days) {
      const total = totals[weekdayOf(day.date)]
      total.count++
      total.readingSeconds += day.readingSeconds
      total.listeningSeconds += day.listeningSeconds
    }
    const averages = totals.map(({ readingSeconds, listeningSeconds, count }) => ({
      readingSeconds: count ? readingSeconds / count : 0,
      listeningSeconds: count ? listeningSeconds / count : 0,
      count,
    }))
    const order = Array.from({ length: 7 }, (_, index) => (firstWeekday + index) % 7)
    const max = Math.max(1, ...averages.map((average) => seconds(average, view)))
    const peak = order.reduce((best, day) => (seconds(averages[day], view) > seconds(averages[best], view) ? day : best))
    const nameOf = (day) => new Date(Date.UTC(2023, 0, 1 + day))

    const split = [[], []]
    order.forEach((day) => split[weekend.has(day) ? 0 : 1].push(totals[day]))
    const perDay = (group) => {
      const count = group.reduce((sum, total) => sum + total.count, 0)
      return count ? group.reduce((sum, total) => sum + seconds(total, view), 0) / count : null
    }
    const [weekendAverage, weekdayAverage] = split.map(perDay)
    const rows = [['Busiest day', `${weekdayLong.format(nameOf(peak))} · ${duration(seconds(averages[peak], view))}`]]
    if (weekendAverage != null && weekdayAverage != null)
      rows.push(['Weekends vs weekdays', `${duration(weekendAverage)} vs ${duration(weekdayAverage)} a day`])
    facts(weekdayFacts, rows)

    weekdayList.replaceChildren(
      ...order.map((day) => {
        const average = averages[day]
        const item = element('li', 'ai-weekday')
        if (day === peak) item.dataset.peak = ''
        const days = `${average.count} ${average.count === 1 ? 'day' : 'days'}`
        const name = element('span', 'ai-weekday-name', shortName.format(nameOf(day)))
        const value = element('span', 'ai-weekday-value', duration(seconds(average, view)))
        name.setAttribute('aria-hidden', 'true')
        value.setAttribute('aria-hidden', 'true')
        item.append(
          element('span', 'visually-hidden', `${weekdayLong.format(nameOf(day))}: average ${describe(average, view)}, across ${days}`),
          name, stack(average, view, max, 'ai-row'), value,
        )
        return item
      }),
    )
  }

  function renderFinishes(months, period, total) {
    finishes.hidden = false
    monthList.hidden = !total
    if (!total) {
      finishNote.textContent = `No books finished during this period.`
      finishFacts.replaceChildren()
      monthList.replaceChildren()
      return
    }
    const partialFirst = period.from.slice(8) !== '01'
    const partialLast = period.to !== monthEnd(period.to)
    const partial = partialFirst || partialLast ? ' Dashed bars mark partial months.' : ''
    finishNote.textContent = `${span(period.from, period.to)}. Includes rereads across all formats.${partial}`

    const max = Math.max(...months.map((month) => month.finishCount))
    const best = months.findLast((month) => month.finishCount === max)
    const rows = [['Total', finishCount(total)]]
    if (months.length > 1) rows.push(['Best month', `${monthName.format(monthDate(best.month))} · ${max}`])
    facts(finishFacts, rows)

    monthList.style.setProperty('--months', String(months.length))
    monthList.toggleAttribute('data-dense', months.length > 7)
    monthList.replaceChildren(
      ...months.map(({ month, finishCount: count }, index) => {
        const isPartial = (index === 0 && partialFirst) || (index === months.length - 1 && partialLast)
        const item = element('li', 'ai-month-col')
        if (isPartial) item.dataset.partial = ''
        const date = monthDate(month)
        item.title = `${monthName.format(date)}: ${finishCount(count)}${isPartial ? ', partial month' : ''}`
        const value = element('span', 'ai-month-count', count ? String(count) : '')
        const bar = element('span', 'ai-month-bar')
        if (count) {
          const fill = element('span', 'ai-month-fill')
          fill.style.flexBasis = `${(count / max) * 100}%`
          bar.append(fill)
        }
        const label = element('span', 'ai-month-label')
        label.append(element('span', 'ai-label-short', monthShort.format(date)), element('span', 'ai-label-narrow', monthNarrow.format(date)))
        for (const node of [value, bar, label]) node.setAttribute('aria-hidden', 'true')
        item.append(element('span', 'visually-hidden', item.title), value, bar, label)
        return item
      }),
    )
  }

  function renderSummary() {
    const { current, previous } = data
    const total = (part) => part.readingSeconds + part.listeningSeconds
    const stats = [
      ['Total', duration(total(current)), timeChange(total(current), total(previous))],
      ['Reading', duration(current.readingSeconds), timeChange(current.readingSeconds, previous.readingSeconds)],
      ['Listening', duration(current.listeningSeconds), timeChange(current.listeningSeconds, previous.listeningSeconds)],
      ['Active days', `${current.activeDays} of ${range()}`, dayChange(current.activeDays, previous.activeDays)],
    ]
    summary.replaceChildren(
      ...stats.map(([label, value, change]) => {
        const item = element('div', 'ai-stat')
        const delta = element('dd', 'ai-shift', change.text)
        delta.dataset.trend = change.trend
        item.append(element('dt', null, label), element('dd', 'ai-stat-value', value), delta)
        return item
      }),
    )
  }

  function renderLegend() {
    const current = mode()
    const series = current === 'both' ? ['reading', 'listening'] : [current]
    const rows = series.map((name) => {
      const row = element('div', 'ai-legend-row')
      const scale = element('span', 'ai-scale')
      scale.setAttribute('aria-hidden', 'true')
      for (let step = 0; step <= 4; step++) {
        const swatch = element('span', 'ai-swatch')
        swatch.dataset[name === 'reading' ? 'read' : 'listen'] = String(step)
        scale.append(swatch)
      }
      row.append(element('span', 'ai-legend-label', name === 'reading' ? 'Reading' : 'Listening'),
        element('span', 'ai-legend-end', 'Less'), scale, element('span', 'ai-legend-end', 'More'))
      return row
    })
    if (current === 'both') rows.push(element('p', 'ai-legend-hint', 'Each day shows reading on top and listening below.'))
    legend.replaceChildren(...rows)
  }

  function dayLabel(date, day) {
    const name = longDate.format(new Date(parse(date))) + (date === data.current.to ? ', today' : '')
    if (!day.readingSeconds && !day.listeningSeconds) return `${name}. No reading or listening.`
    return `${name}. Reading ${duration(day.readingSeconds)}, listening ${duration(day.listeningSeconds)}.`
  }

  function cell(date, view, max) {
    const td = element('td')
    td.setAttribute('role', 'gridcell')
    const { from, to } = data.current
    if (date < from || date > to) {
      td.setAttribute('aria-disabled', 'true')
      const out = element('span', 'ai-day ai-day-out')
      out.append(element('span', 'ai-day-number', String(Number(date.slice(8)))))
      td.append(out)
      return td
    }
    const day = byDate.get(date) ?? { readingSeconds: 0, listeningSeconds: 0 }
    const button = element('button', 'ai-day')
    button.type = 'button'
    button.dataset.date = date
    button.tabIndex = date === selected ? 0 : -1
    button.setAttribute('aria-label', dayLabel(date, day))
    if (date === to) button.setAttribute('aria-current', 'date')
    if (view !== 'listening') button.dataset.read = String(level(day.readingSeconds, max))
    if (view !== 'reading') button.dataset.listen = String(level(day.listeningSeconds, max))
    if (seconds(day, view) > 0) button.dataset.active = ''
    const number = element('span', 'ai-day-number', String(Number(date.slice(8))))
    number.setAttribute('aria-hidden', 'true')
    button.append(number)
    td.setAttribute('aria-selected', String(date === selected))
    td.append(button)
    return td
  }

  function renderCalendar(focus) {
    const view = mode()
    const { from, to } = data.current
    const max = Math.max(1, ...data.days.map((day) =>
      view === 'both' ? Math.max(day.readingSeconds, day.listeningSeconds) : seconds(day, view)))
    const first = monthStart(selected)
    const last = monthEnd(selected)
    monthTitle.textContent = monthName.format(new Date(parse(first)))
    previousMonth.disabled = first <= from
    nextMonth.disabled = last >= to
    const lead = (new Date(parse(first)).getUTCDay() - firstWeekday + 7) % 7
    const count = Math.ceil((lead + Number(last.slice(8))) / 7) * 7
    const rows = []
    for (let index = 0; index < count; index++) {
      if (index % 7 === 0) rows.push(element('tr'))
      const date = shift(first, index - lead)
      rows.at(-1).append(date < first || date > last ? element('td') : cell(date, view, max))
    }
    grid.replaceChildren(...rows)
    renderDetail()
    if (focus || (document.activeElement?.disabled && dialog.contains(document.activeElement)))
      grid.querySelector('button[tabindex="0"]')?.focus()
  }

  function renderDetail() {
    const day = byDate.get(selected) ?? { readingSeconds: 0, listeningSeconds: 0 }
    const title = element('p', 'ai-selected-date', longDate.format(new Date(parse(selected))))
    const values = element('dl', 'ai-selected-values')
    for (const [label, value] of [
      ['Reading', day.readingSeconds],
      ['Listening', day.listeningSeconds],
      ['Total', day.readingSeconds + day.listeningSeconds],
    ]) {
      const item = element('div')
      item.append(element('dt', null, label), element('dd', null, duration(value)))
      values.append(item)
    }
    detail.replaceChildren(title, values)
  }

  function renderGenres() {
    const view = mode()
    const { previous } = data
    genreNote.textContent = `Compared with ${span(previous.from, previous.to)}. Titles with several genres split their time evenly across their current genres.`
    const rows = data.genres
      .map((genre) => ({ genre, now: seconds(genre.current, view), before: seconds(genre.previous, view) }))
      .filter((row) => row.now > 0 || row.before > 0)
    if (!rows.length) {
      genres.replaceChildren(element('li', 'ai-genre-empty', 'No genre activity for this selection.'))
      return
    }
    const max = Math.max(1, ...rows.flatMap((row) => [row.now, row.before]))
    genres.replaceChildren(
      ...rows.map(({ genre, now, before }) => {
        const item = element('li', 'ai-genre')
        item.dataset.kind = genre.kind
        const change = before === 0 ? { text: 'New this period', trend: 'up' }
          : now === 0 ? { text: 'None this period', trend: 'down' }
            : timeChange(now, before)
        const head = element('div', 'ai-genre-head')
        const trend = element('span', 'ai-shift', change.text)
        trend.dataset.trend = change.trend
        head.append(element('span', 'ai-genre-name', genre.label), trend)
        const bars = element('div', 'ai-bars')
        bars.setAttribute('aria-hidden', 'true')
        for (const [name, value] of [['now', now], ['before', before]]) {
          const bar = element('span', `ai-bar ai-bar-${name}`)
          bar.style.inlineSize = `${(value / max) * 100}%`
          bars.append(bar)
        }
        const times = element('p', 'ai-genre-times', `This period ${duration(now)} · Previous ${duration(before)}`)
        item.append(head, bars, times)
        return item
      }),
    )
  }

  function select(date, focus) {
    if (!data) return
    selected = clamp(date, data.current.from, data.current.to)
    renderCalendar(focus)
  }

  grid.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-date]')
    if (button) select(button.dataset.date, true)
  })

  grid.addEventListener('keydown', (event) => {
    if (!data || !event.target.closest('button[data-date]')) return
    const offset = (new Date(parse(selected)).getUTCDay() - firstWeekday + 7) % 7
    const moves = {
      ArrowLeft: () => shift(selected, -1),
      ArrowRight: () => shift(selected, 1),
      ArrowUp: () => shift(selected, -7),
      ArrowDown: () => shift(selected, 7),
      Home: () => shift(selected, -offset),
      End: () => shift(selected, 6 - offset),
      PageUp: () => addMonths(selected, -1),
      PageDown: () => addMonths(selected, 1),
    }
    if (!Object.hasOwn(moves, event.key)) return
    const move = moves[event.key]
    event.preventDefault()
    select(move(), true)
  })

  previousMonth.onclick = () => select(addMonths(selected, -1), false)
  nextMonth.onclick = () => select(addMonths(selected, 1), false)
  ranges.forEach((input) => input.addEventListener('change', () => load()))
  modes.forEach((input) => input.addEventListener('change', () => {
    dialog.dataset.mode = mode()
    if (!data || body.hidden) return
    renderLegend()
    renderCalendar(false)
    renderGenres()
    renderRhythm()
  }))
  retry.onclick = () => load()
  $('#close-activity-insights').onclick = () => dialog.close()
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close()
  })
  dialog.addEventListener('close', () => { if (!dialog.open) reset() })

  function open() {
    if (!state.user || dialog.open) return
    reset()
    dialog.showModal()
    dialog.scrollTop = 0
    load()
  }

  function refresh() {
    if (dialog.open) load()
  }

  function close() {
    if (dialog.open) dialog.close()
    reset()
  }

  return { open, refresh, close }
}
