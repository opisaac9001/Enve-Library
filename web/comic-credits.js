export const comicRoles = {
  pencillers: 'Pencillers', inkers: 'Inkers', colorists: 'Colorists', letterers: 'Letterers',
  coverArtists: 'Cover artists', editors: 'Editors', translators: 'Translators',
}

export const creditRoles = { ...comicRoles, illustrators: 'Illustrators' }

export function renderCredits(section, book) {
  const list = section.querySelector('dl')
  list.replaceChildren(...Object.entries(creditRoles).filter(([key]) => book[key]?.length).flatMap(([key, label]) => {
    const term = document.createElement('dt')
    const names = document.createElement('dd')
    term.textContent = label
    names.textContent = book[key].join(', ')
    return [term, names]
  }))
  section.hidden = !list.childElementCount
}

export function creditInputs() {
  return Object.entries(creditRoles).flatMap(([key, label]) => {
    const name = document.createElement('label')
    const input = document.createElement('textarea')
    name.htmlFor = input.id = 'metadata-' + key
    name.textContent = label
    input.maxLength = 9680
    input.rows = 2
    input.setAttribute('aria-describedby', 'metadata-list-help')
    return [name, input]
  })
}

export function creditLookup({ $, apiJson, editor }) {
  const button = $('#comic-credits-read')
  const status = $('#comic-credits-status')
  let request
  editor.addEventListener('close', () => {
    if (!editor.open) request?.abort()
  })
  return (id, locks, roles, comic) => {
    request?.abort()
    status.textContent = ''
    button.hidden = status.hidden = !roles.length
    button.disabled = false
    button.onclick = async () => {
      button.disabled = true
      status.textContent = comic ? 'Reading ComicInfo.xml…' : 'Reading contributor credits…'
      request = new AbortController()
      const { signal } = request
      try {
        const data = await apiJson('/books/' + id + (comic ? '/comic-credits' : '/book-credits'), { signal })
        if (signal.aborted || !editor.open) return
        if (data.revision !== locks.revision) {
          status.textContent = 'The book changed. Reopen it before filling credits.'
          return
        }
        let count = 0
        for (const key of roles) {
          const input = $('#metadata-' + key)
          if (!data.credits[key]?.length || input.value.trim() || locks.fields[key] ||
              $('#metadata-locks input[value="' + key + '"]')?.checked) continue
          input.value = data.credits[key].join('\n')
          count++
        }
        status.textContent = count ? 'Review the added names, then save metadata.'
          : Object.keys(data.credits).length ? 'No empty, unprotected roles to fill.' : 'No credits found in this file.'
      } catch {
        if (!signal.aborted) status.textContent = 'Could not read the original file. Check that it is available.'
      } finally {
        if (!signal.aborted) button.disabled = false
      }
    }
  }
}
