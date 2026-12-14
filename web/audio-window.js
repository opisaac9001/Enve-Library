const STAGING_RETRY_MS = 200
const BUSY_RETRY_MS = 500
const MAX_ATTEMPTS = 150

export function windowStartMs(assetSec, durationMs) {
  return Math.floor(Math.min(assetSec * 1000, durationMs - 1) / 60000) * 60000
}

export async function fetchAudioWindow({ api, jsonBody, wait, path, startMs, signal }) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const res = await api(path + '/compatible/window', { method: 'POST', ...jsonBody({ startMs }), signal })
    if (res.status === 202 || res.status === 429) {
      await res.body?.cancel()
      await wait(res.status === 202 ? STAGING_RETRY_MS : BUSY_RETRY_MS, signal)
      continue
    }
    if (res.status === 204) return { full: true }
    if (res.status === 200 && res.headers.get('Content-Type')?.startsWith('audio/mpeg')) {
      const blob = await res.blob()
      signal.throwIfAborted()
      return blob.size ? { url: URL.createObjectURL(blob) } : { failed: true }
    }
    await res.body?.cancel()
    return { failed: true }
  }
  return { failed: true }
}
