const MAX_FIELDS = 20
const NAME_MAX = 64
const VALUE_MAX = 500
let instances = 0

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

const clean = (text) => text.replace(/[\r\n\t]+/g, ' ').trim()

function problem(status) {
  switch (status) {
    case 403:
      return 'Your account can no longer edit custom fields for this book.'
    case 400:
    case 413:
    case 422:
      return 'The library rejected these fields. Check names and values, then try again.'
    default:
      return 'Could not reach the library. Your edits are still here. Try again.'
  }
}

export function customFields({ apiJson, jsonBody, state }) {
  const section = document.getElementById('book-custom-fields')
  const uid = `custom-fields-${++instances}`
  const heading = el('h3', { id: `${uid}-label`, className: 'section-label', textContent: 'Custom fields' })
  const status = el('p', { id: `${uid}-status`, className: 'custom-fields-status' })
  status.setAttribute('role', 'status')
  const body = el('div', { className: 'custom-fields-body' })
  let session = null

  const live = (s) => s === session && s.account === state.user && !s.controller.signal.aborted
  const path = (s) => `/books/${encodeURIComponent(s.bookId)}/custom-fields`
  const button = (text, onclick, className = 'btn btn-ghost btn-small') => el('button', { type: 'button', className, textContent: text, onclick })

  function say(text, error = false) {
    status.textContent = text
    status.classList.toggle('is-error', error)
  }

  function hide() {
    section.hidden = true
    section.replaceChildren()
  }

  function reveal() {
    if (!section.contains(body)) section.replaceChildren(heading, body, status)
    section.hidden = false
  }

  async function load(s) {
    try {
      const data = await apiJson(path(s), { signal: s.controller.signal })
      return live(s) ? data : null
    } catch (error) {
      if (!live(s)) return null
      if (error.status === 403 || error.status === 404) hide()
      else if (s.data) say('Could not reload custom fields. Try again.', true)
      else {
        reveal()
        const retry = button('Retry', async () => {
          say('Loading…')
          retry.disabled = true
          const data = await load(s)
          if (!data) return
          s.data = data
          say('')
          renderView(s).focus()
        })
        body.replaceChildren(el('p', { className: 'custom-fields-empty', textContent: 'Could not load custom fields.' }), retry)
        say('')
      }
      return null
    }
  }

  function renderView(s) {
    const { fields, canEdit } = s.data
    if (!fields.length && !canEdit) {
      hide()
      return heading
    }
    reveal()
    const edit = canEdit && button(fields.length ? 'Edit fields' : 'Add fields', () => renderEditor(s))
    body.replaceChildren(
      fields.length
        ? el('dl', { className: 'custom-fields-list' }, ...fields.map(({ name, value }) =>
          el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }))))
        : el('p', { className: 'custom-fields-empty', textContent: 'No custom fields yet.' }),
      ...(edit ? [edit] : []),
    )
    return edit || heading
  }

  function renderEditor(s) {
    say('')
    const rows = el('ol', { className: 'custom-fields-rows' })
    const count = el('p', { className: 'custom-fields-hint' })
    const add = button('Add field', () => {
      const item = row()
      rows.append(item)
      sync()
      item.querySelector('input').focus()
    })
    const save = el('button', { type: 'submit', className: 'btn btn-primary btn-small', textContent: 'Save' })
    const reload = button('Reload', async () => {
      say('Loading the latest fields…')
      form.inert = true
      const data = await load(s)
      form.inert = false
      if (!data) return
      s.data = data
      renderView(s).focus()
      say('Showing the latest fields. Make your changes again if they’re still needed.')
    }, 'btn btn-primary btn-small')
    reload.hidden = true
    const cancel = button('Cancel', () => leave(s))
    const form = el('form', { className: 'custom-fields-form', noValidate: true },
      el('p', { className: 'custom-fields-hint', textContent: 'Shared with everyone who can open this book. Search by field in Tags & filters → Custom.' }),
      rows, count,
      el('div', { className: 'custom-fields-actions' }, add, save, reload, cancel))

    function sync() {
      const items = [...rows.children]
      items.forEach((item, index) => {
        for (const prefix of item.querySelectorAll('.visually-hidden')) prefix.textContent = `Field ${index + 1} `
        item.querySelector('.custom-field-remove').setAttribute('aria-label', `Remove field ${index + 1}`)
      })
      add.disabled = items.length >= MAX_FIELDS
      count.textContent = `${items.length} of ${MAX_FIELDS} fields`
    }

    function row({ name = '', value = '' } = {}) {
      const input = (text, maxLength, className) => {
        const node = el('input', { type: 'text', maxLength, autocomplete: 'off', spellcheck: false, value: text, className })
        node.oninput = clearInvalid
        return node
      }
      const caption = (text, node) => el('label', {}, el('span', {}, el('span', { className: 'visually-hidden' }), text), node)
      const remove = button('Remove', () => {
        const next = item.nextElementSibling ?? item.previousElementSibling
        const target = next?.querySelector('input') ?? add
        clearInvalid()
        item.remove()
        sync()
        target.focus()
      }, 'btn btn-ghost btn-small custom-field-remove')
      const item = el('li', { className: 'custom-field-row' },
        caption('Name', input(name, NAME_MAX, 'custom-field-name')),
        caption('Value', input(value, VALUE_MAX, 'custom-field-value')),
        remove)
      return item
    }

    function clearInvalid() {
      const input = rows.querySelector('[aria-invalid]')
      if (!input) return
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-describedby')
      say('')
    }

    function invalid(input, message) {
      clearInvalid()
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-describedby', status.id)
      say(message, true)
      input.focus()
    }

    form.onkeydown = (event) => {
      if (event.key !== 'Escape' || form.inert) return
      event.preventDefault()
      leave(s)
    }

    form.onsubmit = async (event) => {
      event.preventDefault()
      if (form.inert || !reload.hidden) return
      const fields = []
      const seen = new Set()
      for (const item of rows.children) {
        const [nameInput, valueInput] = item.querySelectorAll('input')
        const name = clean(nameInput.value)
        const value = clean(valueInput.value)
        if (!name && !value) continue
        if (!name) return invalid(nameInput, 'Enter a name for each field, or remove it.')
        if (!value) return invalid(valueInput, `Enter a value for “${name}”, or remove the field.`)
        const key = name.normalize('NFKC').toLowerCase()
        if (seen.has(key)) return invalid(nameInput, `“${name}” is used more than once. Names must be unique.`)
        seen.add(key)
        fields.push({ name, value })
      }
      form.inert = true
      form.setAttribute('aria-busy', 'true')
      save.textContent = 'Saving…'
      say('Saving…')
      try {
        s.data = await apiJson(path(s), { method: 'PUT', ...jsonBody({ revision: s.data.revision, fields }), signal: s.controller.signal })
        if (!live(s)) return
        renderView(s).focus()
        say(fields.length ? 'Custom fields saved.' : 'Custom fields cleared.')
      } catch (error) {
        if (!live(s)) return
        if (error.status === 404) return hide()
        if (error.status === 409) {
          save.hidden = true
          reload.hidden = false
          rows.inert = true
          add.disabled = true
          return say('These fields were changed in another session. Reload to see the latest version. Your unsaved edits will be discarded.', true)
        }
        say(problem(error.status), true)
        if (error.status !== 403) return
        const data = await load(s)
        if (!data || data.canEdit) return
        s.data = data
        renderView(s).focus()
        say(problem(403), true)
      } finally {
        if (live(s)) {
          form.inert = false
          if (!reload.hidden) reload.focus()
          form.removeAttribute('aria-busy')
          save.textContent = 'Save'
        }
      }
    }

    const initial = s.data.fields.length ? s.data.fields : [{}]
    rows.append(...initial.map(row))
    sync()
    body.replaceChildren(form)
    rows.querySelector('input').focus()
  }

  function leave(s) {
    say('')
    renderView(s).focus()
  }

  async function show(book) {
    close()
    const s = { bookId: book.id, account: state.user, controller: new AbortController(), data: null }
    session = s
    section.setAttribute('aria-labelledby', heading.id)
    const data = await load(s)
    if (!data) return
    s.data = data
    renderView(s)
  }

  function close() {
    session?.controller.abort()
    session = null
    say('')
    body.replaceChildren()
    hide()
  }

  return { show, close }
}
