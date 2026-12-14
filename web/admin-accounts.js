const labels = {
  canDownload: 'Download books', canUpload: 'Upload books', canEditMetadata: 'Edit catalog metadata',
  canBulkEditMetadata: 'Edit metadata in bulk',
  canDeleteBook: 'Delete books', canManageLibrary: 'Manage library scans', canAccessBookdrop: 'Use BookDrop',
  canAccessTaskManager: 'Manage scheduled scans', canAccessLibraryStats: 'View library statistics',
  canCreateApiKeys: 'Create API keys',
  canAccessUserStats: 'View reading statistics', canAccessOpds: 'Use OPDS', canSyncKoReader: 'Sync KOReader',
  canSyncKobo: 'Sync Kobo',
  canEmailBook: 'Email book files',
}

export function adminAccounts({ $, call, status }) {
  const list = $('#admin-account-list')
  const choices = $('#admin-account-choices')
  const form = $('#admin-account-edit')
  const username = $('#admin-account-username')
  const name = $('#admin-account-name')
  const email = $('#admin-account-email')
  const initialPassword = $('#admin-account-password')
  const newPassword = $('#admin-account-new-password')
  const role = $('#admin-account-role')
  const confirm = $('#admin-account-confirm')
  const remove = $('#admin-account-remove')
  const libraries = $('#admin-account-libraries .admin-checks')
  const permissions = $('#admin-account-permissions .admin-checks')
  const base = '/enve/admin/accounts'
  const invites = $('#reader-invites')
  const inviteForm = $('#reader-invite-form')
  const inviteCode = $('#reader-invite-code')
  const inviteResult = $('#reader-invite-result')
  const inviteList = $('#reader-invite-list')
  const inviteLibraries = $('#reader-invite-libraries')
  const deleteOptions = $('#admin-account-delete')
  const reviewBox = $('#admin-account-review')
  const reviewSummary = $('#admin-account-review-summary')
  const reviewClubs = $('#admin-account-review-clubs')
  const reviewState = $('#admin-account-review-state')
  const reviewRetry = $('#admin-account-review-retry')
  let directory
  let selected
  let signal
  let review
  let busy = false

  const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's')

  function paragraph(text) {
    const element = document.createElement('p')
    element.textContent = text
    return element
  }

  function resetReview(message = '') {
    review = undefined
    confirm.value = ''
    reviewSummary.replaceChildren()
    reviewClubs.replaceChildren()
    reviewState.textContent = message
    reviewRetry.hidden = !message
  }

  function failReview(message) {
    resetReview(message)
    updateControls()
  }

  function clubChoice(club) {
    const set = document.createElement('fieldset')
    const legend = document.createElement('legend')
    const meta = document.createElement('small')
    const key = 'admin-club-review-' + club.id
    legend.textContent = club.name
    meta.textContent = plural(club.readerCount, 'reader') + ' · ' + plural(club.posts, 'post')
    set.append(legend, meta)
    if (club.readerCount === 1) {
      const close = document.createElement('input')
      const label = document.createElement('label')
      close.type = 'checkbox'
      close.id = key
      close.setAttribute('aria-required', 'true')
      label.append(close, ' No other readers. Permanently delete this club and all its discussions.')
      set.append(label)
      reviewClubs.append(set)
      return { club, close }
    }
    const label = document.createElement('label')
    const select = document.createElement('select')
    label.htmlFor = select.id = key
    label.textContent = 'Next host'
    select.setAttribute('aria-required', 'true')
    select.append(new Option('Choose a current member', ''), ...club.successors.map(member => new Option(member.username, member.id)))
    set.append(label, select)
    let other
    if (club.more) {
      const hint = document.createElement('small')
      const wrap = document.createElement('div')
      const otherLabel = document.createElement('label')
      other = document.createElement('input')
      hint.id = key + '-hint'
      hint.textContent = 'Not listed? Choose Another member and type their exact username.'
      select.setAttribute('aria-describedby', hint.id)
      select.append(new Option('Another member…', 'other'))
      other.type = 'text'
      other.maxLength = 32
      other.autocomplete = 'off'
      other.setAttribute('aria-required', 'true')
      otherLabel.htmlFor = other.id = key + '-other'
      otherLabel.textContent = 'Member username'
      wrap.hidden = true
      wrap.append(otherLabel, other)
      select.onchange = () => {
        wrap.hidden = select.value !== 'other'
        if (!wrap.hidden) other.focus()
      }
      set.append(hint, wrap)
    }
    reviewClubs.append(set)
    return { club, select, other }
  }

  function decision({ club, select, other, close }) {
    if (close) return close.checked && { id: club.id, close: true }
    if (select.value !== 'other') return Boolean(select.value) && { id: club.id, userId: Number(select.value) }
    const name = other.value.trim()
    return Boolean(name) && { id: club.id, username: name }
  }

  function reviewBody() {
    if (!review?.data || review.account !== selected) return
    const decisions = review.choices.map(decision)
    if (decisions.every(Boolean)) return { revision: review.data.revision, decisions }
  }

  function renderReview(token) {
    const { account, data: { memberships, hosted } } = token
    reviewSummary.append(paragraph(memberships
      ? `${account.username} is in ${plural(memberships, 'club')}. Removal clears memberships, votes, manual checkpoints and RSVPs. Shared posts remain under “Former reader”.`
      : `${account.username} has no current memberships. Any past posts remain under “Former reader”.`))
    if (hosted.length) reviewSummary.append(paragraph(`They host ${plural(hosted.length, 'club')}. Choose a current member to host each shared club, or confirm deleting a club nobody else is in.`))
    token.choices = hosted.map(clubChoice)
  }

  async function loadReview() {
    const account = selected
    const current = signal
    const token = { account, choices: [] }
    resetReview()
    review = token
    reviewState.textContent = 'Checking clubs…'
    updateControls()
    try {
      const data = await call(base + '/' + account.id + '/club-review')
      if (current.aborted || review !== token) return
      if (data.accountRevision !== account.revision) {
        resetReview()
        reviewState.textContent = 'The account changed. Open All accounts and select the reader again.'
        return
      }
      token.data = data
      renderReview(token)
      reviewState.textContent = ''
      updateControls()
    } catch {
      if (!current.aborted && review === token) failReview('Could not check this account’s clubs. Nothing was removed. Retry before removing.')
    }
  }

  function option(key, title, checked) {
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.value = key
    box.checked = checked
    label.append(box, ' ' + title)
    return label
  }

  function clearCode() {
    inviteCode.value = ''
    inviteResult.hidden = true
    inviteForm.hidden = false
  }

  function renderInvites() {
    const names = new Map(directory.libraries.map(item => [item.id, item.name]))
    inviteList.replaceChildren(...directory.invitations.map(invite => {
      const entry = document.createElement('li')
      const label = document.createElement('div')
      const details = document.createElement('small')
      const revoke = document.createElement('button')
      label.textContent = invite.label
      details.textContent = invite.libraryIds.map(id => names.get(id) ?? 'Unavailable library').join(', ') +
        ' · Expires ' + new Date(invite.expires).toLocaleString()
      label.append(details)
      revoke.className = 'btn btn-ghost'
      revoke.type = 'button'
      revoke.textContent = 'Revoke'
      revoke.onclick = () => {
        if (!window.confirm('Revoke the invitation for ' + invite.label + '?')) return
        write(() => call(base + '/invitations/' + invite.id + '/revoke', 'POST', {}), () => {
          clearCode()
          directory.invitations = directory.invitations.filter(item => item.id !== invite.id)
          renderInvites()
          status.textContent = 'Invitation revoked.'
        })
      }
      entry.append(label, revoke)
      return entry
    }))
  }

  inviteForm.onsubmit = event => {
    event.preventDefault()
    const libraryIds = [...inviteLibraries.querySelectorAll(':checked')].map(input => Number(input.value))
    if (!libraryIds.length) {
      status.textContent = 'Choose at least one library.'
      return
    }
    const label = $('#reader-invite-label').value.trim()
    write(() => call(base + '/invitations', 'POST', { libraryIds, label }), ({ code, ...invite }) => {
      directory.invitations.push(invite)
      renderInvites()
      inviteForm.reset()
      inviteForm.hidden = true
      inviteResult.hidden = false
      inviteCode.value = code
      inviteCode.focus()
      inviteCode.select()
      status.textContent = 'Invitation created.'
    })
  }
  inviteCode.onfocus = () => inviteCode.select()
  $('#reader-invite-copy').onclick = async () => {
    const current = signal
    try {
      await navigator.clipboard.writeText(inviteCode.value)
      if (!current.aborted) status.textContent = 'Invitation code copied.'
    } catch {
      if (current.aborted) return
      inviteCode.select()
      status.textContent = 'Copy the selected code.'
    }
  }
  $('#reader-invite-done').onclick = clearCode
  invites.ontoggle = () => { if (!invites.open) clearCode() }

  function clearInvites() {
    clearCode()
    invites.hidden = true
    invites.open = false
    inviteForm.reset()
    inviteList.replaceChildren()
    inviteLibraries.replaceChildren()
  }

  async function show(current, message = '') {
    clearInvites()
    resetReview()
    signal = current
    directory = undefined
    choices.hidden = false
    form.hidden = true
    list.replaceChildren()
    status.textContent = 'Loading accounts…'
    try {
      const data = await call(base)
      if (current.aborted) return
      directory = data
      if (data.invitations) {
        invites.hidden = false
        inviteLibraries.replaceChildren(...data.libraries.map(lib => option(lib.id, lib.name, data.libraries.length === 1)))
        renderInvites()
      }
      for (const account of data.accounts) {
        const item = document.createElement('li')
        const button = document.createElement('button')
        const label = document.createElement('small')
        button.className = 'btn btn-ghost'
        button.type = 'button'
        button.textContent = account.username
        button.onclick = () => edit(account)
        label.textContent = [account.admin && 'Administrator', account.self && 'Your account', account.provisioningMethod !== 'LOCAL' && account.provisioningMethod].filter(Boolean).join(' · ')
        item.append(button, label)
        list.append(item)
      }
      status.textContent = message || (list.children.length ? '' : 'No accounts found.')
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    }
  }

  function updateControls() {
    $('#admin-account-permissions').hidden = Boolean(selected?.admin || role.checked)
    $('#admin-account-libraries').hidden = !selected && role.checked
    username.disabled = Boolean(selected) || busy
    remove.disabled = busy || confirm.value !== selected?.username || Boolean(directory?.invitations && !reviewBody())
  }

  function edit(account) {
    if (busy && !account) return
    invites.open = false
    clearCode()
    selected = account
    status.textContent = ''
    choices.hidden = true
    form.hidden = false
    form.reset()
    $('#admin-account-title').textContent = account ? `Edit ${account.username}` : 'Add account'
    $('#admin-account-create-options').hidden = Boolean(account)
    const reset = $('#admin-account-reset')
    reset.hidden = !account || account.admin || account.provisioningMethod !== 'LOCAL'
    reset.open = false
    deleteOptions.hidden = !account || account.admin || account.self
    deleteOptions.open = false
    resetReview()
    reviewBox.hidden = !directory.invitations
    initialPassword.required = !account
    username.value = account?.username ?? ''
    name.value = account?.name ?? ''
    email.value = account?.email ?? ''
    libraries.replaceChildren(...directory.libraries.map((library) =>
      option(library.id, library.name, account?.libraryIds.includes(library.id))))
    permissions.replaceChildren(...directory.permissions.map((permission) =>
      option(permission, labels[permission] ?? permission, account?.permissions[permission])))
    updateControls()
    if (account) name.focus()
    else username.focus()
  }

  function setBusy(value) {
    busy = value
    for (const element of form.elements) element.disabled = value
    for (const element of inviteForm.elements) element.disabled = value
    for (const button of choices.querySelectorAll('button')) button.disabled = value
    updateControls()
  }

  async function write(operation, done) {
    if (busy) return
    const current = signal
    setBusy(true)
    status.textContent = 'Saving…'
    try {
      const account = await operation()
      if (!current.aborted) await done(account)
    } catch (error) {
      if (!current.aborted) status.textContent = error.message
    } finally {
      if (signal === current) setBusy(false)
    }
  }

  $('#admin-account-new').onclick = () => { if (directory) edit() }
  $('#admin-account-back').onclick = () => show(signal)
  role.onchange = updateControls
  form.onsubmit = (event) => {
    event.preventDefault()
    const libraryIds = [...libraries.querySelectorAll(':checked')].map((input) => Number(input.value))
    const grants = Object.fromEntries([...permissions.querySelectorAll('input')].map((input) => [input.value, input.checked]))
    const profile = { email: email.value, ...(name.value.trim() && { name: name.value }) }
    const account = selected
    const currentPath = account && base + '/' + account.id
    const operation = account
      ? () => call(currentPath, 'PATCH', { ...profile, libraryIds, revision: account.revision, ...(!account.admin && { permissions: grants }) })
      : () => call(base, 'POST', { ...profile, username: username.value, password: initialPassword.value,
        libraryIds: role.checked ? [] : libraryIds, ...(role.checked ? { admin: true } : { permissions: grants }) })
    write(operation, (saved) => {
      edit(saved)
      status.textContent = 'Account saved.'
    })
  }
  $('#admin-account-reset-button').onclick = () => {
    if (!newPassword.reportValidity() || !newPassword.value) return
    write(() => call(base + '/' + selected.id + '/password', 'POST', { password: newPassword.value }), () => {
      newPassword.value = ''
      status.textContent = 'Password reset. The account’s Enve sessions were signed out.'
    })
  }
  deleteOptions.ontoggle = () => {
    if (!directory?.invitations || !selected || busy) return
    if (deleteOptions.open) loadReview()
    else resetReview()
  }
  deleteOptions.addEventListener('input', updateControls)
  deleteOptions.addEventListener('change', updateControls)
  deleteOptions.onkeydown = (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
  }
  reviewRetry.onclick = () => { if (selected && !busy) loadReview() }
  remove.onclick = () => {
    if (remove.disabled) return
    const account = selected
    const clubReview = directory.invitations && reviewBody()
    if (directory.invitations && !clubReview) return
    write(async () => {
      try {
        return await call(base + '/' + account.id + '/remove', 'POST',
          { username: confirm.value, revision: account.revision, ...(clubReview && { clubReview }) })
      } catch (error) {
        if (!clubReview || error.status !== 409 || selected !== account) throw error
        failReview('This account or its clubs changed after the review. Nothing was removed. Retry the review, then choose again.')
        throw new Error('Nothing was removed. Review clubs again.')
      }
    }, () => show(signal, 'Account removed.'))
  }
  return { show, clear() {
    clearInvites()
    resetReview()
    form.reset()
    form.hidden = true
    directory = selected = undefined
    list.replaceChildren()
    setBusy(false)
  } }
}
