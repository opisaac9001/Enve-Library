const BASE = '/auth/oidc/connection'
const UNAVAILABLE = 'Single sign-on is unavailable right now. Try again in a moment.'
const FAILED = 'Single sign-on did not finish, so nothing was linked. You can try again.'
const EXPIRED = 'That sign-in expired or was already handled. Nothing was linked.'

const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const button = (textContent, kind, onclick) =>
  el('button', { type: onclick ? 'button' : 'submit', className: 'btn ' + kind, textContent, onclick })

export function signInConnection({ $, api, jsonBody, signedOut }) {
  const dialog = $('#sso-connection')
  dialog.innerHTML = `<div class="sso-head"><h2 tabindex="-1"></h2>
    <form method="dialog"><button class="btn btn-ghost">Close</button></form></div>
    <p class="sso-error" role="alert"></p><p class="sso-status" role="status"></p><fieldset class="sso-body"></fieldset>`
  const [heading, error, status, body] = ['h2', '.sso-error', '.sso-status', '.sso-body'].map((s) => $(s, dialog))
  let controller
  let username
  let reviewing = false
  let busy = false

  const setBusy = (value) => {
    busy = value
    body.disabled = value
    dialog.setAttribute('aria-busy', value)
  }

  const facts = (rows) => el('dl', { className: 'sso-facts' }, ...rows.flatMap(([term, value]) =>
    [el('dt', { textContent: term }), el('dd', { textContent: value, translate: false })]))

  function passwordForm(label, kind, submit) {
    const input = el('input', { type: 'password', id: 'sso-password', autocomplete: 'current-password', required: true })
    const form = el('form', { className: 'sso-form' },
      el('input', { type: 'text', autocomplete: 'username', value: username, readOnly: true, hidden: true }),
      el('label', { htmlFor: 'sso-password', textContent: 'Current Enve password' }), input,
      el('div', { className: 'dialog-actions' }, button(label, kind)))
    form.onsubmit = (event) => {
      event.preventDefault()
      const password = input.value
      input.value = ''
      submit(password)
    }
    return form
  }

  async function run(path, payload, done) {
    if (busy) return
    const { signal } = controller
    if (payload) error.textContent = status.textContent = ''
    setBusy(true)
    try {
      const response = await api(BASE + path, payload ? { method: 'POST', signal, ...jsonBody(payload) } : { signal })
      const data = response.status === 204 ? null : await response.json().catch(() => null)
      if (signal.aborted) return
      if (!response.ok) {
        throw Object.assign(new Error([400, 403, 409].includes(response.status) && data?.message || UNAVAILABLE), { status: response.status })
      }
      setBusy(false)
      done(data)
    } catch (cause) {
      if (signal.aborted) return
      setBusy(false)
      error.textContent = cause.status ? cause.message : UNAVAILABLE
      status.textContent = ''
      if (!payload) body.replaceChildren(button('Try again', 'btn-ghost', load))
      focus()
      if (payload && cause.status === 409) run('', null, show)
    }
  }

  const focus = () => (body.querySelector('#sso-password') ?? heading).focus()

  function load() {
    error.textContent = ''
    status.textContent = 'Loading…'
    body.replaceChildren()
    run('', null, show)
  }

  function show(view) {
    status.textContent = ''
    if (reviewing && !view.pending) error.textContent = EXPIRED
    reviewing = false
    if (view.pending) {
      const { label, revision } = view.pending
      heading.textContent = 'Review account'
      body.replaceChildren(
        el('p', { textContent: 'Check that both accounts are yours before linking them.' }),
        facts([['Provider account', label], ['Identity provider', view.issuer], ['Enve account', username]]),
        el('p', { className: 'sso-hint', textContent: 'You’ll be able to sign in to Enve Library with this provider account.' }),
        el('div', { className: 'dialog-actions' },
          button('Cancel', 'btn-ghost', () => run('/cancel', { revision }, (next) => {
            show(next)
            status.textContent = 'Link cancelled. Nothing changed.'
          })),
          button('Link account', 'btn-primary', () => run('/confirm', { revision }, (next) => {
            show(next)
            status.textContent = 'Account linked.'
          }))))
    } else if (view.linked) {
      heading.textContent = view.providerChanged ? 'Provider changed' : 'Single sign-on connected'
      if (view.providerChanged) status.textContent = 'Your library changed providers. Disconnect the old account before linking a new one.'
      body.replaceChildren(
        facts([['Provider account', view.label ?? 'Linked account'], ['Identity provider', view.issuer], ['Enve account', username]]),
        el('p', { className: 'sso-hint', textContent: 'Disconnecting signs you out on every device. Afterwards, sign in with your Enve username and password.' }),
        passwordForm('Disconnect', 'sso-danger', (password) => run('/remove', { password, revision: view.revision }, () => {
          clear()
          signedOut()
        })))
    } else {
      heading.textContent = 'Connect single sign-on'
      body.replaceChildren(
        facts([['Identity provider', view.issuer], ['Enve account', username]]),
        el('p', { className: 'sso-hint', textContent: 'Confirm your password to continue to your identity provider. You will review the account before anything is linked.' }),
        passwordForm('Continue to provider', 'btn-primary', (password) => run('/start', { password, revision: view.revision }, ({ authorizationUrl }) => {
          const target = new URL(authorizationUrl)
          if (target.protocol !== 'https:') throw new Error(UNAVAILABLE)
          setBusy(true)
          status.textContent = 'Opening your identity provider…'
          location.assign(target.href)
        })))
    }
    focus()
  }

  function reset() {
    controller?.abort()
    reviewing = false
    username = undefined
    setBusy(false)
    error.textContent = status.textContent = ''
    body.replaceChildren()
  }

  function clear() {
    reset()
    dialog.close()
  }

  dialog.addEventListener('close', () => {
    if (!dialog.open) reset()
  })

  return {
    open(name, reason) {
      reset()
      controller = new AbortController()
      username = name
      reviewing = reason === 'sso-review'
      heading.textContent = 'Single sign-on'
      if (!dialog.open) dialog.showModal()
      load()
      if (reason === 'sso-link-failed') error.textContent = FAILED
    },
    clear,
  }
}
