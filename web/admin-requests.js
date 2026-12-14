import { adminAcquisition } from './acquisition.js'

export function adminRequests({ $, call }) {
  const list = $('#admin-requests-list')
  const reload = $('#admin-requests-reload')
  const status = $('#admin-plugin-requests-status')
  const base = '/enve/admin/requests'
  let scope, busy
  const acquisition = adminAcquisition({ $, call })

  function row(request) {
    const item = document.createElement('li')
    const body = document.createElement('div')
    const title = document.createElement('strong')
    const detail = document.createElement('p')
    const actions = document.createElement('div')
    actions.className = 'dialog-actions'
    title.textContent = request.title
    detail.textContent = [request.provider.name, request.authors.join(', '),
      request.requester && 'Account ' + request.requester].filter(Boolean).join(' · ')
    for (const [decision, label, style] of [
      ['approve', 'Approve request', 'primary'],
      ['reject', 'Decline request', 'ghost'],
    ]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'btn btn-' + style
      button.textContent = label
      button.onclick = () => {
        if (busy || (decision === 'approve' && !window.confirm(`Send the request for ${request.title} to ${request.provider.name}?`))) return
        run(async (current) => {
          const updated = await call(base + '/' + request.id + '/review', 'POST', { decision })
          if (current.aborted) return
          await load(current, updated.request.message + '.')
        })
      }
      actions.append(button)
    }
    body.append(title, detail)
    item.append(body, actions)
    return item
  }

  async function load(current, message = '') {
    const result = await call(base)
    if (current.aborted) return
    list.replaceChildren(...result.requests.map(row))
    status.textContent = message || (list.children.length ? '' : 'No plugin requests awaiting approval.')
  }

  async function run(action) {
    if (busy) return
    const current = scope
    busy = reload.disabled = true
    status.textContent = 'Checking book requests…'
    try {
      await action(current)
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    } finally {
      if (!current.aborted) busy = reload.disabled = false
    }
  }

  function refresh(current) {
    return Promise.all([load(current), acquisition.show(current)])
  }
  reload.onclick = () => run(refresh)
  return {
    show(current) {
      scope = current
      busy = false
      list.replaceChildren()
      run(refresh)
    },
    clear() { status.textContent = ''; list.replaceChildren(); acquisition.clear() },
  }
}
