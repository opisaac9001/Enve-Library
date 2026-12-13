<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { History } from '@lucide/vue'
import type { ClubArchive, ClubRead } from '@bookorbit/types'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import ClubDiscussion from './ClubDiscussion.vue'
import { clubRequest } from './useClubs'
const props = defineProps<{ clubId: number; host: boolean }>()
const { coverUrl } = useCoverVersions()
const page = ref<ClubArchive>()
const selection = ref<ClubRead>()
const error = ref('')
const busy = ref(false)
const checkpoint = ref(0)
const message = ref('')
const path = '/' + props.clubId + '/archive'
async function load(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch {
    selection.value = undefined
    error.value = 'Could not open this discussion. Refresh the club to try again.'
  } finally {
    busy.value = false
  }
}
function browse(before?: number) {
  return load(async () => {
    const next = await clubRequest<ClubArchive>(path + (before ? '?before=' + before : ''))
    page.value = { picks: [...(page.value?.picks ?? []), ...next.picks], next: next.next }
  })
}
onMounted(() => browse())
function more() {
  void browse(page.value?.next ?? undefined)
}
function select(point: number) {
  checkpoint.value = point
}
function open(pickId: number) {
  return load(async () => {
    selection.value = await clubRequest<ClubRead>(path + '/' + pickId)
    select(0)
  })
}
function update(action: string, data: object) {
  const pickId = selection.value!.id
  return load(async () => {
    await clubRequest('/' + props.clubId + '/' + action, { pickId, ...data })
    const read = await clubRequest<ClubRead>(path + '/' + pickId)
    selection.value = read
    if (checkpoint.value > Math.max(read.offline, read.progress)) select(0)
  })
}
function offline(point: number) {
  return update('checkpoint', { checkpoint: point })
}
function remove(messageId: number) {
  return update('remove-post', { messageId })
}
</script>
<template>
  <section v-if="error || page?.picks.length || page?.next" class="min-w-0 space-y-4">
    <h3 class="flex items-center gap-2 font-serif text-xl font-semibold"><History :size="20" />Past reads</h3>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="flex items-start gap-4 overflow-x-auto pb-3">
      <button
        v-for="pick in page?.picks"
        :key="pick.id"
        class="w-28 shrink-0 space-y-2 text-left text-sm hover:text-primary"
        :disabled="busy"
        :aria-pressed="pick.id === selection?.id"
        @click="open(pick.id)"
      >
        <span class="hearth-cover relative block aspect-[2/3] w-full overflow-hidden">
          <BookCoverArtwork :src="coverUrl(pick.bookId)" :has-cover="true" :title="pick.title" author-line="" :seed="'book' + pick.bookId" />
        </span>
        <span class="line-clamp-2 break-words font-medium">{{ pick.title }}</span>
        <time v-if="pick.closedAt" class="block text-xs text-muted-foreground" :datetime="pick.closedAt">{{
          new Date(pick.closedAt).toLocaleDateString()
        }}</time>
      </button>
      <button v-if="page?.next" :disabled="busy" class="min-h-11 shrink-0 self-center rounded-full border border-input px-4 text-sm" @click="more">
        More reads
      </button>
    </div>
    <template v-if="selection">
      <p class="break-words text-sm">
        Archived discussion · <RouterLink class="font-semibold text-primary" :to="'/book/' + selection.bookId">{{ selection.title }}</RouterLink>
      </p>
      <ClubDiscussion
        :club-id="clubId"
        :key="selection.id"
        v-model="message"
        archived
        :current="selection"
        :host="host"
        :busy="busy"
        :checkpoint="checkpoint"
        @select="select"
        @offline="offline"
        @remove="remove"
      />
    </template>
  </section>
</template>
