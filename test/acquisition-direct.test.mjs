import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { directDownloader } from '../lib/acquisition-direct.mjs'

const tag = 'enve-79cede1d-f963-452b-8b6f-e36d4a09df21'
const descriptor = { format: 'epub', url: 'https://source.example/releases/selected?secret=fixture', headers: { authorization: 'Bearer fixture' } }
const signal = new AbortController().signal

async function storage(t) {
  const path = await mkdtemp(join(tmpdir(), 'enve-direct-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('direct downloads stream to a private staging directory and recover a completed file after restart', async t => {
  const path = await storage(t)
  const releases = []
  const bytes = Buffer.from('One published book')
  const fetcher = async (url, request) => {
    releases.push(url)
    assert.equal(request.redirect, 'manual')
    assert.equal(request.credentials, 'omit')
    assert.equal(request.headers.authorization, 'Bearer fixture')
    return new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } })
  }
  const download = directDownloader(path, 64, { fetcher })
  const result = await download.fetchJob(tag, ' An / Embedded Title. ', async () => descriptor, signal, () => {})
  assert.equal(result.directory, join(path, tag))
  assert.deepEqual(await readdir(result.directory), ['An Embedded Title.epub'])
  assert.deepEqual(await readFile(join(result.directory, 'An Embedded Title.epub')), bytes)
  const restarted = directDownloader(path, 64, { fetcher })
  await restarted.tidy(new Set([tag.slice(5)]))
  assert.deepEqual(await restarted.fetchJob(tag, 'Changed', () => assert.fail('already downloaded'), signal, () => {}), result)
  assert.equal(releases.length, 1)
  const other = 'enve-88cede1d-f963-452b-8b6f-e36d4a09df21'
  await restarted.fetchJob(other, 'Other book', async () => descriptor, signal, () => {})
  await restarted.discard(tag)
  assert.deepEqual(await readdir(path), [other])
  await restarted.tidy(new Set())
  assert.deepEqual(await readdir(path), [])
})

test('redirects, encoded replies, oversized and interrupted transfers never commit staged books', async t => {
  const path = await storage(t)
  for (const [reply, status] of [
    [() => new Response('', { status: 302, headers: { location: 'http://elsewhere/' } }), 422],
    [() => new Response('compressed', { headers: { 'Content-Encoding': 'gzip' } }), 415],
    [() => new Response('declared too large', { headers: { 'Content-Length': '65' } }), 413],
    [() => new Response('X'.repeat(65)), 413],
    [() => new Response('truncated', { headers: { 'Content-Length': '60' } }), 502],
    [() => new Response(new ReadableStream({ start(c) { c.error(new Error('fixture private locator')) } })), 502],
  ]) {
    const service = directDownloader(path, 64, { fetcher: reply })
    await assert.rejects(service.fetchJob(tag, 'Title', async () => descriptor, signal, () => {}), error =>
      error.status === status && !error.message.includes('fixture'))
    assert.deepEqual(await readdir(path), [])
  }
})
