import { randomBytes } from 'node:crypto'
import { check, digest } from './common.mjs'

const formats = ['epub', 'pdf', 'cbx', 'audiobook']
const sidecarFlags = ['enabled', 'writeOnUpdate', 'writeOnScan', 'includeCoverFile']
const defaultMaxFileSizeInMb = 250

function view({ stored, revision }) {
  const original = stored.saveToOriginalFile ?? {}
  const sidecar = stored.sidecarSettings ?? {}
  return {
    revision,
    settings: {
      saveToOriginalFile: Object.fromEntries(formats.map((format) => [format, original[format]?.enabled === true])),
      sidecar: Object.fromEntries(sidecarFlags.map((flag) => [flag, sidecar[flag] === true])),
    },
  }
}

function changes(value, names) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  const keys = Object.keys(value)
  check(keys.length > 0 && keys.every((key) => names.includes(key)), 400, 'Unsupported metadata writeback setting')
  check(keys.every((key) => typeof value[key] === 'boolean'))
  return keys
}

function update(stored, body) {
  const keys = Object.keys(body)
  check(keys.every((key) => ['revision', 'saveToOriginalFile', 'sidecar'].includes(key)), 400, 'Unsupported metadata writeback setting')
  check(keys.some((key) => key !== 'revision'), 400, 'Choose a metadata writeback setting')
  const next = structuredClone(stored)
  if (body.saveToOriginalFile !== undefined) {
    const names = changes(body.saveToOriginalFile, formats)
    next.saveToOriginalFile ??= Object.fromEntries(formats.map((format) => [format, { enabled: false, maxFileSizeInMb: defaultMaxFileSizeInMb }]))
    for (const format of names) {
      const entry = { enabled: false, ...next.saveToOriginalFile[format], enabled: body.saveToOriginalFile[format] }
      // Grimmory skips every file larger than maxFileSizeInMb, and a missing value deserializes to 0.
      if (!(entry.maxFileSizeInMb > 0)) entry.maxFileSizeInMb = defaultMaxFileSizeInMb
      next.saveToOriginalFile[format] = entry
    }
  }
  if (body.sidecar !== undefined) {
    const names = changes(body.sidecar, sidecarFlags)
    next.sidecarSettings = {
      ...Object.fromEntries(sidecarFlags.map((flag) => [flag, false])),
      ...next.sidecarSettings,
      ...Object.fromEntries(names.map((flag) => [flag, body.sidecar[flag]])),
    }
  }
  return next
}

export function metadataPersistence() {
  const salt = randomBytes(16).toString('hex')
  let updating = false

  async function load(client) {
    const account = await client.get('users/me')
    const permissions = account.permissions ?? {}
    check(account.id === client.user, 401)
    check(permissions.admin === true && !permissions.demoUser, 403)
    const stored = (await client.get('settings'))?.metadataPersistenceSettings
    check(stored && typeof stored === 'object', 403)
    return { stored, revision: digest(salt + JSON.stringify(stored)) }
  }

  return async function handle(client, method, body) {
    if (method === 'GET') return view(await load(client))
    check(method === 'PATCH', 405)
    check(body && typeof body === 'object' && !Array.isArray(body))
    check(!updating, 409, 'Another metadata writeback change is in progress')
    updating = true
    try {
      const current = await load(client)
      check(body.revision === current.revision, 409, 'Reload metadata writeback settings before saving changes')
      await client.put('settings', [{ name: 'METADATA_PERSISTENCE_SETTINGS', value: update(current.stored, body) }])
      return view(await load(client))
    } finally {
      updating = false
    }
  }
}
