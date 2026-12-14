import { SaxesParser } from 'saxes'
import { check, digest } from './common.mjs'

function plain(value, limit) {
  return (value ?? '').replace(/<[^<>]{0,1024}>/g, ' ').replace(/&(?:amp|quot|apos|lt|gt|nbsp);/g,
    entity => ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' })[entity])
    .replace(/\s+/g, ' ').trim().slice(0, limit)
}

function duration(value) {
  if (!/^\d{1,7}(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(value)) return null
  const seconds = value.split(':').reduce((total, field) => total * 60 + Number(field), 0)
  return seconds > 0 && seconds <= 604800 ? Math.round(seconds * 1000) : null
}

function episode(item, base) {
  if (!item.audio) return
  let link
  try { link = new URL(item.audio, base) } catch { return }
  link.hash = ''
  if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password || link.href.length > 4096) return
  const title = plain(item.title, 512)
  if (!title) return
  const date = Date.parse(item.pubdate || item.published || item.updated)
  return {
    identity: digest(item.guid || item.id || link.href), url: link.href, title,
    description: plain(item.description || item['itunes:summary'] || item.summary || item.content, 4000),
    durationMs: duration(item['itunes:duration']),
    publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
  }
}

export function podcastFeed(xml, base) {
  const show = Object.create(null)
  const episodes = []
  const seen = new Set()
  const urls = new Set()
  const stack = []
  let item, depth, text = ''
  const parser = new SaxesParser()
  parser.on('doctype', () => check(false, 422, 'Feed document types are unsupported'))
  parser.on('error', () => check(false, 422, 'Invalid XML feed'))
  parser.on('opentag', ({ name, attributes }) => {
    name = name.toLowerCase()
    stack.push(name)
    check(stack.length <= 64, 422, 'Feed nesting limit exceeded')
    if (stack.length === 1 && name === 'feed') depth = 1
    if (stack.length === 2 && stack[0] === 'rss' && name === 'channel') depth = 2
    if (!depth || stack[depth - 1] !== (depth === 1 ? 'feed' : 'channel')) return
    if (stack.length === depth + 1 && (name === 'item' || name === 'entry')) item = Object.create(null)
    if (stack.length === depth + (item ? 2 : 1)) text = ''
    if (!item || item.audio || stack.length !== depth + 2) return
    const type = attributes.type?.toLowerCase()
    if (type && !type.startsWith('audio/') && type !== 'application/octet-stream') return
    if (name === 'enclosure' || (name === 'media:content' && (type?.startsWith('audio/') || attributes.medium === 'audio')))
      item.audio = attributes.url?.trim()
    if (name === 'link' && attributes.rel === 'enclosure') item.audio = attributes.href?.trim()
  })
  function append(value) {
    if (text.length < 16384) text += value.slice(0, 16384)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    const name = stack.pop()
    if (!depth) return
    if (stack.length < depth) {
      depth = undefined
      return
    }
    if (item && stack.length === depth) {
      const entry = episode(item, base)
      if (entry && !seen.has(entry.identity) && !urls.has(entry.url)) {
        seen.add(entry.identity)
        urls.add(entry.url)
        episodes.push(entry)
      }
      item = null
    } else if (stack.length === depth + (item ? 1 : 0) && name !== 'audio') {
      const target = item || show
      target[name] ||= text.trim()
    }
  })
  parser.write(xml).close()
  const title = plain(show.title, 300)
  check(title && episodes.length, 422, 'Use an RSS or Atom feed with playable audio episodes')
  episodes.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''))
  return {
    title, author: plain(show['itunes:author'] || show.author || show.managingeditor, 200),
    description: plain(show.description || show.subtitle || show['itunes:summary'], 2000),
    episodes: episodes.slice(0, 2000),
  }
}
