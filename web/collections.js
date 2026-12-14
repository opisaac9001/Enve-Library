export function collectionDialog({ $, api, jsonBody }) {
  const dialog = $('#collections')
  const choices = $('#collection-choices')
  const status = $('#collection-status')
  const list = $('#collection-list')
  const form = $('#collection-edit')
  const name = $('#collection-name')
  const share = $('#collection-public')
  const remove = $('#collection-remove')
  const confirm = $('#collection-confirm')
  let request
  let book
  let selected
  let admin
  let busy = false

  async function call(path = '', method, data) {
    const response = await api('/collections' + path, { method, signal: request.signal, ...(data && jsonBody(data)) })
    if (response.status === 204) return
    const result = await response.json()
    if (!response.ok) throw new Error(result.message || 'Could not update collections.')
    return result
  }

  function button(label, action, accessibilityLabel = label) {
    const control = document.createElement('button')
    control.className = 'btn btn-ghost btn-small'
    control.type = 'button'
    control.textContent = label
    control.setAttribute('aria-label', accessibilityLabel)
    control.onclick = action
    return control
  }

  function row(collection, containsBook) {
    const item = document.createElement('li')
    const link = document.createElement('a')
    const actions = document.createElement('div')
    const count = document.createElement('small')
    link.href = '#/collection/' + collection.id
    link.textContent = collection.name
    link.onclick = () => dialog.close()
    count.textContent = collection.public ? 'Shared' : 'Private'
    item.append(link, count, actions)
    actions.className = 'dialog-actions'
    if (book && collection.isOwner) {
      const label = containsBook ? 'Remove book' : 'Add book'
      actions.append(button(label, () => change(
        () => call('/' + collection.id + '/books/' + book.id, containsBook ? 'DELETE' : 'PUT', containsBook ? undefined : {}),
        containsBook ? 'Book removed from the collection.' : 'Book added to the collection.',
      ), label + (containsBook ? ' from ' : ' to ') + collection.name))
    }
    if (collection.isOwner && !collection.syncToKobo && collection.name !== 'Kobo') {
      actions.append(button('Edit', () => edit(collection), 'Edit ' + collection.name))
    }
    return item
  }

  async function showList(message = '') {
    const current = request
    choices.hidden = false
    form.hidden = true
    status.textContent = 'Loading collections…'
    try {
      const [items, assigned] = await Promise.all([call(), book ? call('?bookIds=' + book.id) : []])
      if (current.signal.aborted) return
      const memberships = new Set(assigned.map(({ id }) => id))
      list.replaceChildren(...items.map((item) => row(item, memberships.has(item.id))))
      status.textContent = message || (items.length ? '' : 'Create a collection to group your books.')
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error.message
    }
  }

  function edit(collection) {
    selected = collection
    form.reset()
    choices.hidden = true
    form.hidden = false
    name.value = collection?.name ?? ''
    share.checked = !!collection?.public
    $('#collection-public-control').hidden = !admin
    $('#collection-form-title').textContent = collection ? 'Edit collection' : 'New collection'
    $('#collection-delete').hidden = !collection
    $('#collection-delete').open = false
    remove.disabled = true
    status.textContent = ''
    name.focus()
  }

  async function change(operation, message) {
    if (busy) return
    busy = true
    const current = request
    const buttons = [...dialog.querySelectorAll('button')].filter((control) => !control.closest('form[method="dialog"]'))
    buttons.forEach((control) => { control.disabled = true })
    status.textContent = 'Saving…'
    try {
      await operation()
      if (!current.signal.aborted) await showList(message)
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error.message
    } finally {
      if (current === request) {
        busy = false
        buttons.forEach((control) => { control.disabled = false })
        remove.disabled = confirm.value !== selected?.name
      }
    }
  }

  function open(target) {
    request?.abort()
    request = new AbortController()
    busy = false
    book = target
    selected = undefined
    list.replaceChildren()
    $('#drawer').close()
    dialog.showModal()
    showList()
  }

  $('#collections-open').onclick = () => open()
  $('#collection-new').onclick = () => edit()
  $('#collection-back').onclick = () => showList()
  confirm.oninput = () => { remove.disabled = busy || confirm.value !== selected?.name }
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    request?.abort()
    busy = false
    for (const control of form.querySelectorAll('button')) control.disabled = false
    $('#collection-new').disabled = false
  })
  form.onsubmit = (event) => {
    event.preventDefault()
    const selectedId = selected?.id
    change(() => call(selectedId ? '/' + selectedId : '', selectedId ? 'PATCH' : 'POST', {
      name: name.value, ...(admin && { public: share.checked }),
    }), 'Collection saved.')
  }
  remove.onclick = () => change(() => call('/' + selected.id, 'DELETE'), 'Collection removed.')

  return {
    setAdmin(value) { admin = value },
    showBook(target) { $('#collections-book').onclick = () => open(target) },
    close() { dialog.close() },
  }
}
