export function libraryUpdates(url, refresh) {
  let source
  let scheduled
  const pending = new Set()

  function schedule() {
    if (document.hidden || !pending.size || scheduled) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      if (document.hidden) return
      const kinds = new Set(pending)
      pending.clear()
      refresh(kinds)
    }, 500)
  }

  function stop() {
    source?.close()
    source = undefined
    clearTimeout(scheduled)
    scheduled = undefined
    pending.clear()
  }

  function start() {
    stop()
    if (!globalThis.EventSource) return
    const connection = new EventSource(url)
    source = connection
    let connected = false
    connection.addEventListener('ready', () => {
      if (source !== connection) return
      if (connected) pending.add('reconnect')
      connected = true
      schedule()
    })
    connection.addEventListener('library', (event) => {
      if (source !== connection) return
      try {
        const { kind } = JSON.parse(event.data)
        if (typeof kind !== 'string') return
        pending.add(kind)
        schedule()
      } catch {}
    })
  }

  document.addEventListener('visibilitychange', schedule)
  return { start, stop }
}
