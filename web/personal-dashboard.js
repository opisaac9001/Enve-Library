import { activityInsights } from './activity-insights.js'

export function personalDashboard({ $, api, apiJson, jsonBody, formatTime, state, toast, AuthError, loadHearth }) {
  let goalEdit
  let activityRequest
  const activityRange = $('#reading-activity-range')
  const insights = activityInsights({ $, apiJson, state, AuthError })
  activityRange.onchange = () => loadActivity(state.user)
  $('#explore-activity').onclick = () => insights.open()

  async function loadActivity(user) {
    activityRequest?.abort()
    const controller = new AbortController()
    activityRequest = controller
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
      const query = new URLSearchParams({ days: activityRange.value, timeZone })
      const activity = await apiJson('/enve/reading-statistics?' + query, { signal: controller.signal })
      if (state.user !== user || controller.signal.aborted) return
      const read = formatTime(activity.readingSeconds * 1000)
      const listen = formatTime(activity.listeningSeconds * 1000)
      $('#reading-activity-summary').textContent = `Reading ${read} · Listening ${listen}`
      const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
      const longest = Math.max(1, ...activity.days.map((day) => day.readingSeconds + day.listeningSeconds))
      const rows = activity.days.map((day) => {
        const row = document.createElement('li')
        const name = format.format(new Date(day.date + 'T00:00:00Z'))
        const time = document.createElement('span')
        time.textContent = name
        const bar = document.createElement('meter')
        const detail = `${name}. Reading ${formatTime(day.readingSeconds * 1000)}. Listening ${formatTime(day.listeningSeconds * 1000)}.`
        bar.max = longest
        bar.value = day.readingSeconds + day.listeningSeconds
        bar.setAttribute('aria-label', detail)
        row.title = detail
        row.append(time, bar)
        return row
      })
      $('#reading-activity-days').replaceChildren(...rows)
      $('#reading-activity').hidden = false
    } catch (error) {
      if (state.user !== user || controller.signal.aborted) return
      $('#reading-activity-days').replaceChildren()
      $('#reading-activity-summary').textContent = error instanceof AuthError ? '' : 'Recent activity is unavailable right now.'
      $('#reading-activity').hidden = error instanceof AuthError
    }
  }

  function clearActivity() {
    $('#reading-activity').hidden = true
    $('#reading-activity-summary').textContent = ''
    $('#reading-activity-days').replaceChildren()
  }

  function renderGoal(goal) {
    const section = $('#reading-goal')
    section.hidden = goal == null
    if (!goal) return
    $('#reading-goal-title').textContent = `${goal.year} reading goal`
    const books = goal.completedBooks === 1 ? 'book' : 'books'
    $('#reading-goal-progress').textContent = goal.goalBooks == null
      ? `${goal.completedBooks} ${books} finished this year`
      : `${goal.completedBooks} of ${goal.goalBooks} books finished`
    const edit = $('#edit-reading-goal')
    edit.textContent = goal.goalBooks == null ? 'Set goal' : 'Edit goal'
    edit.onclick = async () => {
      const user = state.user
      edit.disabled = true
      try {
        const account = await apiJson('/auth/me')
        if (state.user !== user || account.id !== user.id) return
        const current = account.settings.yearlyReadingGoals
        goalEdit = { user, year: goal.year, current }
        $('#reading-goal-target').value = current[goal.year] ?? ''
        $('#remove-reading-goal').hidden = current[goal.year] == null
        $('#reading-goal-error').hidden = true
        $('#reading-goal-editor').showModal()
      } catch (error) {
        if (!(error instanceof AuthError)) toast('Could not load your reading goal.')
      } finally {
        edit.disabled = false
      }
    }
  }

  async function saveGoal(clear) {
    if (!goalEdit) return
    const draft = goalEdit
    const { user, year, current } = draft
    const editor = $('#reading-goal-editor')
    const controls = [...editor.querySelectorAll('input, button')]
    if (controls.some((control) => control.disabled)) return
    const error = $('#reading-goal-error')
    const next = { ...current }
    if (clear) delete next[year]
    else next[year] = $('#reading-goal-target').valueAsNumber
    controls.forEach((control) => { control.disabled = true })
    try {
      const response = await api('/users/me/settings', {
        method: 'PATCH',
        ...jsonBody({ accountId: user.id, expectedYearlyGoals: current, settings: { yearlyReadingGoals: next } }),
      })
      if (state.user !== user || goalEdit !== draft || !editor.open) return
      if (response.status === 409) {
        const account = await apiJson('/auth/me')
        if (state.user !== user || goalEdit !== draft || !editor.open || account.id !== user.id) return
        draft.current = account.settings.yearlyReadingGoals
        $('#remove-reading-goal').hidden = draft.current[year] == null
        error.textContent = 'Your goal changed on another device. Save again to confirm.'
        error.hidden = false
        return
      }
      if (!response.ok) throw new Error()
      editor.close()
      await loadHearth()
    } catch (cause) {
      if (!(cause instanceof AuthError) && state.user === user) {
        error.textContent = 'Could not save your reading goal.'
        error.hidden = false
      }
    } finally {
      controls.forEach((control) => { control.disabled = false })
    }
  }

  $('#reading-goal-form').addEventListener('submit', (event) => {
    event.preventDefault()
    saveGoal(false)
  })
  $('#remove-reading-goal').onclick = () => saveGoal(true)
  $('#cancel-reading-goal').onclick = () => $('#reading-goal-editor').close()
  $('#reading-goal-editor').addEventListener('close', () => { goalEdit = null })

  function refresh() {
    $('#reading-goal').hidden = true
    clearActivity()
    loadActivity(state.user)
    insights.refresh()
  }

  function close() {
    activityRequest?.abort()
    activityRequest = null
    activityRange.value = '7'
    clearActivity()
    $('#reading-goal-target').value = ''
    $('#reading-goal-error').textContent = ''
    $('#reading-goal').hidden = true
    $('#reading-goal-title').textContent = 'Reading goal'
    $('#reading-goal-progress').textContent = ''
    $('#reading-goal-editor').close()
    goalEdit = null
    insights.close()
  }

  return { refresh, close, renderGoal }
}
