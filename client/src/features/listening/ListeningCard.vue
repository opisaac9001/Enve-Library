<script setup lang="ts">
import { computed } from 'vue'
import { Headphones, RotateCcw } from '@lucide/vue'
import type { ListeningBook } from '@bookorbit/types'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import AddToQueue from '@/features/discovery/AddToQueue.vue'
import { listeningTime } from './useListening'

const props = defineProps<{ book: ListeningBook; featured?: boolean }>()
const { coverUrl } = useCoverVersions()
const progress = computed(() => props.book.progress)
const finished = computed(() => (progress.value?.percentage ?? 0) >= 100)
const action = computed(() => (finished.value ? 'Listen again' : progress.value?.percentage ? 'Resume' : 'Listen'))
const reader = computed(() => ({
  name: 'reader',
  params: { bookId: props.book.bookId, fileId: props.book.fileId },
  query: { format: props.book.format, ...(finished.value ? { at: '0' } : {}) },
}))
const recap = computed(() => {
  const value = progress.value
  if (!value?.positionMs || value.percentage >= 100 || props.book.durationMs === null) return null
  return Math.min(30, Math.floor((value.positionMs - (value.chapterStartMs ?? 0)) / 1000))
})
const remaining = computed(() => {
  const ms = progress.value?.positionMs
  if (ms == null || props.book.durationMs == null) return null
  return listeningTime(props.book.durationMs - ms)
})
</script>

<template>
  <article
    class="flex min-w-0 gap-4"
    :class="featured ? 'flex-col sm:flex-row sm:items-center sm:gap-8 sm:pr-4' : 'items-start border-t border-border pt-5'"
  >
    <RouterLink
      :to="'/book/' + book.bookId"
      :aria-label="'Details for ' + book.title"
      class="relative block aspect-square shrink-0 overflow-hidden rounded-xl shadow-md"
      :class="featured ? 'mx-auto w-40 sm:w-[36%] sm:max-w-60' : 'w-[28%] max-w-28'"
    >
      <BookCoverArtwork
        :src="coverUrl(book.bookId, featured ? 'display' : 'thumbnail', undefined, 'audio')"
        :has-cover="book.hasCover"
        :title="book.title"
        :author-line="book.authors.join(', ')"
        :seed="'book' + book.bookId"
      />
    </RouterLink>
    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <p v-if="featured" class="text-xs font-semibold uppercase tracking-[.14em] text-primary">Continue listening</p>
      <h3 class="line-clamp-2 font-serif leading-tight font-semibold" :class="featured ? 'text-3xl tracking-tight sm:text-4xl' : 'text-xl'">
        <RouterLink :to="'/book/' + book.bookId" class="hover:text-primary">{{ book.title }}</RouterLink>
      </h3>
      <div class="line-clamp-3 text-sm text-muted-foreground">
        <p v-if="book.authors.length">{{ book.authors.join(', ') }}</p>
        <p v-if="book.narrators.length">Read by {{ book.narrators.join(', ') }}</p>
      </div>
      <div v-if="progress" class="space-y-1.5 text-sm">
        <p v-if="progress.chapter" class="truncate font-medium">{{ progress.chapter }}</p>
        <div class="h-1.5 overflow-hidden rounded-full bg-muted">
          <div class="h-full rounded-full bg-primary" :style="{ width: progress.percentage + '%' }" />
        </div>
        <div class="flex flex-wrap justify-between gap-x-2 text-xs tabular-nums text-muted-foreground">
          <span>{{ Math.round(progress.percentage) }}%</span><span v-if="remaining">{{ remaining }} left</span>
        </div>
        <p
          v-if="featured && progress.chapterEndMs != null && progress.positionMs != null && progress.chapterEndMs > progress.positionMs"
          class="text-xs text-muted-foreground"
        >
          {{ listeningTime(progress.chapterEndMs - progress.positionMs) }} left in this chapter
        </p>
      </div>
      <p v-else class="text-xs text-muted-foreground">
        {{ book.tracks }} {{ book.tracks === 1 ? 'track' : 'tracks'
        }}<template v-if="book.durationMs"> · {{ listeningTime(book.durationMs) }}</template>
      </p>
      <div class="mt-auto flex flex-wrap items-center gap-1 pt-1">
        <RouterLink
          class="inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold"
          :class="featured ? 'bg-primary text-primary-foreground hover:opacity-90' : 'bg-primary/10 text-primary hover:bg-primary/20'"
          :to="reader"
          :aria-label="action + ' · ' + book.title"
          ><Headphones :size="16" aria-hidden="true" />{{ action }}</RouterLink
        >
        <AddToQueue :book-id="book.bookId" compact />
        <RouterLink
          v-if="recap && recap > 0"
          class="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-primary hover:bg-primary/10"
          :to="{ ...reader, query: { ...reader.query, recap: '1' } }"
          ><RotateCcw :size="15" aria-hidden="true" />Replay {{ recap }}s</RouterLink
        >
      </div>
    </div>
  </article>
</template>
