import { execFile, spawnSync } from 'node:child_process'
import { check } from './common.mjs'

function installedVoices() {
  const result = spawnSync('espeak-ng', ['--voices'], { encoding: 'utf8', timeout: 3000 })
  if (result.status !== 0) return []
  const languages = new Map()
  for (const line of result.stdout.split('\n')) {
    const [, language, , name] = line.trim().split(/\s+/)
    if (name && /^[a-z][a-z0-9-]{1,39}$/.test(language) && !languages.has(language))
      languages.set(language, { id: 'server:' + language, language, name: name.replaceAll('_', ' ') })
  }
  return [...languages.values()]
}

export const serverVoices = installedVoices()
let active = 0

export async function renderSpeech(res, voiceId, text) {
  check(serverVoices.length, 503, 'Server speech is unavailable')
  const voice = serverVoices.find(item => item.id === voiceId)
  check(voice)
  check(active < 4, 429, 'All voices are busy. Try again shortly.')
  const controller = new AbortController()
  const stop = () => controller.abort()
  res.once('close', stop)
  active++
  try {
    const wav = await new Promise((resolve, reject) => {
      const process = execFile('espeak-ng', ['-v', voice.language, '-b', '1', '--stdin', '--stdout'],
        { signal: controller.signal, timeout: 8000, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' },
        (error, output) => error ? reject(error) : resolve(output))
      process.stdin.on('error', reject)
      process.stdin.end(text.replaceAll('[[', ' ').replace(/\s+/gu, ' '))
    }).catch(() => null)
    check(wav?.length > 44 && wav.toString('ascii', 0, 4) === 'RIFF' &&
      wav.toString('ascii', 8, 12) === 'WAVE' && wav.toString('ascii', 36, 40) === 'data', 502, 'Speech failed')
    // The engine writes placeholder lengths to non-seekable stdout.
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.writeUInt32LE(wav.length - 44, 40)
    res.setHeader('Content-Type', 'audio/wav')
    res.setHeader('Content-Length', wav.length)
    res.end(wav)
  } finally {
    active--
    res.off('close', stop)
  }
}
