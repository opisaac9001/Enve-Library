function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties)
  node.append(...children)
  return node
}

const textOps = ['is', 'is_not', 'contains', 'not_contains']
const textField = label => ({ label, kind: 'text', ops: textOps })
const queryFields = {
  title: { label: 'Title', kind: 'text', ops: [...textOps, 'begins_with', 'ends_with'] },
  author: textField('Author'), narrator: textField('Narrator'), series: textField('Series'),
  genre: textField('Genre'), tag: textField('Tag'),
  language: { label: 'Language', kind: 'text', ops: ['is', 'is_not'] },
  year: { label: 'Year', kind: 'year', ops: ['is', 'is_not', 'gt', 'gte', 'lt', 'lte', 'between'] },
  type: { label: 'Format', kind: 'type', ops: ['is', 'is_not'] },
  watched: { label: 'Finished', kind: 'flag', ops: ['is', 'is_not'] },
  in_progress: { label: 'In progress', kind: 'flag', ops: ['is', 'is_not'] },
}
const fieldAliases = { genres: 'genre', authors: 'author', narrators: 'narrator', tags: 'tag', languages: 'language',
  original_language: 'language', sort_title: 'title' }
const opNames = { is: 'is', is_not: 'is not', contains: 'contains', not_contains: 'does not contain',
  begins_with: 'starts with', ends_with: 'ends with', gt: 'after', gte: 'in or after', lt: 'before',
  lte: 'in or before', between: 'between' }
const scopes = { '': 'Books and audiobooks', ebook: 'Ebooks', audiobook: 'Audiobooks' }
const typeNames = { ebook: 'Ebook', audiobook: 'Audiobook' }
const matchNames = { all: 'All', any: 'Any' }
const maxGroups = 20
const maxRules = 50
const maxValues = 50

const listOf = value => Array.isArray(value) ? value : [value]
const singleLine = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim()
const canonical = field => typeof field === 'string' && Object.hasOwn(fieldAliases, field) ? fieldAliases[field] : field
function describeRule(rule) {
  const spec = queryFields[canonical(rule.field)]
  if (spec.kind === 'flag') return rule.value === (rule.op === 'is') ? spec.label : 'Not ' + spec.label.toLowerCase()
  const values = listOf(rule.value)
  if (spec.kind === 'type') return spec.label + ' ' + opNames[rule.op] + ' ' + values.map(value => typeNames[value]).join(' or ')
  if (rule.op === 'between') return spec.label + ' ' + values[0] + '–' + values[1]
  const shown = spec.kind === 'text' ? values.map(value => '“' + value + '”') : values
  return spec.label + ' ' + opNames[rule.op] + ' ' + shown.join(', ')
}

export function describeQuery(definition) {
  const scope = definition?.media_scope ?? ''
  const scopeName = Object.hasOwn(scopes, scope) ? scopes[scope] : String(scope)
  const groups = (Array.isArray(definition?.groups) ? definition.groups : []).filter(group => group?.rules?.length)
  const parts = groups.map(group => {
    const text = group.rules.map(describeRule).join(group.match === 'any' ? ' or ' : ' and ')
    return groups.length > 1 && group.rules.length > 1 ? '(' + text + ')' : text
  })
  const body = parts.join(definition?.match === 'any' ? ' or ' : ' and ')
  return [scopeName, body, definition.library_ids?.length && 'Libraries ' + definition.library_ids.join(', '),
    definition.limit && 'First ' + definition.limit].filter(Boolean).join(' · ')
}

function button(text, onclick, label) {
  const node = element('button', { type: 'button', className: 'btn btn-ghost btn-small', textContent: text, onclick })
  if (label) node.setAttribute('aria-label', label)
  return node
}

function select(label, options, value) {
  const node = element('select')
  node.setAttribute('aria-label', label)
  for (const [key, name] of options) node.add(new Option(name, key))
  node.value = value
  return node
}

function defaultValue(kind) {
  return { flag: true, type: 'ebook', year: '', text: '' }[kind]
}

export function editQuery(shelf, { apiJson, jsonBody, toast, onSaved }) {
  if (document.querySelector('dialog.query-dialog[open]')) return
  const original = shelf.rules.queryDefinition
  const hadGroups = Object.hasOwn(original, 'groups')
  const draft = structuredClone(original)
  if (!Array.isArray(draft.groups)) draft.groups = []
  const snapshot = JSON.stringify(draft)
  const dirty = () => JSON.stringify(draft) !== snapshot || name.value !== (shelf.name ?? '')

  const heading = element('h2', { textContent: shelf.id ? 'Edit shelf rules' : 'New smart shelf', id: 'query-dialog-title' })
  const name = element('input', { type: 'text', value: shelf.name ?? '', maxLength: 100, required: true })
  const summary = element('p', { className: 'scope-rule-summary' })
  const status = element('div', { className: 'scope-feedback', id: 'query-dialog-status' })
  status.setAttribute('role', 'status')
  const body = element('div', { className: 'query-groups' })

  const scopeOptions = Object.entries(scopes)
  const scopeValue = draft.media_scope ?? ''
  if (!Object.hasOwn(scopes, scopeValue)) scopeOptions.push([String(scopeValue), String(scopeValue)])
  const scope = select('Show', scopeOptions, String(scopeValue))
  scope.onchange = () => {
    if (scope.value === '' && !Object.hasOwn(original, 'media_scope')) delete draft.media_scope
    else draft.media_scope = scope.value
    changed()
  }

  const sort = select('Sort by', Object.entries({ added_at: 'Date added', title: 'Title', year: 'Year', author: 'Author' }),
    ({ recently_added: 'added_at', sort_title: 'title' })[draft.sort?.field] ?? draft.sort?.field ?? 'added_at')
  const direction = select('Sort direction', [['asc', 'Ascending'], ['desc', 'Descending']],
    draft.sort?.order || (draft.sort?.field && draft.sort.field !== 'recently_added' ? 'asc' : 'desc'))
  sort.onchange = direction.onchange = () => {
    draft.sort = { field: sort.value, order: direction.value }
    changed()
  }
  const limit = element('input', { type: 'number', min: 1, max: 1000000, placeholder: 'All matches', value: draft.limit ?? '' })
  limit.oninput = () => {
    if (limit.value) draft.limit = Number(limit.value)
    else delete draft.limit
    changed()
  }
  const topMatch = select('Groups must match', [['all', 'All groups'], ['any', 'Any group']], draft.match === 'any' ? 'any' : 'all')
  topMatch.onchange = () => {
    draft.match = topMatch.value
    changed()
  }
  const topMatchRow = element('label', {}, 'Books must match ', topMatch)

  const ruleCount = () => draft.groups.reduce((total, group) => total + group.rules.length, 0)
  const newRule = () => ({ field: 'genre', op: 'contains', value: '' })

  const addGroup = button('Add group', () => {
    draft.groups.push({ match: 'all', rules: [newRule()] })
    render(draft.groups.length - 1 + '-0-field')
  })

  let previewRequest = 0
  function changed() {
    previewRequest++
    summary.textContent = describeQuery(draft)
    status.textContent = ''
  }

  function input(label, value, focus, set, year) {
    const node = element('input', {
      type: 'text', value: String(value ?? ''), autocomplete: 'off', spellcheck: false,
      maxLength: year ? 4 : 256, ...(year && { inputMode: 'numeric', placeholder: 'Year' }),
    })
    node.setAttribute('aria-label', label)
    node.dataset.focus = focus
    node.oninput = () => {
      node.removeAttribute('aria-invalid')
      set(node.value)
      changed()
    }
    return node
  }

  function valueControls(rule, spec, key, label) {
    if (spec.kind === 'flag') {
      const node = select(label + ' value', [['true', 'Yes'], ['false', 'No']], String(rule.value))
      node.dataset.focus = key + '-v0'
      node.onchange = () => {
        rule.value = node.value === 'true'
        changed()
      }
      return [node]
    }
    if (spec.kind === 'type') {
      const chosen = new Set(listOf(rule.value))
      const kinds = Object.keys(typeNames)
      const boxes = kinds.map((kind, index) => {
        const box = element('input', { type: 'checkbox', checked: chosen.has(kind) })
        box.dataset.focus = key + '-v' + index
        return box
      })
      for (const box of boxes) box.onchange = () => {
        const picked = kinds.filter((_, index) => boxes[index].checked)
        if (!picked.length) {
          box.checked = true
          status.textContent = 'Keep at least one format.'
          return
        }
        rule.value = Array.isArray(rule.value) || picked.length > 1 ? picked : picked[0]
        changed()
      }
      const group = element('span', { className: 'query-values' },
        ...kinds.map((kind, index) => element('label', {}, boxes[index], ' ' + typeNames[kind])))
      group.setAttribute('role', 'group')
      group.setAttribute('aria-label', label + ' formats')
      return [group]
    }
    const year = spec.kind === 'year'
    if (rule.op === 'between')
      return ['from', 'to'].map((bound, index) =>
        input(label + ' ' + bound, rule.value[index], key + '-v' + index, next => { rule.value[index] = next }, true))
    const values = listOf(rule.value)
    if (year && !['is', 'is_not'].includes(rule.op))
      return [input(label + ' value', rule.value, key + '-v0', next => { rule.value = next }, true)]
    const nodes = values.map((value, index) => {
      const field = input(label + ' value' + (values.length > 1 ? ' ' + (index + 1) : ''), value, key + '-v' + index,
        next => { if (Array.isArray(rule.value)) rule.value[index] = next; else rule.value = next }, year)
      if (values.length < 2) return field
      return element('span', { className: 'query-value' }, field, button('×', () => {
        rule.value.splice(index, 1)
        render(key + '-v' + Math.min(index, rule.value.length - 1))
      }, 'Remove value ' + (index + 1) + ' from ' + label))
    })
    const add = button('Add value', () => {
      rule.value = [...listOf(rule.value), '']
      render(key + '-v' + values.length)
    }, 'Add another value to ' + label)
    add.disabled = values.length >= maxValues
    return [...nodes, add]
  }

  function ruleNode(group, rule, gi, ri) {
    const key = gi + '-' + ri
    const label = 'Group ' + (gi + 1) + ' rule ' + (ri + 1)
    const remove = button('Remove', () => {
      group.rules.splice(ri, 1)
      render(group.rules.length ? gi + '-' + Math.min(ri, group.rules.length - 1) + '-field' : gi + '-add')
    }, 'Remove ' + label)
    const spec = queryFields[canonical(rule.field)]
    const field = select(label + ' field', Object.entries(queryFields).map(([name, { label }]) => [name, label]), canonical(rule.field))
    field.dataset.focus = key + '-field'
    field.onchange = () => {
      const next = queryFields[field.value]
      rule.field = field.value
      if (!next.ops.includes(rule.op)) rule.op = next.ops[0]
      if (next.kind !== spec.kind) rule.value = defaultValue(next.kind)
      render(key + '-field')
    }
    const op = select(label + ' condition', spec.ops.map(name => [name, opNames[name]]), rule.op)
    op.dataset.focus = key + '-op'
    op.onchange = () => {
      const was = rule.op
      rule.op = op.value
      if (spec.kind === 'year') {
        const values = listOf(rule.value)
        if (rule.op === 'between') rule.value = [values[0] ?? '', values.at(-1) ?? '']
        else if (was === 'between' || !['is', 'is_not'].includes(rule.op)) rule.value = values[0] ?? ''
      }
      render(key + '-op')
    }
    return element('li', { className: 'query-rule' }, field, op, ...valueControls(rule, spec, key, label), remove)
  }

  function groupNode(group, gi) {
    const name = 'Group ' + (gi + 1)
    const remove = button('Remove group', () => {
      draft.groups.splice(gi, 1)
      render(draft.groups.length ? Math.min(gi, draft.groups.length - 1) + '-match' : null)
    }, 'Remove ' + name.toLowerCase())
    remove.dataset.focus = gi + '-remove'
    const match = select(name + ' matches', Object.entries(matchNames).map(([key, label]) => [key, label + ' of these rules']),
      group.match === 'any' ? 'any' : 'all')
    match.dataset.focus = gi + '-match'
    match.onchange = () => {
      group.match = match.value
      changed()
    }
    const add = button('Add rule', () => {
      group.rules.push(newRule())
      render(gi + '-' + (group.rules.length - 1) + '-field')
    }, 'Add rule to ' + name.toLowerCase())
    add.dataset.focus = gi + '-add'
    add.disabled = ruleCount() >= maxRules
    return element('fieldset', { className: 'query-group' },
      element('legend', { textContent: name }),
      element('label', {}, 'Match ', match),
      group.rules.length
        ? element('ul', { className: 'query-rules' }, ...group.rules.map((rule, ri) => ruleNode(group, rule, gi, ri)))
        : element('p', { className: 'scope-feedback', textContent: 'Add a rule to include this group.' }),
      element('div', { className: 'range-actions' }, add, remove))
  }

  function render(focus) {
    body.replaceChildren(...draft.groups.map(groupNode))
    if (!draft.groups.length) body.append(element('p', { textContent: 'No groups. This shelf shows every book in its scope.' }))
    topMatchRow.hidden = draft.groups.length < 2 && draft.match !== 'any'
    addGroup.disabled = draft.groups.length >= maxGroups || ruleCount() >= maxRules
    changed()
    if (focus !== undefined) (focus !== null && body.querySelector(`[data-focus="${focus}"]`) || addGroup).focus()
  }

  function fail(key, message) {
    const node = key && body.querySelector(`[data-focus="${key}"]`)
    if (node) {
      node.setAttribute('aria-invalid', 'true')
      node.setAttribute('aria-describedby', status.id)
    }
    status.textContent = message
    ;(node || addGroup).focus()
    return null
  }

  function finish() {
    for (const node of body.querySelectorAll('[aria-invalid]')) node.removeAttribute('aria-invalid')
    if (draft.groups.length > maxGroups) return fail(null, 'Use up to ' + maxGroups + ' groups.')
    if (ruleCount() > maxRules) return fail(null, 'Use up to ' + maxRules + ' rules across all groups.')
    const next = structuredClone(draft)
    for (const [gi, group] of next.groups.entries()) {
      for (const [ri, rule] of group.rules.entries()) {
        const spec = queryFields[canonical(rule.field)]
        const key = gi + '-' + ri
        if (spec?.kind === 'text') {
          const values = listOf(rule.value).map(singleLine)
          const bad = values.findIndex(value => !value)
          if (bad >= 0) return fail(key + '-v' + bad, 'Enter a value for ' + spec.label.toLowerCase() + '.')
          rule.value = Array.isArray(rule.value) ? values : values[0]
        } else if (spec?.kind === 'year') {
          const values = listOf(rule.value).map(value => String(value).trim())
          const bad = values.findIndex(value => !/^\d{1,4}$/.test(value))
          if (bad >= 0) return fail(key + '-v' + bad, 'Enter a year from 0 to 9999.')
          const years = values.map(Number)
          if (rule.op === 'between' && years[0] > years[1]) return fail(key + '-v0', 'The first year must not be after the second.')
          rule.value = Array.isArray(rule.value) ? years : years[0]
        }
      }
    }
    if (!hadGroups && !next.groups.length) delete next.groups
    return next
  }

  const cancel = element('button', { type: 'button', className: 'btn btn-ghost', textContent: 'Cancel' })
  const submit = element('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Save rules' })
  const libraries = element('details', {}, element('summary', { textContent: 'Choose libraries' }))
  apiJson('/libraries').then(rows => {
    const selected = new Set((draft.library_ids ?? []).map(String))
    const choices = new Map()
    for (const row of rows) {
      for (const [prefix, label] of [['', ''], ['ebooks-', ' · Ebooks'], ['audiobooks-', ' · Audiobooks']]) {
        const id = prefix + row.id
        if (!prefix || selected.has(id)) choices.set(id, row.name + label)
      }
    }
    for (const id of selected) if (!choices.has(id)) choices.set(id, 'Unavailable library ' + id)
    libraries.append(element('p', { textContent: 'Leave all unchecked for every library you can access.' }))
    for (const [id, label] of choices) {
      const box = element('input', { type: 'checkbox', checked: selected.has(id) })
      box.onchange = () => {
        if (box.checked) selected.add(id)
        else selected.delete(id)
        draft.library_ids = [...selected]
        changed()
      }
      libraries.append(element('label', {}, box, ' ' + label))
    }
  }).catch(() => libraries.append('Could not load libraries. Saved choices will be kept.'))

  const preview = button('Preview matches', async () => {
    if (!limit.reportValidity()) return
    const queryDefinition = finish()
    if (!queryDefinition) return
    const request = ++previewRequest
    status.textContent = 'Checking matches…'
    try {
      const result = await apiJson('/books/query', {
        method: 'POST', ...jsonBody({ queryDefinition, pagination: { page: 0, size: 5 } }),
      })
      if (request !== previewRequest) return
      const titles = result.items.map(book => element('li', { textContent: book.title }))
      status.replaceChildren(result.total === 1 ? '1 match' : result.total + ' matches', element('ol', {}, ...titles))
    } catch {
      if (request === previewRequest) status.textContent = 'Could not preview these rules.'
    }
  })
  const form = element('form', { noValidate: true },
    heading,
    element('label', {}, 'Shelf name', name),
    summary,
    element('label', {}, 'Show ', scope),
    libraries,
    element('div', { className: 'query-order' }, element('label', {}, 'Sort by ', sort),
      element('label', {}, 'Order ', direction), element('label', {}, 'Limit ', limit)),
    topMatchRow,
    body,
    element('div', { className: 'range-actions' }, addGroup),
    preview,
    status,
    cancel,
    submit)

  const dialog = element('dialog', { className: 'scope-dialog query-dialog' }, form)
  dialog.setAttribute('aria-labelledby', heading.id)
  const leave = () => !dirty() || confirm('Discard changes to these rules?')
  dialog.oncancel = event => {
    if (submit.disabled || !leave()) event.preventDefault()
  }
  cancel.onclick = () => {
    if (leave()) dialog.close()
  }
  dialog.onclose = () => dialog.remove()

  form.onsubmit = async event => {
    event.preventDefault()
    if (!limit.reportValidity()) return
    if (!name.value.trim()) {
      name.focus()
      status.textContent = 'Enter a shelf name.'
      return
    }
    const next = finish()
    if (!next) return
    previewRequest++
    submit.disabled = cancel.disabled = preview.disabled = true
    status.textContent = 'Saving…'
    try {
      const result = await apiJson('/smart-scopes' + (shelf.id ? '/' + shelf.id : ''), {
        method: shelf.id ? 'PATCH' : 'POST',
        ...jsonBody({ name: name.value, revision: shelf.revision, rules: { ...shelf.rules, queryDefinition: next } }),
      })
      dialog.close()
      toast?.('Shelf rules saved.')
      onSaved?.(result)
    } catch (error) {
      status.textContent = error?.status === 409
        ? 'This shelf changed elsewhere. Close and reopen it to edit the latest rules.'
        : 'Could not save the rules. Please try again.'
    } finally {
      submit.disabled = cancel.disabled = preview.disabled = false
    }
  }

  document.body.append(dialog)
  render()
  dialog.showModal()
  name.focus()
  return dialog
}
