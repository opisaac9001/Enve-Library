import { check, digest } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

const formats = ['EPUB', 'PDF', 'CBX', 'AUDIOBOOK', 'MOBI', 'AZW3', 'FB2']
const layouts = ['BOOK_PER_FILE', 'BOOK_PER_FOLDER']
const metadataSources = ['EMBEDDED', 'SIDECAR', 'PREFER_EMBEDDED', 'PREFER_SIDECAR', 'NONE']
const editable = ['name', 'watch', 'metadataSource', 'organizationMode', 'paths', 'allowedFormats', 'formatPriority']

function view(library, health) {
  const { id, name, watch, organizationMode, metadataSource, fileNamingPattern } = library
  const settings = {
    id, name, watch, organizationMode, metadataSource, fileNamingPattern,
    paths: (library.paths ?? []).map(({ id, path }) => ({ id, path })).sort((a, b) => a.id - b.id),
    allowedFormats: library.allowedFormats ?? [],
    formatPriority: library.formatPriority ?? [],
  }
  return { ...settings, revision: digest(JSON.stringify(settings)), available: health?.[id] ?? null }
}

function pathInput(path) {
  const absolute = typeof path === 'string' && /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\)/.test(path)
  check(absolute && path.length <= 255 && !/[\x00-\x1f\x7f]/.test(path), 400, 'Enter an absolute server folder path')
  return { path }
}

function formatList(values) {
  check(Array.isArray(values) && values.length <= formats.length && values.every((value) => formats.includes(value)))
  check(new Set(values).size === values.length, 400, 'Choose each format once')
  return values
}

function settingsInput(body, current) {
  const allowed = current ? [...editable, 'revision'] : editable
  check(Object.keys(body).every((key) => allowed.includes(key)))
  const request = {
    name: Object.hasOwn(body, 'name') ? text(body.name, 120) : current?.name,
    watch: body.watch ?? current?.watch ?? false,
    metadataSource: body.metadataSource ?? current?.metadataSource ?? 'PREFER_EMBEDDED',
    organizationMode: body.organizationMode ?? current?.organizationMode ?? 'BOOK_PER_FILE',
    paths: current?.paths?.map(({ path }) => ({ path })),
    allowedFormats: body.allowedFormats === undefined ? current?.allowedFormats : formatList(body.allowedFormats),
    formatPriority: body.formatPriority === undefined ? current?.formatPriority : formatList(body.formatPriority),
    icon: current?.icon,
    iconType: current?.iconType,
  }
  check(request.name && !/[\r\n\t]/.test(request.name) && typeof request.watch === 'boolean')
  check(metadataSources.includes(request.metadataSource))
  check(layouts.includes(request.organizationMode) || (request.organizationMode === 'AUTO_DETECT' && current?.organizationMode === 'AUTO_DETECT'))
  if (body.paths !== undefined) {
    check(Array.isArray(body.paths) && body.paths.length > 0 && body.paths.length <= 32)
    request.paths = body.paths.map(pathInput)
    check(new Set(request.paths.map(({ path }) => path)).size === request.paths.length, 400, 'Choose each folder once')
  }
  check(request.paths?.length, 400, 'Add a server folder')
  return request
}

export function librariesAdmin() {
  const updating = new Set()
  return async function manage(client, method, id, action, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin && !account.permissions.demoUser, 403)
    if (!id) {
      if (method === 'POST') return view(await client.post('libraries', settingsInput(body)))
      const [libraries, health] = await Promise.all([client.get('libraries'), client.get('libraries/health')])
      return libraries.map((library) => view(library, health))
    }
    check(!updating.has(id), 409, 'Another library change is in progress')
    updating.add(id)
    try {
      const endpoint = 'libraries/' + id
      const current = await client.get(endpoint)
      check(current.id === id, 404)
      check(body.revision === view(current).revision, 409, 'Reload the library before saving changes')
      if (action === 'remove') {
        check(body.name === current.name, 400, 'Enter the library name to remove it')
        const response = await client.request(endpoint, undefined, undefined, 'DELETE')
        await response.body?.cancel()
        check(response.ok, [401, 403, 404, 409].includes(response.status) ? response.status : 502, 'Could not remove the library')
        return
      }
      if (action === 'naming') {
        const fileNamingPattern = text(body.pattern, 255, false)
        return view(await client.patch(endpoint + '/file-naming-pattern', { fileNamingPattern }))
      }
      return view(await client.put(endpoint, settingsInput(body, current)))
    } finally {
      updating.delete(id)
    }
  }
}
