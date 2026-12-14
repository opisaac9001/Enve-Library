import { constants, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, opendir, realpath, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { HTTPError } from '../vendor/club/http.mjs'
import { check } from './common.mjs'

export const directId = 'enve-http'
const job = /^enve-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const scratchName = /^\.(enve-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-[\w-]+$/
const supported = new Set(['epub', 'pdf', 'cbz', 'cbr', 'cb7', 'mobi', 'azw', 'azw3', 'fb2', 'm4b', 'm4a', 'mp3', 'opus', 'flac', 'ogg', 'aac', 'wav'])
const limit = 1024 ** 3 - 64 * 1024
const idleMs = 30000
const filename = (title, extension) => {
  const clean = title.normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ')
    .slice(0, 55).replace(/^[ .]+|[ .]+$/g, '')
  return (clean || 'Publication') + '.' + extension
}

const error = (status, message, terminal = true) => Object.assign(new HTTPError(status, message), { terminal })

export function directDownloader(directory, maxBytes = limit, { fetcher = fetch } = {}) {
  check(Number.isSafeInteger(maxBytes) && maxBytes >= 1 && maxBytes <= limit)
  const root = resolve(directory)
  const active = new Set()
  const source = { id: directId, pathPrefix: root, localRoot: root }
  let initialized

  async function workspace() {
    initialized ??= (async () => {
      await mkdir(root, { recursive: true, mode: 0o700 })
      const row = await lstat(root)
      check(row.isDirectory(), 500, 'Direct download staging is unavailable')
      return realpath(root)
    })().catch(cause => {
      initialized = undefined
      throw cause
    })
    return initialized
  }

  async function destinationExists(path) {
    try {
      const row = await lstat(path)
      if (!row.isDirectory()) throw error(422, 'The staged download is unavailable')
      return true
    } catch (cause) {
      if (cause.code === 'ENOENT') return false
      throw cause
    }
  }

  async function download(descriptor, title, temp, parentSignal, progress) {
    const { url, format, bytes, headers } = descriptor
    check(supported.has(format), 415, 'The source offered an unsupported publication')
    if (bytes != null && bytes > maxBytes) throw error(413, 'This publication exceeds the direct download limit')
    const idle = new AbortController()
    const timeout = AbortSignal.timeout(30 * 60 * 1000)
    const signal = AbortSignal.any([parentSignal, idle.signal, timeout])
    let timer
    const rearm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => idle.abort(), idleMs).unref()
    }
    let response
    try {
      rearm()
      response = await fetcher(url, {
        method: 'GET', credentials: 'omit', redirect: 'manual', signal,
        headers: { ...headers, 'Accept-Encoding': 'identity' },
      })
      if (response.status >= 300 && response.status < 400)
        throw error(422, 'The publication redirected. Configure the source to offer a direct link')
      if (response.status === 401 || response.status === 403)
        throw error(403, 'The source denied access to this publication')
      if (response.status === 404 || response.status === 410)
        throw error(404, 'The source no longer offers this publication')
      if (response.status !== 200 || !response.body)
        throw error(502, 'Could not retrieve the publication from the source', false)
      const encoding = response.headers.get('content-encoding')
      if (encoding && encoding.trim().toLowerCase() !== 'identity')
        throw error(415, 'The source sent a compressed HTTP response')
      const raw = response.headers.get('content-length')
      const declared = raw === null ? null : Number(raw)
      if (declared !== null && (!Number.isSafeInteger(declared) || declared < 1))
        throw error(422, 'The source reported an invalid publication size')
      if (declared > maxBytes) throw error(413, 'This publication exceeds the direct download limit')

      const total = declared ?? bytes
      let count = 0
      await pipeline(Readable.fromWeb(response.body), new Transform({
        transform(chunk, _, done) {
          rearm()
          count += chunk.length
          if (count > maxBytes) return done(error(413, 'This publication exceeds the direct download limit'))
          try {
            if (total) progress(Math.min(count / total, 1))
          } catch (cause) {
            return done(cause)
          }
          done(null, chunk)
        },
      }), createWriteStream(join(temp, filename(title, format)), {
        flags: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode: 0o600,
      }), { signal })
      if (!count || (declared !== null && count !== declared))
        throw error(502, 'The publication download ended early', false)
    } catch (cause) {
      if (cause instanceof HTTPError) throw cause
      if (cause.code === 'ENOSPC') throw error(507, 'Enve has insufficient space for the publication', false)
      throw error(502, 'The publication download was interrupted', false)
    } finally {
      clearTimeout(timer)
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {})
    }
  }

  async function fetchJob(tag, title, getDescriptor, signal, progress) {
    check(job.test(tag))
    active.add(tag)
    let temp
    try {
      const staging = await workspace()
      const path = join(staging, tag)
      if (!await destinationExists(path)) {
        const descriptor = await getDescriptor()
        signal.throwIfAborted()
        temp = await mkdtemp(join(staging, '.' + tag + '-'))
        await download(descriptor, title, temp, signal, progress)
        await rename(temp, path)
        temp = null
      }
      return { id: tag, directory: join(root, tag), status: 'completed' }
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
      active.delete(tag)
    }
  }

  async function tidy(keeping) {
    const staging = await workspace()
    for await (const entry of await opendir(staging)) {
      const scratch = scratchName.exec(entry.name)?.[1]
      const tag = scratch ?? (job.test(entry.name) ? entry.name : null)
      if (tag && !active.has(tag) && (scratch || !keeping.has(tag.slice(5))))
        await rm(join(staging, entry.name), { recursive: true, force: true })
    }
  }

  async function discard(tag) {
    check(job.test(tag) && !active.has(tag), 409, 'The publication is still being downloaded')
    await rm(join(await workspace(), tag), { recursive: true, force: true })
  }

  return { source, fetchJob, tidy, discard }
}
