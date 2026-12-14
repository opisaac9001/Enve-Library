export function audioTools({ $, apiJson, mutate, player, audio, pauseAudiobook, formatTime, globalPosMs, seekToGlobal, toast, AuthError }) {
  let sleepUntil
  let sleepTimer

  function setSleep(minutes) {
    clearTimeout(sleepTimer)
    sleepUntil = minutes ? Date.now() + minutes * 60000 : null
    $('#audio-sleep').value = String(minutes)
    $('#audio-sleep-label').textContent = ''
    tickSleep()
  }

  function tickSleep() {
    if (sleepUntil == null) return
    clearTimeout(sleepTimer)
    const remaining = Math.ceil((sleepUntil - Date.now()) / 1000)
    if (remaining <= 0) {
      setSleep(0)
      pauseAudiobook()
      $('#audio-sleep-label').textContent = 'Playback paused by the sleep timer.'
      return
    }
    $('#audio-sleep-label').textContent = `Pauses in ${formatTime(remaining * 1000)}`
    sleepTimer = setTimeout(tickSleep, 1000)
  }
  document.addEventListener('visibilitychange', tickSleep)
  audio.addEventListener('timeupdate', () => {
    if (sleepUntil != null && Date.now() >= sleepUntil) tickSleep()
  })

  const audioOptions = $('#audio-options')
  function audioBookmarkPath(id = player.bookId) {
    return '/audiobooks/' + encodeURIComponent(id) + '/bookmarks'
  }

  async function renderAudioBookmarks() {
    const id = player.bookId
    try {
      const entries = await apiJson(audioBookmarkPath(id))
      if (!player.active || player.bookId !== id || !audioOptions.open) return
      const items = entries.map((item) => {
        const row = document.createElement('div')
        const jump = document.createElement('button')
        jump.type = 'button'
        jump.className = 'btn btn-ghost btn-small'
        jump.textContent = item.title
        jump.onclick = () => {
          seekToGlobal(item.positionMs)
          audioOptions.close()
        }
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'btn btn-ghost btn-small'
        remove.textContent = 'Delete'
        remove.setAttribute('aria-label', 'Delete bookmark ' + item.title)
        remove.onclick = async () => {
          remove.disabled = true
          try {
            await mutate(audioBookmarkPath(id) + '/' + encodeURIComponent(item.id), 'DELETE')
            await renderAudioBookmarks()
          } catch {
            remove.disabled = false
            toast('Could not delete the bookmark.')
          }
        }
        row.append(jump, remove)
        return row
      })
      if (!items.length) {
        const empty = document.createElement('p')
        empty.textContent = 'No saved bookmarks.'
        items.push(empty)
      }
      $('#audio-bookmarks').replaceChildren(...items)
    } catch (error) {
      if (!(error instanceof AuthError) && player.active && player.bookId === id)
        $('#audio-bookmarks').textContent = 'Could not load bookmarks.'
    }
  }

  $('#player-part').onclick = () => {
    if (!player.active) return
    const chapters = $('#audio-chapter')
    const entries = player.chapters.length ? player.chapters : player.assets.map((asset, index) => ({
      startMs: player.prefix[index], title: 'Part ' + (index + 1),
    }))
    chapters.replaceChildren(...entries.map((chapter) => new Option(chapter.title, chapter.startMs)))
    const currentChapter = entries.filter((chapter) => chapter.startMs <= globalPosMs()).at(-1)
    chapters.value = currentChapter?.startMs ?? 0
    $('#audio-bookmarks').textContent = ''
    audioOptions.showModal()
    renderAudioBookmarks()
  }
  $('#audio-chapter').onchange = (event) => seekToGlobal(Number(event.target.value))
  $('#audio-replay').onclick = () => {
    const position = globalPosMs()
    const chapterStart = player.chapters.length
      ? player.chapters.reduce((start, chapter) => chapter.startMs <= position ? Math.max(start, chapter.startMs) : start, 0)
      : player.prefix[player.assetIndex] ?? 0
    seekToGlobal(Math.max(chapterStart, position - 15000))
  }
  $('#audio-rate').onchange = (event) => {
    audio.defaultPlaybackRate = audio.playbackRate = Number(event.target.value)
  }
  $('#audio-sleep').onchange = (event) => setSleep(Number(event.target.value))
  $('#audio-bookmark').onclick = async () => {
    if (!player.active) return
    const positionMs = globalPosMs()
    const button = $('#audio-bookmark')
    button.disabled = true
    try {
      await mutate(audioBookmarkPath(), 'POST', {
        clientId: crypto.randomUUID(),
        title: 'Bookmark at ' + formatTime(positionMs),
        positionMs,
      })
      await renderAudioBookmarks()
    } catch (error) {
      if (!(error instanceof AuthError)) toast('Could not save the bookmark.')
    } finally {
      button.disabled = false
    }
  }

  return {
    close() {
      setSleep(0)
      audioOptions.close()
    },
  }
}
