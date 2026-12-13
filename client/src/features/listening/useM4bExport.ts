import { onScopeDispose, ref, watch } from 'vue'
import type { M4bExport } from '@bookorbit/types'
import { api, getSessionGeneration } from '@/lib/api'
import { downloadFromUrl } from '@/lib/download'
import { useAuth } from '@/features/auth/composables/useAuth'

export function useM4bExport(bookId: number) {
  const { user } = useAuth()
  const path = '/api/v1/audiobooks/' + bookId + '/export-m4b'
  const job = ref<M4bExport>()
  const busy = ref(false)
  const error = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  function reset() {
    clearTimeout(timer)
    request?.abort()
    request = undefined
    job.value = undefined
    busy.value = false
    error.value = ''
  }
  watch(() => user.value?.id, reset, { flush: 'sync' })
  onScopeDispose(reset)

  async function run(action: 'start' | 'cancel' | 'status' | 'download') {
    clearTimeout(timer)
    request?.abort()
    const controller = new AbortController()
    request = controller
    const session = getSessionGeneration()
    const valid = () => !controller.signal.aborted && session === getSessionGeneration()
    const current = job.value
    const url = current ? path + '/' + current.id : path
    busy.value = action !== 'status'
    error.value = ''
    try {
      const res = await api(action === 'start' ? path : url, {
        method: action === 'start' ? 'POST' : action === 'cancel' ? 'DELETE' : 'GET',
        signal: controller.signal,
        cache: 'no-store',
      })
      if (!valid()) return
      if (!res.ok) {
        if (res.status === 404 || res.status === 403) job.value = undefined
        if (action === 'cancel' && res.status === 404) return
        error.value =
          res.status === 429
            ? 'Another export is running. Try again shortly.'
            : res.status === 404
              ? 'This export expired. Start a new one.'
              : res.status === 403
                ? 'This account cannot download this book.'
                : res.status === 413
                  ? 'This recording is too large to export.'
                  : 'Could not reach your export. Try again.'
        return
      }
      if (action === 'cancel') {
        job.value = undefined
        return
      }
      const next: M4bExport = await res.json()
      if (!valid()) return
      if (next.status === 'failed') {
        job.value = undefined
        error.value = 'Could not prepare the recording. Check the audio files and free space on the server.'
        return
      }
      job.value = next
      if (next.status === 'preparing') {
        timer = setTimeout(() => {
          if (valid()) void run('status')
        }, 2500)
      } else if (action === 'download') {
        await downloadFromUrl(url + '/download', next.filename)
        if (valid()) job.value = undefined
      }
    } catch {
      if (valid()) error.value = 'Connection interrupted. Try again.'
    } finally {
      if (valid()) busy.value = false
    }
  }
  return { busy, error, job, start: () => run('start'), cancel: () => run('cancel'), download: () => run('download'), retry: () => run('status') }
}
