<script setup lang="ts">
import { computed } from 'vue'
import { BookOpen, ChevronDown, Headphones, Speech } from '@lucide/vue'
import type { EnveDiscoveryBook, EnveDiscoveryMode } from '@bookorbit/types'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import { listeningTime } from '@/features/listening/useListening'
import { editionActions } from './editions'

const props = defineProps<{ book: EnveDiscoveryBook; mode?: EnveDiscoveryMode; rank?: number; layout?: 'row' | 'gallery' }>()
const { coverUrl } = useCoverVersions()
const gallery = computed(() => props.layout === 'gallery')
const actions = computed(() => editionActions(props.book, props.mode ?? 'all'))
const primary = computed(() => actions.value[0])
const author = computed(() => props.book.authors.join(', '))
const badge = computed(() => {
  const { book } = props
  const labels = []
  if (book.readAlongFileId) labels.push('Read along')
  else if (book.readFileId) labels.push(book.readFileFormat?.toUpperCase())
  if (book.audioFile) labels.push(book.durationSeconds ? listeningTime(book.durationSeconds * 1000) : 'Audio')
  return labels.join(' · ')
})
</script>

<template>
  <article
    class="relative flex min-w-0"
    :class="gallery ? 'items-start gap-4 sm:flex-col sm:items-stretch sm:gap-0' : 'flex-wrap items-start gap-x-5 gap-y-3 py-5'"
  >
    <RouterLink
      :to="'/book/' + book.id"
      tabindex="-1"
      aria-hidden="true"
      class="hearth-cover relative block aspect-[2/3] overflow-hidden"
      :class="gallery ? 'w-20 shrink-0 min-[420px]:w-24 sm:w-full' : 'w-[25%] max-w-28'"
    >
      <BookCoverArtwork :src="coverUrl(book.id)" :has-cover="book.hasCover" :title="book.title" :author-line="author" :seed="'book' + book.id" />
    </RouterLink>
    <div class="flex min-w-0 flex-1 flex-col" :class="gallery ? 'sm:pt-3' : 'self-stretch'">
      <div class="flex min-h-5 items-center gap-2 text-xs font-semibold text-primary">
        <span v-if="rank" class="rounded-md bg-primary/10 px-2 py-0.5 tabular-nums">{{ rank === 1 ? 'Next' : '#' + rank }}</span>
        <span class="line-clamp-1">{{ badge }}</span>
      </div>
      <h2 class="mt-1 line-clamp-2 font-serif font-semibold leading-tight break-words" :class="gallery ? 'text-lg' : 'text-2xl'">
        <RouterLink :to="'/book/' + book.id" class="hover:text-primary">{{ book.title }}</RouterLink>
      </h2>
      <p v-if="author" class="mt-1 line-clamp-1 text-sm">{{ author }}</p>
      <p v-if="book.seriesName" class="line-clamp-1 text-xs text-muted-foreground">
        {{ book.seriesName }}<template v-if="book.seriesIndex"> · #{{ book.seriesIndex }}</template>
      </p>
      <p v-if="book.narrators.length" class="mt-1 line-clamp-1 text-xs text-muted-foreground">
        Read by
        <RouterLink
          v-for="(name, index) in book.narrators"
          :key="name"
          :to="{ name: 'discover', query: { q: name } }"
          class="hover:text-primary hover:underline"
          >{{ index ? ', ' : '' }}{{ name }}</RouterLink
        >
      </p>
      <slot name="tags" />
      <p v-if="primary?.percentage != null" class="mt-1 text-xs tabular-nums text-muted-foreground" :class="!gallery && 'min-[441px]:hidden'">
        {{ Math.round(primary.percentage) }}% {{ primary.label === 'Listen' ? 'listened' : primary.label === 'Read along' ? 'narrated' : 'read' }}
      </p>
      <div class="mt-auto flex flex-wrap items-center gap-1" :class="gallery ? 'pt-2' : 'pt-3'">
        <div v-if="primary" class="inline-flex max-w-full items-stretch rounded-full bg-primary/10 font-semibold text-primary">
          <RouterLink
            :to="primary.to"
            :aria-label="primary.label + ' · ' + book.title"
            class="inline-flex min-h-11 flex-wrap items-center gap-2 rounded-full px-3 text-sm hover:bg-primary/15"
          >
            <component :is="primary.label === 'Read' ? BookOpen : primary.label === 'Listen' ? Headphones : Speech" :size="16" aria-hidden="true" />
            {{ primary.label }}
            <span v-if="!gallery && primary.percentage != null" class="text-xs tabular-nums max-[440px]:hidden">
              {{ Math.round(primary.percentage) }}%
            </span>
          </RouterLink>
          <DropdownMenu v-if="actions.length > 1">
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                :aria-label="'Other formats for ' + book.title"
                class="grid w-11 place-items-center rounded-r-full border-l border-primary/20 hover:bg-primary/15"
              >
                <ChevronDown :size="16" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem v-for="action in actions.slice(1)" :key="action.label" as-child>
                <RouterLink :to="action.to" class="min-h-11 min-w-40 justify-between">
                  {{ action.label }} <span v-if="action.percentage != null" class="text-xs tabular-nums">{{ Math.round(action.percentage) }}%</span>
                </RouterLink>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <RouterLink v-else :to="'/book/' + book.id" class="inline-flex min-h-11 items-center text-sm font-semibold text-primary"
          >View files</RouterLink
        >
        <slot name="save" />
      </div>
    </div>
    <slot />
  </article>
</template>
