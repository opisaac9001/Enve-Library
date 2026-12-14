const TAG = /^enve-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TORRENT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const NZO_ID = /^[\w-]{1,128}$/
const REQUEST_TIMEOUT = 15_000
const UPLOAD_TIMEOUT = 60_000
const RESPONSE_LIMIT = 8 * 1024 * 1024
const UPLOAD_LIMIT = { torrent: 10 * 1024 * 1024, nzb: 32 * 1024 * 1024 }
const MAGNET_LIMIT = 64 * 1024
const QBIT_FAILED = new Set(['error', 'missingFiles'])
const QBIT_SEEDING = new Set(['uploading', 'stalledUP', 'queuedUP', 'forcedUP', 'stoppedUP', 'pausedUP'])

export class DownloaderError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'DownloaderError'
    this.code = code
  }
}

const fail = (code, message) => {
  throw new DownloaderError(code, message)
}

export function downloader(config, { fetcher = fetch } = {}) {
  const { id, name, type, category } = config ?? {}
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) fail('config', 'Downloader needs an id and name')
  if (category != null && (typeof category !== 'string' || !category || category.length > 200 || /[\0-\x1f,]/.test(category)))
    fail('config', 'Downloader category is invalid')
  const base = baseUrl(config.url)
  const clients = new Map([
    ['qbittorrent', qbittorrent], ['sabnzbd', sabnzbd], ['nzbget', nzbget],
    ['transmission', transmission], ['deluge', deluge],
  ])
  const create = clients.get(type)
  if (!create) fail('config', 'Downloader type is not supported')
  const client = create(config, base, fetcher)
  return Object.freeze({
    id,
    name,
    type,
    pathPrefix: config.pathPrefix ?? null,
    localRoot: config.localRoot ?? null,
    enqueue: async (descriptor, tag) => client.enqueue(descriptor, jobTag(tag)),
    find: async (tag, externalId) => client.find(jobTag(tag), externalId ?? null),
    stop: async (tag, externalId) => client.stop(jobTag(tag), externalId ?? null),
  })
}

function qbittorrent(config, base, fetcher) {
  const { username = '', password = '', category } = config
  if (typeof username !== 'string' || typeof password !== 'string') fail('config', 'qBittorrent credentials are invalid')
  const origin = { Referer: base.href, Origin: base.origin }
  let cookie = null

  async function login() {
    const body = new URLSearchParams({ username, password })
    const response = await send(fetcher, new URL('api/v2/auth/login', base), { method: 'POST', headers: origin, body })
    const accepted = response.status === 204 || (response.status === 200 && response.text.trim() === 'Ok.')
    if (!accepted) fail('auth', 'qBittorrent rejected the login')
    cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(';', 1)[0].trim())
      .find((pair) => /^[\w!#$%&'*+.^`|~-]+=[^\s;,]+$/.test(pair))
    if (!cookie) fail('auth', 'qBittorrent did not issue a session')
  }

  async function call(path, init, failure) {
    if (username && !cookie) await login()
    const request = () => send(fetcher, new URL(path, base), { ...init, headers: { ...origin, ...(cookie && { Cookie: cookie }) } }, failure)
    let response = await request()
    if ((response.status === 401 || response.status === 403) && username) {
      cookie = null
      await login()
      response = await request()
    }
    if (response.status === 401 || response.status === 403) fail('auth', 'qBittorrent refused the session')
    return response
  }

  async function files(torrent) {
    const response = await call('api/v2/torrents/files?' + new URLSearchParams({ hash: torrent.hash }), {}, 'unavailable')
    if (response.status !== 200) fail('unavailable', 'qBittorrent did not list the torrent files')
    const list = parse(response.text, 'invalid_response')
    if (!Array.isArray(list)) fail('invalid_response', 'qBittorrent returned an unexpected file list')
    return list
      .filter((file) => file?.priority !== 0)
      .map((file) => ({ path: joinRemote(torrent.save_path, file?.name), ...(byteCount(file?.size) != null && { bytes: file.size }) }))
  }

  async function lookup(tag, externalId) {
    if (externalId !== null && (typeof externalId !== 'string' || !TORRENT_ID.test(externalId.toLowerCase())))
      fail('config', 'qBittorrent job id is invalid')
    const response = await call('api/v2/torrents/info?' + new URLSearchParams({ tag }), {}, 'unavailable')
    if (response.status !== 200) fail('unavailable', 'qBittorrent did not list torrents')
    const list = parse(response.text, 'invalid_response')
    if (!Array.isArray(list)) fail('invalid_response', 'qBittorrent returned an unexpected torrent list')
    const matches = list.filter(torrent => typeof torrent?.hash === 'string' && TORRENT_ID.test(torrent.hash.toLowerCase()) &&
      typeof torrent.tags === 'string' && torrent.tags.split(',').some(value => value.trim() === tag) &&
      (externalId === null || torrent.hash.toLowerCase() === externalId.toLowerCase()))
    if (matches.length > 1) fail('conflict', 'More than one qBittorrent job carries this tag')
    return matches[0]
  }

  return {
    async enqueue(descriptor, tag) {
      const item = content(descriptor, ['torrent', 'magnet'])
      const form = new FormData()
      if (descriptor.format === 'magnet') form.set('urls', item)
      else form.set('torrents', new Blob([item], { type: 'application/x-bittorrent' }), tag + '.torrent')
      form.set('tags', tag)
      if (category) form.set('category', category)
      const response = await call('api/v2/torrents/add', { method: 'POST', body: form, timeout: UPLOAD_TIMEOUT }, 'ambiguous')
      if (response.status === 409 || response.status === 415) fail('rejected', 'qBittorrent did not add the torrent')
      if (response.status === 202) return null
      if (response.status !== 200) fail('ambiguous', 'qBittorrent returned an unexpected add response')
      const text = response.text.trim()
      if (text === 'Ok.') return null
      if (text === 'Fails.') fail('rejected', 'qBittorrent did not add the torrent')
      const result = parse(text, 'ambiguous')
      if (result?.success_count >= 1) {
        const added = Array.isArray(result.added_torrent_ids) ? result.added_torrent_ids : []
        return added.length === 1 && typeof added[0] === 'string' && TORRENT_ID.test(added[0].toLowerCase())
          ? added[0].toLowerCase()
          : null
      }
      if (result?.pending_count >= 1) return null
      fail(result?.failure_count >= 1 ? 'rejected' : 'ambiguous', 'qBittorrent did not confirm the torrent')
    },

    async find(tag, externalId) {
      const torrent = await lookup(tag, externalId)
      if (!torrent) return null
      const progress = fraction(torrent.progress)
      const status = QBIT_FAILED.has(torrent.state)
        ? 'failed'
        : QBIT_SEEDING.has(torrent.state) && progress === 1
          ? 'completed'
          : 'downloading'
      const job = { id: torrent.hash.toLowerCase(), status, ...(progress != null && { progress }) }
      if (status === 'completed') job.files = await files(torrent)
      return job
    },

    async stop(tag, externalId) {
      const torrent = await lookup(tag, externalId)
      if (!torrent) return 'missing'
      if (/^(?:stopped|paused)(?:DL|UP)$/.test(torrent.state)) return 'stopped'
      const request = { method: 'POST', body: new URLSearchParams({ hashes: torrent.hash }) }
      let response = await call('api/v2/torrents/stop', request, 'unavailable')
      if ([404, 405].includes(response.status)) response = await call('api/v2/torrents/pause', request, 'unavailable')
      if (![200, 204].includes(response.status)) fail('unavailable', 'qBittorrent did not stop this torrent')
      return 'pending'
    },
  }
}

function sabnzbd(config, base, fetcher) {
  const { apiKey, category } = config
  if (typeof apiKey !== 'string' || !/^[\w-]{1,128}$/.test(apiKey)) fail('config', 'SABnzbd API key is invalid')

  async function call(params, init, failure) {
    const url = new URL('api', base)
    url.search = new URLSearchParams({ ...params, output: 'json', apikey: apiKey })
    const response = await send(fetcher, url, init, failure)
    const text = response.text.trim()
    if (response.status === 401 || response.status === 403 || /^error:.*api key/i.test(text))
      fail('auth', 'SABnzbd rejected the API key')
    if (response.status !== 200) fail(failure, 'SABnzbd returned an error')
    const body = parse(text, failure)
    if (typeof body?.error === 'string') fail(/api key/i.test(body.error) ? 'auth' : failure, 'SABnzbd returned an error')
    return body
  }

  async function lookup(params, key, tag, externalId, requireTag = false) {
    const filter = externalId != null ? { nzo_ids: externalId } : { search: tag }
    const body = await call({ ...params, ...filter, limit: '50' }, {}, 'unavailable')
    const slots = body?.[key]?.slots
    if (!Array.isArray(slots)) fail('invalid_response', 'SABnzbd returned an unexpected job list')
    const nameKey = key === 'queue' ? 'filename' : 'name'
    const matches = slots.filter(slot => typeof slot?.nzo_id === 'string' && NZO_ID.test(slot.nzo_id) &&
      (externalId === null || slot.nzo_id === externalId) &&
      (externalId !== null && !requireTag || slot[nameKey] === tag))
    if (matches.length > 1) fail('conflict', 'More than one SABnzbd job matches')
    return matches[0] ?? null
  }

  const history = async (tag, id, requireTag) =>
    (await lookup({ mode: 'history' }, 'history', tag, id, requireTag)) ??
    (await lookup({ mode: 'history', archive: '1' }, 'history', tag, id, requireTag))

  return {
    async enqueue(descriptor, tag) {
      const item = content(descriptor, ['nzb'])
      const form = new FormData()
      form.set('name', new Blob([item], { type: 'application/x-nzb' }), tag + '.nzb')
      form.set('nzbname', tag)
      if (category) form.set('cat', category)
      const body = await call({ mode: 'addfile' }, { method: 'POST', body: form, timeout: UPLOAD_TIMEOUT }, 'ambiguous')
      if (body?.status === false) fail('rejected', 'SABnzbd did not add the NZB')
      if (body?.status !== true) fail('ambiguous', 'SABnzbd returned an unexpected add response')
      const added = Array.isArray(body.nzo_ids) ? body.nzo_ids : []
      return added.length === 1 && typeof added[0] === 'string' && NZO_ID.test(added[0]) ? added[0] : null
    },

    async find(tag, externalId) {
      if (externalId != null && (typeof externalId !== 'string' || !NZO_ID.test(externalId)))
        fail('config', 'SABnzbd job id is invalid')
      const queued = await lookup({ mode: 'queue' }, 'queue', tag, externalId)
      if (queued) {
        const progress = fraction(Number(queued.percentage) / 100)
        return { id: queued.nzo_id, status: 'downloading', ...(progress != null && { progress }) }
      }
      const finished = await history(tag, externalId)
      if (!finished) return null
      if (finished.status === 'Failed') return { id: finished.nzo_id, status: 'failed' }
      if (finished.status !== 'Completed') return { id: finished.nzo_id, status: 'downloading' }
      return { id: finished.nzo_id, status: 'completed', progress: 1, directory: remoteRoot(finished.storage) }
    },

    async stop(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' || !NZO_ID.test(externalId)))
        fail('config', 'SABnzbd job id is invalid')
      const queued = await lookup({ mode: 'queue' }, 'queue', tag, externalId, true)
      if (queued?.status === 'Paused') return 'stopped'
      if (queued) {
        const reply = await call({ mode: 'queue', name: 'pause', value: queued.nzo_id }, {}, 'unavailable')
        if (reply?.status !== true) fail('unavailable', 'SABnzbd did not pause this job')
        return 'pending'
      }
      const finished = await history(tag, externalId, true)
      return !finished ? 'missing' : ['Completed', 'Failed'].includes(finished.status) ? 'stopped' : 'pending'
    },
  }
}

function deluge({ password, category, pathPrefix }, base, fetcher) {
  if (typeof password !== 'string' || !password.length || password.length > 1024)
    fail('config', 'Deluge needs its Web UI password')
  if (typeof pathPrefix !== 'string' || !pathPrefix.startsWith('/') || pathPrefix === '/')
    fail('config', 'Deluge needs a completed download folder')
  if (category && (category === '.' || category === '..' || /[\\/]/.test(category)))
    fail('config', 'Deluge category must be a folder name')
  const root = remoteRoot(pathPrefix)
  const folder = category ? joinRemote(root, category) : root
  const url = base.pathname.endsWith('/json/') ? new URL(base.href.slice(0, -1)) : new URL('json', base)
  let cookie, loggingIn

  async function exchange(method, params, session, failure, timeout) {
    const response = await send(fetcher, url, {
      method: 'POST', timeout,
      headers: { 'Content-Type': 'application/json', ...(session && { Cookie: session }) },
      body: JSON.stringify({ method, params, id: 1 }),
    }, failure)
    if (response.status === 401 || response.status === 403) fail('auth', 'Deluge refused the web session')
    if (response.status !== 200) fail(failure, 'Deluge returned an error')
    const reply = parse(response.text, failure)
    if (reply?.id !== 1 || !Object.hasOwn(reply, 'result') || !Object.hasOwn(reply, 'error'))
      fail(failure, 'Deluge returned an invalid reply')
    return { reply, headers: response.headers }
  }

  async function login() {
    const { reply, headers } = await exchange('auth.login', [password], undefined, 'unavailable')
    if (reply.error || reply.result !== true) fail('auth', 'Deluge rejected the web password')
    const session = headers.getSetCookie()
      .map(value => value.split(';', 1)[0].trim())
      .find(pair => /^_session_id=[\w-]{1,256}$/.test(pair))
    if (!session) fail('auth', 'Deluge did not issue a session')
    const state = await exchange('web.connected', [], session, 'unavailable')
    if (state.reply.error || state.reply.result !== true)
      fail('config', 'Connect the Deluge Web UI to a daemon')
    cookie = session
  }

  function signIn() {
    loggingIn ??= login().finally(() => { loggingIn = undefined })
    return loggingIn
  }

  async function call(method, params, failure = 'unavailable', timeout) {
    if (!cookie) await signIn()
    const session = cookie
    let { reply } = await exchange(method, params, session, failure, timeout)
    if (reply.error?.code === 1) {
      if (cookie === session) cookie = null
      if (!cookie) await signIn()
      reply = (await exchange(method, params, cookie, failure, timeout)).reply
    }
    if (reply.error?.code === 1) fail('auth', 'Deluge refused the web session')
    if (reply.error) {
      if (failure === 'ambiguous' && /torrent already (?:in session|being added)/i.test(reply.error.message ?? ''))
        fail('rejected', 'Deluge already has this torrent')
      fail(failure, 'Deluge reported an RPC error')
    }
    return reply.result
  }

  const stateFields = ['download_location', 'state', 'progress', 'total_remaining', 'total_wanted', 'is_finished']

  async function lookup(location, id, fields) {
    const filter = id ? { id: [id] } : { download_location: [location, location + '/'] }
    const rows = await call('core.get_torrents_status', [filter, fields, false])
    if (!rows || typeof rows !== 'object' || Array.isArray(rows))
      fail('invalid_response', 'Deluge returned an unexpected torrent list')
    const matches = Object.entries(rows).filter(([hash, row]) =>
      TORRENT_ID.test(hash) && (!id || id === hash) &&
      (row?.download_location === location || row?.download_location === location + '/'))
    if (matches.length > 1) fail('conflict', 'More than one Deluge job matches')
    if (matches.length) return { id: matches[0][0], row: matches[0][1] }
    return null
  }

  const complete = row => ['Seeding', 'Paused', 'Queued'].includes(row.state) &&
    row.is_finished === true && row.total_wanted > 0 && row.total_remaining === 0

  return {
    async enqueue(descriptor, tag) {
      const item = content(descriptor, ['torrent', 'magnet'])
      const options = {
        download_location: joinRemote(folder, tag),
        move_completed: false,
        add_paused: false,
        remove_at_ratio: false,
      }
      const params = descriptor.format === 'magnet'
        ? ['core.add_torrent_magnet', [item, options]]
        : ['core.add_torrent_file', [tag + '.torrent', Buffer.from(item).toString('base64'), options]]
      const added = await call(...params, 'ambiguous', UPLOAD_TIMEOUT)
      if (added === false) fail('rejected', 'Deluge did not add the torrent')
      if (typeof added !== 'string' || !TORRENT_ID.test(added.toLowerCase()))
        fail('ambiguous', 'Deluge did not confirm the torrent')
      return added.toLowerCase()
    },

    async find(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' || !TORRENT_ID.test(externalId.toLowerCase())))
        fail('config', 'Deluge job id is invalid')
      const location = joinRemote(folder, tag)
      const job = await lookup(location, externalId?.toLowerCase() ?? null, stateFields)
      if (!job) return null
      if (job.row.state === 'Error') return { id: job.id, status: 'failed' }
      const progress = typeof job.row.progress === 'number' ? fraction(job.row.progress / 100) : undefined
      const active = { id: job.id, status: 'downloading', ...(progress != null && { progress }) }
      if (!complete(job.row)) return active
      const ready = await lookup(location, job.id, [...stateFields, 'files', 'file_priorities', 'file_progress'])
      if (!ready) return null
      const row = ready.row
      if (row.state === 'Error') return { id: job.id, status: 'failed' }
      if (!complete(row)) return active
      if (!Array.isArray(row.files) || !Array.isArray(row.file_priorities) || !Array.isArray(row.file_progress) ||
          row.files.length !== row.file_priorities.length || row.files.length !== row.file_progress.length)
        fail('invalid_response', 'Deluge returned an unexpected file list')
      const files = []
      for (const file of row.files) {
        const index = file?.index
        const bytes = byteCount(file?.size)
        if (!Number.isSafeInteger(index) || index < 0 || index >= row.files.length || bytes == null ||
            !Number.isInteger(row.file_priorities[index]) || row.file_priorities[index] < 0)
          fail('invalid_response', 'Deluge returned unexpected file metadata')
        if (!row.file_priorities[index] || bytes === 0) continue
        if (row.file_progress[index] !== 1) return active
        files.push({ path: joinRemote(location, file.path), bytes })
      }
      if (!files.length) fail('invalid_response', 'Deluge reported no selected files')
      return { id: job.id, status: 'completed', progress: 1, files }
    },

    async stop(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' || !TORRENT_ID.test(externalId.toLowerCase())))
        fail('config', 'Deluge job id is invalid')
      const job = await lookup(joinRemote(folder, tag), externalId?.toLowerCase() ?? null, ['download_location', 'state'])
      if (!job) return 'missing'
      if (job.row.state === 'Paused') return 'stopped'
      await call('core.pause_torrents', [[job.id]])
      return 'pending'
    },
  }
}

function transmission({ username = '', password = '', category, pathPrefix }, base, fetcher) {
  if (typeof username !== 'string' || typeof password !== 'string' ||
      /[:\p{Cc}]/u.test(username) || /[\p{Cc}]/u.test(password) || Boolean(username) !== Boolean(password))
    fail('config', 'Transmission credentials are invalid')
  if (typeof pathPrefix !== 'string' || !pathPrefix.startsWith('/') || pathPrefix === '/')
    fail('config', 'Transmission needs a completed download folder')
  const root = remoteRoot(pathPrefix)
  const url = base.pathname.endsWith('/rpc/')
    ? new URL(base.href.slice(0, -1))
    : new URL(base.pathname.endsWith('/transmission/') ? 'rpc' : 'transmission/rpc', base)
  const headers = { 'Content-Type': 'application/json' }
  if (username) headers.Authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  let session, server, probing

  async function exchange(body, failure = 'unavailable', timeout) {
    const response = await send(fetcher, url, {
      method: 'POST', timeout,
      headers: { ...headers, ...(session && { 'X-Transmission-Session-Id': session }) },
      body: JSON.stringify(body),
    }, failure)
    if (response.status === 401 || response.status === 403) fail('auth', 'Transmission rejected the connection')
    return response
  }

  function challenge(response, failure) {
    const token = response.headers.get('x-transmission-session-id')
    if (!token || !/^[\x21-\x7e]{1,256}$/.test(token)) fail(failure, 'Transmission returned an invalid session')
    session = token
  }

  const bodyFor = (modern, method, params) => modern
    ? { jsonrpc: '2.0', method: method.replaceAll('-', '_'), params, id: 1 }
    : { method, arguments: params, tag: 1 }

  async function call(modern, method, params, failure = 'unavailable', timeout) {
    const body = bodyFor(modern, method, params)
    let response = await exchange(body, failure, timeout)
    if (response.status === 409) {
      challenge(response, failure)
      response = await exchange(body, failure, timeout)
    }
    if (response.status !== 200) fail(failure, 'Transmission returned an error')
    const reply = parse(response.text, failure)
    if (modern && reply?.jsonrpc === '2.0' && reply.id === 1) {
      if (reply.error) fail(failure, 'Transmission reported an RPC error')
      if (reply.result && typeof reply.result === 'object') return reply.result
    }
    if (!modern && reply?.tag === 1 && reply.result === 'success' && reply.arguments && typeof reply.arguments === 'object')
      return reply.arguments
    fail(failure, 'Transmission returned an unexpected reply')
  }

  async function probe() {
    const request = bodyFor(true, 'session-get', { fields: ['rpc_version'] })
    let response = await exchange(request)
    if (response.status === 409) {
      challenge(response, 'unavailable')
      response = await exchange(request)
    }
    if (response.status === 200) {
      const reply = parse(response.text, 'unavailable')
      const version = reply?.result?.rpc_version
      if (reply?.jsonrpc === '2.0' && reply.id === 1 && Number.isInteger(version) && version >= 18) return true
    }
    const legacy = await call(false, 'session-get', { fields: ['rpc-version'] })
    if (legacy['rpc-version'] < 17 || !Number.isSafeInteger(legacy['rpc-version']))
      fail('config', 'Transmission 4.0 or later is required')
    return false
  }

  async function protocol() {
    if (server !== undefined) return server
    probing ??= probe().then(result => {
      server = result
      return result
    }).finally(() => { probing = undefined })
    return probing
  }

  async function lookup(modern, tag, id, fields) {
    const key = modern ? 'hash_string' : 'hashString'
    const { torrents } = await call(modern, 'torrent-get', { ...(id && { ids: [id] }), fields: [key, 'labels', ...fields] })
    if (!Array.isArray(torrents)) fail('invalid_response', 'Transmission returned an unexpected torrent list')
    const matches = torrents.filter(row => typeof row?.[key] === 'string' && TORRENT_ID.test(row[key].toLowerCase()) &&
      (id === null || id === row[key].toLowerCase()) && Array.isArray(row.labels) && row.labels.includes(tag))
    if (matches.length > 1) fail('conflict', 'More than one Transmission job matches')
    const result = matches[0]
    return result ? { id: result[key].toLowerCase(), row: result } : null
  }

  const stateFields = modern => modern
    ? ['percent_done', 'metadata_percent_complete', 'left_until_done', 'status', 'error']
    : ['percentDone', 'metadataPercentComplete', 'leftUntilDone', 'status', 'error']
  const complete = (job, modern) => job[modern ? 'metadata_percent_complete' : 'metadataPercentComplete'] === 1 &&
    job[modern ? 'left_until_done' : 'leftUntilDone'] === 0 && [0, 5, 6].includes(job.status)

  return {
    async enqueue(descriptor, tag) {
      const item = content(descriptor, ['torrent', 'magnet'])
      const modern = await protocol()
      const result = await call(modern, 'torrent-add', {
        ...(descriptor.format === 'magnet' ? { filename: item } : { metainfo: Buffer.from(item).toString('base64') }),
        [modern ? 'download_dir' : 'download-dir']: joinRemote(root, tag),
        labels: [tag, ...(category && category !== tag ? [category] : [])],
        paused: false,
      }, 'ambiguous', UPLOAD_TIMEOUT)
      if (result[modern ? 'torrent_duplicate' : 'torrent-duplicate'])
        fail('rejected', 'Transmission already has this torrent')
      const row = result[modern ? 'torrent_added' : 'torrent-added']
      const id = row?.[modern ? 'hash_string' : 'hashString']
      if (typeof id !== 'string' || !TORRENT_ID.test(id.toLowerCase())) fail('ambiguous', 'Transmission did not confirm the request')
      return id.toLowerCase()
    },

    async find(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' || !TORRENT_ID.test(externalId.toLowerCase())))
        fail('config', 'Transmission job id is invalid')
      const modern = await protocol()
      const fields = stateFields(modern)
      const job = await lookup(modern, tag, externalId?.toLowerCase() ?? null, fields)
      if (!job) return null
      if (job.row.error === 3) return { id: job.id, status: 'failed' }
      const progress = fraction(job.row[modern ? 'percent_done' : 'percentDone'])
      const active = { id: job.id, status: 'downloading', ...(progress != null && { progress }) }
      if (!complete(job.row, modern)) return active
      const directory = modern ? 'download_dir' : 'downloadDir'
      const fileStats = modern ? 'file_stats' : 'fileStats'
      const available = await lookup(modern, tag, job.id, [...fields, directory, 'files', fileStats])
      if (!available) return null
      const row = available.row
      if (row.error === 3) return { id: job.id, status: 'failed' }
      if (!complete(row, modern)) return active
      if (!Array.isArray(row.files) || !Array.isArray(row[fileStats]) || row.files.length !== row[fileStats].length)
        fail('invalid_response', 'Transmission returned an unexpected file list')
      const files = []
      for (const [index, file] of row.files.entries()) {
        if (row[fileStats][index]?.wanted !== true) continue
        const bytes = byteCount(file?.length)
        if (bytes == null) fail('invalid_response', 'Transmission returned an unexpected file length')
        if (file[modern ? 'bytes_completed' : 'bytesCompleted'] !== bytes) return active
        files.push({ path: joinRemote(row[directory], file.name), bytes })
      }
      if (!files.length) fail('invalid_response', 'Transmission reported no selected files')
      return { id: job.id, status: 'completed', progress: 1, files }
    },

    async stop(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' || !TORRENT_ID.test(externalId.toLowerCase())))
        fail('config', 'Transmission job id is invalid')
      const modern = await protocol()
      const job = await lookup(modern, tag, externalId?.toLowerCase() ?? null, ['status'])
      if (!job) return 'missing'
      if (job.row.status === 0) return 'stopped'
      await call(modern, 'torrent-stop', { ids: [job.id] })
      return 'pending'
    },
  }
}

function nzbget({ username = '', password = '', category = '' }, base, fetcher) {
  if (typeof username !== 'string' || typeof password !== 'string' ||
      /[:\p{Cc}]/u.test(username) || /[\p{Cc}]/u.test(password) || Boolean(username) !== Boolean(password))
    fail('config', 'NZBGet credentials are invalid')
  const url = new URL('jsonrpc', base)
  const headers = { 'Content-Type': 'application/json' }
  if (username) headers.Authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')

  async function call(method, params, failure, timeout) {
    const response = await send(fetcher, url, {
      method: 'POST', headers, timeout, body: JSON.stringify({ method, params, id: 1 }),
    }, failure)
    if (response.status === 401 || response.status === 403) fail('auth', 'NZBGet rejected the credentials')
    if (response.status !== 200) fail(failure, 'NZBGet returned an error')
    const envelope = parse(response.text, failure)
    if ([401, 403].includes(envelope?.error?.code)) fail('auth', 'NZBGet refused access')
    if (envelope?.id !== 1 || envelope.error || !Object.hasOwn(envelope, 'result'))
      fail(failure, 'NZBGet returned an invalid reply')
    return envelope.result
  }

  async function lookup(method, params, tag, externalId) {
    const rows = await call(method, params, 'unavailable')
    if (!Array.isArray(rows)) fail('invalid_response', 'NZBGet returned an unexpected job list')
    const matches = rows.filter(row => row?.Kind === 'NZB' && row.DupeKey === tag &&
      validNzbId(row.NZBID) && (externalId === null || String(row.NZBID) === externalId))
    if (matches.length > 1) fail('conflict', 'More than one NZBGet job matches')
    return matches[0]
  }

  return {
    async enqueue(descriptor, tag) {
      const bytes = content(descriptor, ['nzb'])
      const added = await call('append', [
        tag + '.nzb', Buffer.from(bytes).toString('base64'), category ?? '', 0,
        false, false, tag, 0, 'SCORE', false, [],
      ], 'ambiguous', UPLOAD_TIMEOUT)
      if (validNzbId(added)) return String(added)
      if (Number.isSafeInteger(added) && added <= 0) fail('rejected', 'NZBGet did not add the NZB')
      fail('ambiguous', 'NZBGet did not confirm the request')
    },

    async find(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' ||
          !/^[1-9]\d*$/.test(externalId) || !validNzbId(Number(externalId))))
        fail('config', 'NZBGet job id is invalid')
      const queued = await lookup('listgroups', [0], tag, externalId)
      if (queued) {
        const total = nzbSize(queued, 'FileSize')
        const remaining = nzbSize(queued, 'RemainingSize')
        const progress = total > 0 && Number.isFinite(remaining) ? fraction(1 - remaining / total) : undefined
        return { id: String(queued.NZBID), status: 'downloading', ...(progress != null && { progress }) }
      }

      const finished = await lookup('history', [false], tag, externalId)
      if (!finished) return null
      const id = String(finished.NZBID)
      const status = finished.Status
      if (typeof status !== 'string' || !status.includes('/'))
        fail('invalid_response', 'NZBGet returned an unexpected history status')
      if (status.startsWith('SUCCESS/')) {
        return { id, status: 'completed', progress: 1, directory: remoteRoot(finished.FinalDir || finished.DestDir) }
      }
      if (/^(?:WARNING|FAILURE|DELETED)\//.test(status)) return { id, status: 'failed' }
      fail('invalid_response', 'NZBGet returned an unexpected history status')
    },

    async stop(tag, externalId) {
      if (externalId !== null && (typeof externalId !== 'string' ||
          !/^[1-9]\d*$/.test(externalId) || !validNzbId(Number(externalId))))
        fail('config', 'NZBGet job id is invalid')
      const queued = await lookup('listgroups', [0], tag, externalId)
      if (!queued) return await lookup('history', [false], tag, externalId) ? 'stopped' : 'missing'
      if (queued.Status === 'PAUSED' && queued.ActiveDownloads === 0) return 'stopped'
      if (['QUEUED', 'DOWNLOADING'].includes(queued.Status)) {
        const accepted = await call('editqueue', ['GroupPause', '', [queued.NZBID]], 'unavailable')
        if (accepted !== true) fail('unavailable', 'NZBGet did not pause this job')
      }
      return 'pending'
    },
  }
}

const validNzbId = value => Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff
const word = value => Number.isInteger(value) && value >= -0x80000000 && value <= 0xffffffff

function nzbSize(row, key) {
  const high = row[key + 'Hi']
  const low = row[key + 'Lo']
  if (word(high) && word(low)) return (high >>> 0) * 0x100000000 + (low >>> 0)
  const megabytes = byteCount(row[key + 'MB'])
  return megabytes === undefined ? undefined : megabytes * 1024 * 1024
}

function baseUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    fail('config', 'Downloader URL is invalid')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    fail('config', 'Downloader URL is invalid')
  url.pathname = url.pathname.replace(/\/+$/, '') + '/'
  return url
}

function jobTag(tag) {
  if (typeof tag !== 'string' || !TAG.test(tag)) fail('config', 'Job tag is invalid')
  return tag
}

function content(descriptor, formats) {
  const { format, data } = descriptor ?? {}
  if (!formats.includes(format)) fail('unsupported', 'Downloader does not accept this format')
  if (format === 'magnet') {
    if (typeof data !== 'string' || !/^magnet:\?/i.test(data) || data.length > MAGNET_LIMIT || /[\0-\x1f]/.test(data))
      fail('unsupported', 'Magnet link is invalid')
    return data
  }
  const bytes =
    data instanceof Uint8Array
      ? data
      : format === 'nzb' && typeof data === 'string' && /^﻿?\s*</.test(data)
        ? new TextEncoder().encode(data)
        : fail('unsupported', 'Download file is invalid')
  if (!bytes.byteLength || bytes.byteLength > UPLOAD_LIMIT[format]) fail('unsupported', 'Download file size is invalid')
  return bytes
}

async function send(fetcher, url, { timeout = REQUEST_TIMEOUT, ...init } = {}, failure = 'unavailable') {
  let response
  try {
    response = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeout) })
  } catch {
    fail(failure, 'Downloader did not respond')
  }
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {})
    fail(failure, 'Downloader redirected the request')
  }
  if (response.status >= 500) {
    await response.body?.cancel().catch(() => {})
    fail(failure, 'Downloader returned a server error')
  }
  return { status: response.status, headers: response.headers, text: await readText(response, failure) }
}

async function readText(response, failure) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > RESPONSE_LIMIT) {
        await reader.cancel().catch(() => {})
        fail(failure, 'Downloader response is too large')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof DownloaderError) throw error
    fail(failure, 'Downloader response was interrupted')
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parse(text, failure) {
  try {
    return JSON.parse(text)
  } catch {
    fail(failure, 'Downloader returned an unreadable response')
  }
}

function fraction(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined
}

function byteCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function remoteRoot(value) {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    /[\0-\x1f]/.test(value) ||
    !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value) ||
    value.split(/[\\/]/).some((part) => part === '.' || part === '..')
  )
    fail('unsafe_path', 'Downloader reported an unsafe path')
  return value.replace(/(?<=[^:\\/])[\\/]+$/, '')
}

function joinRemote(root, name) {
  const parts = typeof name === 'string' ? name.split('/') : ['']
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\0-\x1f\\]/.test(part)))
    fail('unsafe_path', 'Downloader reported an unsafe path')
  const prefix = remoteRoot(root)
  return (/[\\/]$/.test(prefix) ? prefix : prefix + '/') + parts.join('/')
}
