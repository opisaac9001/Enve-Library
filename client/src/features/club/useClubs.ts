import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ClubRoom, ClubSummary, BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useAuth } from '@/features/auth/composables/useAuth'

export async function clubRequest<T>(path: string, body?: object): Promise<T> {
  const res = await api(
    '/api/v1/clubs' + path,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' },
  )
  if (!res.ok)
    throw new Error(
      res.status === 403
        ? 'You don’t have access to this action.'
        : res.status === 409
          ? 'The club has changed or this already exists. Refresh and try again.'
          : res.status === 404
            ? 'Club, invitation or book unavailable.'
            : 'Check your details and try again.',
    )
  return res.status === 204 ? (undefined as T) : res.json()
}

export function useClubs(bookId?: number) {
  const route = useRoute()
  const router = useRouter()
  const { user } = useAuth()
  const list = ref<ClubSummary[]>([])
  const room = ref<ClubRoom>()
  const current = computed(() => room.value?.current)
  const name = ref('')
  const code = ref('')
  const invitation = ref('')
  const busy = ref(false)
  const error = ref('')
  const message = ref('')
  const checkpoint = ref(0)
  const finishBy = ref('')
  const proposal = ref<Pick<BookDetail, 'id' | 'title'>>()
  const replacing = ref<number>()
  let generation = 0
  let identity = 0
  async function run(action: () => Promise<void>) {
    if (busy.value) return
    const session = identity
    busy.value = true
    error.value = ''
    try {
      await action()
    } catch (e) {
      if (session !== identity) return
      error.value = e instanceof Error ? e.message : 'Could not load Book Clubs.'
    } finally {
      if (session === identity) busy.value = false
    }
  }
  async function load(id: number) {
    const ticket = ++generation
    const next = await clubRequest<ClubRoom>('/' + id)
    if (ticket !== generation) return
    if (bookId && next.current?.bookId !== bookId) {
      room.value = undefined
      return
    }
    if (room.value?.id !== id || room.value?.current?.id !== next.current?.id) {
      checkpoint.value = 0
      message.value = ''
      replacing.value = undefined
      finishBy.value = ''
    }
    if (room.value?.id !== id || !next.host) invitation.value = ''
    const membership = list.value.find((item) => item.id === id)
    if (membership) membership.host = next.host
    room.value = next
    if (checkpoint.value > Math.max(current.value?.progress ?? 0, current.value?.offline ?? 0)) selectCheckpoint(0)
  }
  function choose(id: number) {
    return run(() => load(id))
  }
  function changeClub(event: Event) {
    void choose(Number((event.target as HTMLSelectElement).value))
  }
  function selectCheckpoint(point: number) {
    if (point === checkpoint.value) return
    checkpoint.value = point
    message.value = ''
  }
  function refresh() {
    if (room.value) return choose(room.value.id)
  }
  watch(
    () => user.value?.id,
    (id) => {
      ++identity
      const ticket = ++generation
      busy.value = false
      name.value = ''
      error.value = ''
      replacing.value = undefined
      finishBy.value = ''
      list.value = []
      room.value = undefined
      invitation.value = ''
      proposal.value = undefined
      message.value = ''
      code.value = ''
      if (!id) return
      void run(async () => {
        const memberships = await clubRequest<ClubSummary[]>(bookId ? '/reading/' + bookId : '')
        if (ticket !== generation) return
        list.value = memberships
        if (list.value.length) await load(list.value.find((item) => item.id === Number(route.query.club))?.id ?? list.value[0]!.id)
      })
    },
    { immediate: true },
  )
  watch(
    () => [route.query.book, user.value?.id],
    async (_, __, cleanup) => {
      proposal.value = undefined
      const book = Number(route.query.book)
      if (bookId || !user.value || !Number.isSafeInteger(book) || book <= 0) return
      const controller = new AbortController()
      cleanup(() => controller.abort())
      try {
        const res = await api('/api/v1/books/' + book, { signal: controller.signal })
        if (!res.ok) throw new Error()
        const detail: BookDetail = await res.json()
        if (!controller.signal.aborted) proposal.value = { id: book, title: detail.title }
      } catch {
        if (!controller.signal.aborted) error.value = 'This book is unavailable.'
      }
    },
    { immediate: true },
  )

  async function enter(path: string, body: object) {
    const session = identity
    const { id } = await clubRequest<{ id: number }>(path, body)
    if (session !== identity) return
    name.value = ''
    code.value = ''
    const memberships = await clubRequest<ClubSummary[]>('')
    if (session !== identity) return
    list.value = memberships
    await load(id)
  }
  function create() {
    return run(() => enter('', { name: name.value.trim() }))
  }
  function join() {
    return run(() => enter('/join', { code: code.value.trim() }))
  }
  function invite() {
    return run(async () => {
      const session = identity
      const result = await clubRequest<{ code: string }>('/' + room.value!.id + '/invite', {})
      if (session === identity) invitation.value = result.code
    })
  }
  function change(action: string, payload: object, done?: () => void) {
    const id = room.value!.id
    return run(async () => {
      const session = identity
      await clubRequest('/' + id + '/' + action, payload)
      if (session !== identity) return
      done?.()
      await load(id)
    })
  }
  function dismiss() {
    void router.replace({ name: 'clubs' })
  }
  function nominate() {
    return change('nominate', { bookId: proposal.value!.id }, dismiss)
  }
  function vote(pickId: number) {
    return change('vote', { pickId })
  }
  function start(pickId: number) {
    if (current.value && replacing.value !== pickId) {
      replacing.value = pickId
      return
    }
    const date = finishBy.value ? new Date(finishBy.value + 'T23:59:59').toISOString() : undefined
    return change('start', { pickId, finishBy: date, expectedCurrentPickId: current.value?.id ?? null })
  }
  function transfer(userId: number) {
    return change('transfer', { userId }, () => {
      invitation.value = ''
      if (room.value) room.value.host = false
      const membership = list.value.find((item) => item.id === room.value?.id)
      if (membership) membership.host = false
    })
  }
  function plan(startsAt: string, point: number) {
    return change('meeting', { pickId: current.value!.id, startsAt, checkpoint: point })
  }
  function attend() {
    const meeting = current.value!.meeting!
    return change('attend', { pickId: current.value!.id, meetingId: meeting.id, attending: !meeting.attending })
  }
  function cancelMeeting() {
    return change('cancel', { pickId: current.value!.id, meetingId: current.value!.meeting!.id })
  }
  function finish() {
    return change('finish', { pickId: current.value!.id })
  }
  function leave() {
    return run(async () => {
      const id = room.value!.id
      const session = identity
      await clubRequest('/' + id + '/leave', {})
      if (session !== identity) return
      room.value = undefined
      list.value = list.value.filter((item) => item.id !== id)
      if (list.value[0]) await load(list.value[0].id)
    })
  }
  function offline(point: number) {
    return change('checkpoint', { pickId: current.value!.id, checkpoint: point })
  }
  function removePost(messageId: number) {
    return change('remove-post', { pickId: current.value!.id, messageId })
  }
  function post() {
    return change('discuss', { pickId: current.value!.id, body: message.value.trim(), checkpoint: checkpoint.value }, () => {
      message.value = ''
    })
  }
  return {
    plan,
    attend,
    cancelMeeting,
    finish,
    leave,
    offline,
    removePost,
    changeClub,
    selectCheckpoint,
    list,
    room,
    current,
    busy,
    name,
    code,
    invitation,
    error,
    message,
    checkpoint,
    finishBy,
    proposal,
    replacing,
    refresh,
    create,
    join,
    invite,
    dismiss,
    nominate,
    vote,
    start,
    transfer,
    post,
  }
}
