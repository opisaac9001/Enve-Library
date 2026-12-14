export function audioExportDialog({ $, api, jsonBody, base }) {
  const dialog = $('#audio-export')
  const status = $('#audio-export-status')
  const progress = $('#audio-export-progress')
  const cancel = $('#audio-export-cancel')
  const download = $('#audio-export-download')
  let request

  dialog.addEventListener('close', () => {
    if (dialog.open) return
    request?.abort()
    request = undefined
  })

  async function open(bookId) {
    const current = new AbortController()
    const { signal } = current
    request?.abort()
    request = current
    const path = '/audiobooks/' + encodeURIComponent(bookId) + '/export-m4b'
    progress.hidden = true
    cancel.hidden = download.hidden = true
    status.textContent = 'Starting export…'
    dialog.showModal()
    async function follow(jobPath, options) {
      try {
        const response = await api(jobPath, { ...options, signal })
        if (signal.aborted) return
        if (!response.ok) {
          status.textContent = response.status === 429 ? 'An audiobook is already exporting. Try again later.'
            : response.status === 404 ? 'This export has expired. Open a new export to try again.'
              : 'Could not prepare this audiobook.'
          progress.hidden = cancel.hidden = true
          return
        }
        const job = await response.json()
        if (signal.aborted) return
        const next = path + '/' + encodeURIComponent(job.id)
        progress.hidden = job.status !== 'preparing'
        cancel.hidden = job.status === 'failed'
        cancel.disabled = false
        cancel.onclick = async () => {
          cancel.disabled = true
          try {
            const removed = await api(next, { method: 'DELETE', signal })
            if (removed.ok && request === current) dialog.close()
            else if (!signal.aborted) status.textContent = 'Could not cancel this export.'
          } catch {
            if (!signal.aborted) status.textContent = 'Could not cancel this export.'
          } finally {
            if (!signal.aborted) cancel.disabled = false
          }
        }
        if (job.status === 'preparing') {
          progress.value = job.progress
          status.textContent = `Preparing audiobook · ${job.progress}%`
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', clear)
            follow(next)
          }, 2000)
          function clear() { clearTimeout(timer) }
          signal.addEventListener('abort', clear, { once: true })
        } else if (job.status === 'ready') {
          status.textContent = 'Your audiobook is ready for one download.'
          download.href = base + next + '/download'
          download.onclick = () => dialog.close()
          download.hidden = false
        } else status.textContent = 'Could not encode this audiobook.'
      } catch {
        if (signal.aborted) return
        status.textContent = 'Could not check the export.'
        progress.hidden = true
      }
    }
    await follow(path, { method: 'POST', ...jsonBody({}) })
  }

  return { open, close: () => dialog.close() }
}
