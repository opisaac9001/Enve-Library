const clock = /^([01]\d|2[0-3]):[0-5]\d$/

function when(iso) {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
}

function localTime(value) {
  if (!clock.test(value)) return ''
  const [hours, minutes] = value.split(':').map(Number)
  const at = new Date()
  at.setUTCHours(hours, minutes, 0, 0)
  return at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
}

export function adminMetadataSchedule({ $, call, unsaved, openJob, reloadPolicy }) {
  const form = $('#admin-metadata-schedule')
  const enabled = $('#admin-metadata-schedule-enabled')
  const time = $('#admin-metadata-schedule-time')
  const size = $('#admin-metadata-schedule-size')
  const local = $('#admin-metadata-schedule-local')
  const state = $('#admin-metadata-schedule-state')
  const save = form.querySelector('button[type="submit"]')
  const runNow = $('#admin-metadata-schedule-run')
  const runHint = $('#admin-metadata-schedule-run-hint')
  const status = $('#admin-metadata-schedule-status')
  let policy, saved
  let busy = false
  let generation = 0

  const path = () => '/enve/admin/metadata/libraries/' + encodeURIComponent(policy.library.id) + '/schedule'

  function draft() {
    return { enabled: enabled.checked, time: time.value, batchSize: Number(size.value) }
  }

  function changed() {
    const next = draft()
    return next.enabled !== saved.enabled || next.time !== saved.time || next.batchSize !== saved.batchSize
  }

  function render() {
    const converted = localTime(time.value)
    local.textContent = converted && `Today that is ${converted} in your time zone.`
    if (!saved) {
      state.textContent = runHint.textContent = ''
      enabled.disabled = time.disabled = size.disabled = save.disabled = runNow.disabled = true
      return
    }
    const facts = [saved.enabled ? saved.nextRun ? 'Next run ' + when(saved.nextRun) : 'No run scheduled' : 'Off']
    if (saved.lastRun) facts.push('Last run ' + when(saved.lastRun))
    if (!saved.owned) facts.push('Owned by another administrator')
    if (!saved.available) facts.push('Needs a provider that can refresh the whole library')
    state.textContent = [facts.join(' · ') + '.', saved.message].filter(Boolean).join(' ')
    enabled.disabled = busy || (!saved.available && !saved.enabled)
    time.disabled = size.disabled = save.disabled = busy
    const blocked = changed() ? 'Save or undo your schedule changes first.'
      : !saved.enabled ? 'Turn on and save the schedule to run a batch now.'
        : !saved.owned ? 'Only the schedule owner can run a batch now. Saving the schedule makes you the owner.'
          : !saved.available ? 'Turn on a provider and add it to this library’s field priorities first.'
            : ''
    runHint.textContent = blocked || 'Looks up the next batch now. The daily run time stays the same.'
    runNow.disabled = busy || Boolean(blocked)
  }

  function fill(next) {
    saved = next
    enabled.checked = saved.enabled
    time.value = saved.time
    size.value = String(saved.batchSize)
    render()
  }

  async function load(current) {
    const next = await call(path())
    if (current !== generation) return false
    if (next.policyRevision !== policy.revision) {
      if (unsaved()) status.textContent = 'Library settings changed. Reload the library to update the schedule.'
      else await reloadPolicy()
      return false
    }
    fill(next)
    return true
  }

  async function task(work) {
    if (busy || !saved) return
    const current = generation
    const focused = form.contains(document.activeElement) ? document.activeElement : undefined
    busy = true
    render()
    status.textContent = ''
    try {
      await work(() => current !== generation)
    } catch (error) {
      if (current !== generation || error.name === 'AbortError') return
      status.textContent = error.message
      if (error.status === 409) {
        await load(current).then((fresh) => {
          if (fresh) status.textContent = error.message + ' The latest schedule was loaded. Review it and try again.'
        }, () => {})
      }
    } finally {
      if (current === generation) {
        busy = false
        render()
        const lost = !document.activeElement || document.activeElement === document.body
        if (focused && lost && !focused.disabled) focused.focus()
      }
    }
  }

  function confirmSave(next) {
    const name = policy.library.name
    if (!next.enabled) return saved.owned || !saved.enabled ||
      window.confirm(`Pause the scheduled refresh for ${name}? Another administrator owns it. It stays off until an administrator saves it again.`)
    const plan = `Look up to ${next.batchSize} eligible titles in ${name} every day at ${next.time} UTC (${localTime(next.time)} today in your time zone). Matches will wait for review.`
    return window.confirm(saved.owned
      ? plan
      : `Take over the scheduled refresh for ${name}? Another administrator owns it. Future runs will use your access.\n\n${plan}`)
  }

  form.oninput = render
  form.onsubmit = (event) => {
    event.preventDefault()
    if (!saved || busy) return
    if (unsaved()) {
      status.textContent = 'Save or discard the library setting changes first.'
      return
    }
    const next = draft()
    if (!confirmSave(next)) return
    task(async (stale) => {
      const result = await call(path(), 'PATCH', { revision: saved.revision, policyRevision: policy.revision, ...next })
      if (stale()) return
      fill(result)
      status.textContent = result.enabled ? 'Scheduled refresh saved.' : 'Scheduled refresh is off.'
    })
  }
  runNow.onclick = () => {
    if (!saved || busy || changed()) return
    if (unsaved()) {
      status.textContent = 'Save or discard the library setting changes first.'
      return
    }
    if (!window.confirm(`Look up the next batch of up to ${saved.batchSize} titles in ${policy.library.name} now? Matches will wait for review. The daily run time stays the same.`)) return
    task(async (stale) => {
      const job = await call(path(), 'POST', { revision: saved.revision, policyRevision: policy.revision })
      if (stale()) return
      status.textContent = 'Batch refresh queued.'
      await openJob(job)
      if (!stale()) await load(generation)
    })
  }

  function clear() {
    generation++
    busy = false
    policy = saved = undefined
    form.hidden = true
    status.textContent = ''
  }

  async function show(next) {
    clear()
    if (!next?.standalone) return
    const current = generation
    policy = next
    enabled.checked = false
    time.value = size.value = ''
    form.hidden = false
    render()
    status.textContent = 'Loading scheduled refresh…'
    try {
      if (await load(current)) status.textContent = ''
    } catch (error) {
      if (current === generation && error.name !== 'AbortError') status.textContent = error.message
    }
  }

  return { show, clear, dirty: () => Boolean(saved && changed()) }
}
