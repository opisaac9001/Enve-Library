import { adminMigration } from './admin-migration.js'
import { adminHealth } from './admin-health.js'
import { adminBackups } from './admin-backups.js'
import { adminActivity } from './admin-activity.js'
import { adminAccounts } from './admin-accounts.js'
import { adminFolders } from './admin-folders.js'
import { adminMetadata } from './admin-metadata.js'
import { adminPlugins } from './admin-plugins.js'
import { adminRequests } from './admin-requests.js'

const bookFormats = ['EPUB', 'PDF', 'CBX', 'AUDIOBOOK', 'MOBI', 'AZW3', 'FB2']

export function administration({ $, api, jsonBody, refreshFolders }) {
  const open = $('#admin-open')
  const dialog = $('#admin')
  const status = $('#admin-status')
  const libraryTab = $('#admin-libraries-tab')
  const accountsTab = $('#admin-accounts-tab')
  const metadataTab = $('#admin-metadata-tab')
  const pluginsTab = $('#admin-plugins-tab')
  const requestsTab = $('#admin-requests-tab')
  const backupsTab = $('#admin-backups-tab')
  const healthTab = $('#admin-health-tab')
  const activityTab = $('#admin-activity-tab')
  const migrationTab = $('#admin-migration-tab')
  const tabs = { migration: migrationTab, health: healthTab, backups: backupsTab, activity: activityTab, libraries: libraryTab, accounts: accountsTab, metadata: metadataTab, plugins: pluginsTab, requests: requestsTab }
  const list = $('#admin-library-list')
  const choices = $('#admin-library-choices')
  const edit = $('#admin-library-edit')
  const formats = $('#admin-library-formats .admin-checks')
  const name = $('#admin-library-name')
  const paths = $('#admin-library-folders')
  const watch = $('#admin-library-watch')
  const layout = $('#admin-library-layout')
  const source = $('#admin-library-source')
  const priority = $('#admin-library-priority')
  const pattern = $('#admin-library-pattern')
  const remove = $('#admin-library-remove')
  const confirm = $('#admin-library-confirm')
  const base = '/enve/admin/libraries'
  let selected
  let request
  let busy = false
  let standalone = false
  const accountAdmin = adminAccounts({ $, call, status })
  const metadataAdmin = adminMetadata({ $, call, status })
  const pluginAdmin = adminPlugins({ $, call, status })
  const requestAdmin = adminRequests({ $, call })
  const migration = adminMigration({ $, call, status, release(connection) {
    api('/enve/admin/migration/disconnect', { method: 'POST', keepalive: true, ...jsonBody({ connection }) }).catch(() => {})
  } })
  const health = adminHealth({ $, call, status, selectTab })
  const backups = adminBackups({ $, call })
  const activity = adminActivity({ $, call, status })
  const folderAdmin = adminFolders({ $, call, refreshFolders })

  for (const type of bookFormats) {
    const option = document.createElement('label')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.value = type
    option.append(input, ' ' + type)
    formats.append(option)
  }

  async function call(path, method = 'GET', data, cancel) {
    const current = request
    const signal = cancel ? AbortSignal.any([current.signal, cancel]) : current.signal
    const response = await api(path, { method, signal, ...(data && jsonBody(data)) })
    if (response.status === 204) return
    const payload = await response.json()
    if (!response.ok) throw Object.assign(new Error(payload.message || 'The change could not be saved.'), {
      status: response.status, code: payload.code,
    })
    return payload
  }

  function selectTab(tab, book, job) {
    request?.abort()
    request = new AbortController()
    busy = false
    status.textContent = ''
    folderAdmin.clear()
    for (const [section, button] of Object.entries(tabs)) {
      $('#admin-' + section).hidden = section !== tab
      button.setAttribute('aria-pressed', String(section === tab))
    }
    if (tab !== 'accounts') accountAdmin.clear()
    if (tab !== 'migration') migration.clear()
    if (tab !== 'health') health.clear()
    if (tab !== 'backups') backups.clear()
    if (tab !== 'activity') activity.clear()
    if (tab !== 'metadata') metadataAdmin.clear()
    if (tab !== 'plugins') pluginAdmin.clear()
    if (tab !== 'requests') requestAdmin.clear()
    if (tab === 'libraries') showLibrariesList()
    else if (tab === 'accounts') accountAdmin.show(request.signal)
    else if (tab === 'metadata') metadataAdmin.show(request.signal, book, job)
    else if (tab === 'plugins') pluginAdmin.show(request.signal)
    else if (tab === 'migration') migration.show(request.signal)
    else if (tab === 'health') health.show(request.signal)
    else if (tab === 'backups') backups.show(request.signal)
    else if (tab === 'activity') activity.show(request.signal)
    else requestAdmin.show(request.signal)
  }

  async function showLibrariesList(message = '') {
    const current = request
    choices.hidden = false
    edit.hidden = true
    folderAdmin.clear()
    list.replaceChildren()
    status.textContent = 'Loading libraries…'
    try {
      const rows = await call(base)
      if (current.signal.aborted) return
      for (const library of rows) {
        const item = document.createElement('li')
        const button = document.createElement('button')
        button.className = 'btn btn-ghost'
        button.type = 'button'
        button.textContent = library.name
        button.onclick = () => editLibrary(library)
        const detail = document.createElement('small')
        if (standalone) {
          const count = library.sourceFolders
          const sources = count ? ` · ${count} source ${count === 1 ? 'folder' : 'folders'}` : ''
          detail.textContent = `ID ${library.id} · Managed storage${sources}`
        } else {
          const description = library.paths.length === 1 ? '1 folder' : `${library.paths.length} folders`
          detail.textContent = library.available === false ? `${description} · Some folders are unavailable` : description
        }
        item.append(button, detail)
        list.append(item)
      }
      status.textContent = message || (rows.length ? '' : 'Add a library to start importing books.')
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error.message
    }
  }

  function editLibrary(library) {
    selected = library
    edit.reset()
    choices.hidden = true
    edit.hidden = false
    $('#admin-library-actions').hidden = !library
    $('#admin-library-remove-options').open = false
    remove.disabled = true
    status.textContent = ''
    $('#admin-library-title').textContent = library ? 'Edit library' : 'Add library'
    name.value = library?.name ?? ''
    if (library && !standalone) {
      paths.value = library.paths.map((folder) => folder.path).join('\n')
      watch.checked = library.watch
      layout.value = library.organizationMode || 'BOOK_PER_FILE'
      source.value = library.metadataSource || 'PREFER_EMBEDDED'
      priority.value = library.formatPriority.join(', ')
      pattern.value = library.fileNamingPattern ?? ''
      for (const input of formats.querySelectorAll('input')) input.checked = library.allowedFormats.includes(input.value)
    }
    if (library && standalone) folderAdmin.show(library)
    else folderAdmin.clear()
    name.focus()
  }

  function setBusy(value) {
    busy = value
    for (const item of edit.elements) item.disabled = value
    paths.disabled = standalone || value
    remove.disabled = busy || confirm.value !== selected?.name
    for (const button of Object.values(tabs)) button.disabled = value
  }

  async function changeLibrary(operation, done) {
    if (busy) return
    const current = request
    setBusy(true)
    status.textContent = 'Saving…'
    try {
      const library = await operation()
      if (!current.signal.aborted) await done(library)
    } catch (error) {
      if (!current.signal.aborted) status.textContent = error.message
    } finally {
      if (request === current) setBusy(false)
    }
  }

  function openSection(tab) {
    $('#drawer').close()
    dialog.showModal()
    selectTab(tab)
  }

  open.onclick = () => openSection('libraries')
  for (const [section, button] of Object.entries(tabs)) button.onclick = () => selectTab(section)
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    request?.abort()
    setBusy(false)
    folderAdmin.clear()
    health.clear()
    migration.clear()
    backups.clear()
    activity.clear()
    accountAdmin.clear()
    metadataAdmin.clear()
    pluginAdmin.clear()
    requestAdmin.clear()
  })
  $('#admin-library-new').onclick = () => editLibrary()
  $('#admin-library-back').onclick = () => showLibrariesList()
  confirm.oninput = () => { remove.disabled = confirm.value !== selected?.name }

  edit.onsubmit = (event) => {
    event.preventDefault()
    const values = standalone ? { name: name.value } : {
      name: name.value,
      paths: paths.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      watch: watch.checked,
      organizationMode: layout.value,
      metadataSource: source.value,
      allowedFormats: [...formats.querySelectorAll(':checked')].map((input) => input.value),
      formatPriority: priority.value.split(',').map((format) => format.trim().toUpperCase()).filter(Boolean),
    }
    const save = selected
      ? () => call(base + '/' + selected.id, 'PATCH', { ...values, revision: selected.revision })
      : () => call(base, 'POST', values)
    changeLibrary(save, (library) => {
      editLibrary(library)
      status.textContent = 'Library saved.'
      refreshFolders()
    })
  }
  $('#admin-library-save-pattern').onclick = () => changeLibrary(
    () => call(base + '/' + selected.id + '/naming', 'PATCH', { pattern: pattern.value, revision: selected.revision }),
    (library) => {
      selected = library
      pattern.value = library.fileNamingPattern ?? ''
      status.textContent = 'Naming pattern saved.'
    },
  )
  remove.onclick = () => changeLibrary(
    () => call(base + '/' + selected.id + '/remove', 'POST', { name: confirm.value, revision: selected.revision }),
    () => {
      refreshFolders()
      return showLibrariesList('Library removed from the catalog.')
    },
  )

  return {
    setPermission(permitted, usesManagedStorage, canMigrateMedia) {
      standalone = Boolean(usesManagedStorage)
      open.hidden = !permitted
      backupsTab.hidden = !standalone
      healthTab.hidden = !standalone
      activityTab.hidden = !standalone
      migrationTab.hidden = !canMigrateMedia
      $('#admin-account-reset-sso').hidden = !standalone
      $('#admin-library-folders-settings').hidden = standalone
      paths.disabled = standalone
      $('#admin-library-naming').hidden = standalone
    },
    openSection,
    openMetadata(book, job) { dialog.showModal(); selectTab('metadata', book, job) },
    close() { dialog.close() },
  }
}
