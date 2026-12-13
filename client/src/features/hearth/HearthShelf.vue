<script setup lang="ts">
import { ref, watch } from 'vue'
import { useResizeObserver, useScroll } from '@vueuse/core'
import { ChevronLeft, ChevronRight, Users } from '@lucide/vue'
import HearthCover from './HearthCover.vue'
import type { ShelfBook } from './catalog'

const props = defineProps<{ books: ShelfBook[]; title: string; compact?: boolean }>()
const shelf = ref<HTMLElement>()
const { arrivedState, measure } = useScroll(shelf, { offset: { left: 2, right: 2 } })
useResizeObserver(shelf, measure)
watch(() => props.books, measure, { flush: 'post' })

function turn(direction: number) {
  const row = shelf.value
  const first = row?.firstElementChild
  if (!row || !first) return
  const gap = parseFloat(getComputedStyle(row).columnGap)
  const step = first.getBoundingClientRect().width + gap
  const visible = Math.max(1, Math.floor((row.clientWidth + gap) / step))
  row.scrollBy({ left: direction * visible * step })
}

function previous() {
  turn(-1)
}

function next() {
  turn(1)
}
</script>

<template>
  <section v-if="books.length" class="min-w-0" :aria-label="title">
    <div class="mb-4 flex items-center justify-between gap-2">
      <h2 class="font-serif text-[1.625rem] font-semibold tracking-tight sm:text-[1.875rem]">{{ title }}</h2>
      <div v-if="compact && !(arrivedState.left && arrivedState.right)" class="flex gap-1">
        <button
          type="button"
          aria-label="Previous books"
          class="grid size-11 place-items-center rounded-full hover:bg-card disabled:opacity-35"
          :disabled="arrivedState.left"
          @click="previous"
        >
          <ChevronLeft :size="20" />
        </button>
        <button
          type="button"
          aria-label="Next books"
          class="grid size-11 place-items-center rounded-full hover:bg-card disabled:opacity-35"
          :disabled="arrivedState.right"
          @click="next"
        >
          <ChevronRight :size="20" />
        </button>
      </div>
    </div>
    <div
      ref="shelf"
      class="grid gap-5 px-1 pt-1 pb-3 lg:gap-7"
      :class="
        compact
          ? 'snap-x scroll-px-1 auto-cols-[35%] grid-flow-col overflow-x-auto overscroll-x-contain [scrollbar-width:none] motion-safe:scroll-smooth sm:auto-cols-[calc((100%_-_3.75rem)/4)] lg:auto-cols-[calc((100%_-_8.75rem)/6)]'
          : 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-6'
      "
    >
      <article v-for="book in books" :key="book.id" class="min-w-0 snap-start">
        <RouterLink :to="'/book/' + book.id" class="group block hover:text-primary">
          <HearthCover :book="book" class="w-full motion-safe:transition-transform motion-safe:group-hover:-translate-y-1" />
          <h3 class="mt-4 line-clamp-2 font-serif text-base leading-tight font-semibold wrap-anywhere sm:text-lg">{{ book.title }}</h3>
          <p v-if="book.byline" class="mt-1 line-clamp-2 text-[13px] text-muted-foreground">{{ book.byline }}</p>
        </RouterLink>
        <template v-if="!compact">
          <p class="mt-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{{ book.formats.join(' · ') }}</p>
          <RouterLink
            :to="{ name: 'clubs', query: { book: book.id } }"
            :aria-label="'Read with a club · ' + book.title"
            class="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-medium text-primary hover:underline"
            ><Users :size="15" aria-hidden="true" />Read with a club</RouterLink
          >
        </template>
      </article>
    </div>
  </section>
</template>
