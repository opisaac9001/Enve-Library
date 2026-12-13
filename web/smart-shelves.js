function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties)
  node.append(...children)
  return node
}

const formatNames = { EPUB: 'EPUB', AUDIOBOOK: 'Audiobooks', PDF: 'PDF', CBX: 'Comics' }

export function smartShelves({ apiJson, api, jsonBody, state, loadLibrary, toast, parseHash }) {
  const controls = document.querySelector('#scope-controls')
  const links = document.querySelector('#scope-links')
  const popup = element('details', { className: 'tag-picker' })
  const search = element('input', { type: 'search', maxLength: 100, placeholder: 'Search tags' })
  search.setAttribute('aria-label', 'Search tags')
  const results = element('div', { className: 'tag-results' })
  results.setAttribute('aria-live', 'polite')
  popup.append(element('summary', { textContent: 'Tags' }), search, results)
  const selectedTags = element('div', { className: 'selected-tags' })
  const saveShelf = element('button', {
    className: 'btn btn-ghost btn-small',
    textContent: 'Save smart shelf',
  })
  let timer
  let tagRequest = 0
  let drawerRequest = 0
  let activeScope
  let activeDialog

  function changeTags(tags) {
    state.library.tags = tags
    state.library.page = 0
    loadLibrary()
  }

  async function suggest(page = 0) {
    const request = ++tagRequest
    const user = state.user
    const { folder, scope, format, query, tags } = state.library
    if (!user || scope || !popup.open) return
    const params = new URLSearchParams({ search: search.value.trim(), page })
    if (folder) params.set('library', folder)
    if (format) params.set('format', format)
    if (query) params.set('q', query)
    for (const name of tags) params.append('tags', name)
    try {
      const data = await apiJson('/books/tags?' + params)
      if (request !== tagRequest || user !== state.user || !popup.open) return
      const options = data.items.map(({ name, bookCount }) => {
        const choice = element(
          'button',
          {
            type: 'button',
            className: 'tag-choice',
            disabled: tags.length >= 10,
          },
          element('span', { textContent: name }),
          element('span', { textContent: String(bookCount) }),
        )
        choice.onclick = () => {
          changeTags([...state.library.tags, name])
          search.focus()
        }
        return choice
      })
      if (!options.length) options.push(element('p', { textContent: 'No matching tags.' }))
      if (page > 0)
        options.push(element('button', { textContent: 'Previous tags', onclick: () => suggest(page - 1) }))
      if (data.hasMore)
        options.push(element('button', { textContent: 'More tags', onclick: () => suggest(page + 1) }))
      results.replaceChildren(...options)
    } catch {
      if (request === tagRequest && user === state.user) results.textContent = 'Tags could not be loaded.'
    }
  }

  search.oninput = () => {
    clearTimeout(timer)
    tagRequest++
    timer = setTimeout(suggest, 200)
  }
  popup.ontoggle = () => {
    if (popup.open) {
      search.focus()
      suggest()
    }
  }

  function closeDialog() {
    activeDialog?.close()
    activeDialog = null
  }

  function edit(shelf) {
    if (activeDialog?.open) return
    const user = state.user
    const rules = shelf?.rules ?? { tags: state.library.tags, format: state.library.format || null }
    const name = element('input', { type: 'text', maxLength: 100, value: shelf?.name ?? '', required: true })
    const heading = element('h2', { textContent: shelf ? 'Rename smart shelf' : 'Save smart shelf' })
    const status = element('p', { className: 'scope-feedback' })
    status.setAttribute('role', 'status')
    const cancel = element('button', {
      type: 'button',
      className: 'btn btn-ghost',
      textContent: 'Cancel',
      onclick: closeDialog,
    })
    const submit = element('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Save' })
    const summary = [formatNames[rules.format], ...rules.tags].filter(Boolean).join(' · ')
    const form = element(
      'form',
      {},
      heading,
      element('p', { textContent: summary }),
      element('label', {}, 'Shelf name', name),
      status,
      cancel,
      submit,
    )
    form.onsubmit = async (event) => {
      event.preventDefault()
      submit.disabled = true
      try {
        const result = await apiJson('/smart-scopes' + (shelf ? '/' + shelf.id : ''), {
          method: shelf ? 'PATCH' : 'POST',
          ...jsonBody(shelf ? { name: name.value, revision: shelf.revision } : { name: name.value, rules }),
        })
        if (user !== state.user) return
        closeDialog()
        if (shelf) {
          activeScope = undefined
          loadLibrary()
        } else location.hash = '#/scope/' + result.id
      } catch {
        status.textContent = 'Could not save the shelf. Reopen it and try again.'
      } finally {
        submit.disabled = false
      }
    }
    const dialog = element('dialog', { className: 'scope-dialog' }, form)
    activeDialog = dialog
    dialog.onclose = () => {
      if (activeDialog === dialog) activeDialog = null
      dialog.remove()
    }
    document.body.append(dialog)
    dialog.showModal()
    name.focus()
  }

  saveShelf.onclick = () => edit()

  async function showScope(id) {
    const user = state.user
    const isCurrent = () => user === state.user && parseHash().scope === id
    try {
      const shelf = await apiJson('/smart-scopes/' + id)
      if (!isCurrent()) return
      const summary = [formatNames[shelf.rules.format], ...shelf.rules.tags].filter(Boolean).join(' · ')
      controls.replaceChildren(
        element('span', { className: 'scope-rule-summary', textContent: summary }),
        element('button', {
          className: 'btn btn-ghost btn-small',
          textContent: 'Rename shelf',
          onclick: () => edit(shelf),
        }),
        element('button', {
          className: 'btn btn-ghost btn-small',
          textContent: 'Delete shelf',
          onclick: async () => {
            if (!confirm('Delete “' + shelf.name + '”? Its books will stay in your library.')) return
            try {
              const response = await api('/smart-scopes/' + id, { method: 'DELETE' })
              if (!response.ok) throw new Error('Delete failed')
              if (isCurrent()) location.hash = '#/library'
            } catch {
              if (isCurrent()) toast('Could not delete the shelf.')
            }
          },
        }),
      )
    } catch {
      if (isCurrent()) controls.textContent = 'Smart shelf unavailable.'
    }
  }

  function render() {
    const { scope, tags, format, folder } = state.library
    if (scope) {
      popup.open = false
      if (activeScope !== scope) {
        activeScope = scope
        controls.replaceChildren()
        showScope(scope)
      }
      return
    }
    activeScope = undefined
    if (!controls.contains(popup)) controls.replaceChildren(popup, selectedTags, saveShelf)
    selectedTags.replaceChildren(
      ...tags.map((name) => {
        const remove = element('button', {
          type: 'button',
          className: 'btn btn-ghost btn-small',
          textContent: name + ' ×',
          onclick: () => changeTags(state.library.tags.filter((tag) => tag !== name)),
        })
        remove.setAttribute('aria-label', 'Remove ' + name)
        return remove
      }),
    )
    saveShelf.hidden = !!folder || (!tags.length && !format)
    suggest()
  }

  async function renderDrawer() {
    const user = state.user
    const request = ++drawerRequest
    links.replaceChildren()
    try {
      const shelves = await apiJson('/smart-scopes')
      if (request !== drawerRequest || user !== state.user || !shelves.length) return
      links.append(element('h3', { textContent: 'Smart shelves' }))
      for (const shelf of shelves)
        links.append(
          element('a', {
            href: '#/scope/' + shelf.id,
            textContent: shelf.name,
            onclick: () => document.querySelector('#drawer').close(),
          }),
        )
    } catch {
      if (request === drawerRequest && user === state.user)
        links.textContent = 'Smart shelves could not be loaded.'
    }
  }

  function reset() {
    clearTimeout(timer)
    tagRequest++
    drawerRequest++
    activeScope = undefined
    popup.open = false
    search.value = ''
    controls.replaceChildren()
    links.replaceChildren()
    closeDialog()
  }

  return { render, renderDrawer, reset }
}
