import { lookup } from 'node:dns/promises'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { check } from './common.mjs'

const reserved = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) reserved.addSubnet(address, bits)
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]])
  reserved.addSubnet(address, bits, 'ipv6')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

export function podcastAddressAllowed(address) {
  if (isIP(address) === 4) return !reserved.check(address)
  return isIP(address) === 6 && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
}

export function podcastHttp(allowed = new Set()) {
  for (const value of allowed) {
    const url = new URL(value)
    check(['http:', 'https:'].includes(url.protocol) && url.origin === value, 500, 'Invalid podcast origin')
  }

  async function open(url, headers, signal) {
    check(!url.username && !url.password && url.href.length <= 4096)
    const trusted = allowed.has(url.origin)
    check(trusted || (url.protocol === 'https:' && !url.port), 403, 'Use a public HTTPS podcast feed')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const addresses = await lookup(host, { all: true, order: 'ipv4first' })
    signal.throwIfAborted()
    check(addresses.length && (trusted || addresses.every(row => podcastAddressAllowed(row.address))),
      403, 'Podcast host unavailable')
    const { address, family } = addresses[0]
    const send = url.protocol === 'https:' ? https : http
    return new Promise((resolve, reject) => {
      // Pin the checked address while preserving the original HTTP host and TLS name.
      const req = send(url, {
        agent: false, signal, family, autoSelectFamily: false,
        lookup: (_, __, callback) => callback(null, address, family),
        headers: { 'User-Agent': 'Enve-Library/1', 'Accept-Encoding': 'identity', ...headers },
      }, resolve)
      req.setTimeout(20000, () => req.destroy(new Error('Podcast request timed out')))
      req.on('error', reject)
      req.end()
    })
  }

  return async (source, headers, signal) => {
    let url = new URL(source)
    for (let i = 0; i <= 5; i++) {
      const response = await open(url, headers, signal)
      response.on('error', () => {})
      if (![301, 302, 303, 307, 308].includes(response.statusCode)) return { response, url }
      response.destroy()
      check(response.headers.location, 502)
      const next = new URL(response.headers.location, url)
      check(allowed.has(url.origin) || !allowed.has(next.origin), 403)
      if (url.origin !== next.origin) headers = headers.Range ? { Range: headers.Range } : {}
      url = next
    }
    check(false, 502, 'Too many podcast redirects')
  }
}
