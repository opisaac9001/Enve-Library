<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { BookOpen, ChevronDown, Headphones, Speech, Users } from '@lucide/vue'
import HearthCover from './HearthCover.vue'
import type { ShelfBook } from './catalog'

const props = defineProps<{ books: ShelfBook[]; recent?: boolean }>()
const selected = ref<number>()
const heading = ref<HTMLHeadingElement>()
const expanded = ref(false)
const current = computed(() => props.books.find((book) => book.id === selected.value) ?? props.books[0])
const others = computed(() => props.books.filter((book) => book.id !== current.value?.id))
const preview = 3
const shown = computed(() => (expanded.value ? others.value : others.value.slice(0, preview)))
const icons = { Read: BookOpen, Listen: Headphones, 'Read along': Speech }

async function choose(id: number) {
  selected.value = id
  await nextTick()
  heading.value?.focus({ preventScroll: true })
  heading.value?.closest('article')?.scrollIntoView({ block: 'nearest' })
}

function toggleAll() {
  expanded.value = !expanded.value
}
</script>

<template>
  <section
    v-if="current"
    class="grid min-w-0 items-start gap-7 border-b border-border pb-8 sm:gap-9 sm:pb-10"
    :class="{ 'lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,1fr)_21rem]': others.length }"
  >
    <article
      :class="expanded ? 'self-start' : 'self-center'"
      class="relative grid min-w-0 grid-cols-[32%_minmax(0,1fr)] items-center gap-x-5 gap-y-5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-x-10 xl:grid-cols-[14rem_minmax(0,1fr)] xl:gap-x-12"
    >
      <RouterLink :to="'/book/' + current.id" tabindex="-1" aria-hidden="true" class="group relative block w-full sm:row-span-2">
        <span class="absolute inset-0 -z-10 rounded-full bg-primary/15 blur-3xl" />
        <HearthCover :book="current" class="w-full motion-safe:transition-transform motion-safe:group-hover:-translate-y-1" />
        <span
          v-if="!recent"
          class="absolute -top-1 right-[10%] h-8 w-4 bg-primary [clip-path:polygon(0_0,100%_0,100%_100%,50%_77%,0_100%)] sm:h-11 sm:w-6"
        />
      </RouterLink>
      <div class="min-w-0 sm:self-end">
        <div class="flex flex-wrap items-center gap-2 text-[10px] font-bold tracking-[0.16em] text-primary uppercase sm:text-xs">
          <span class="hidden h-px w-8 bg-primary sm:block" aria-hidden="true" />{{ recent ? 'New to your library' : 'Continue reading' }}
        </div>
        <h2
          ref="heading"
          tabindex="-1"
          class="mt-2 font-serif text-[clamp(1.55rem,5vw,3.35rem)] leading-[1.06] font-semibold tracking-tight text-balance wrap-anywhere outline-none sm:mt-4"
        >
          <RouterLink :to="'/book/' + current.id" class="hover:text-primary">{{ current.title }}</RouterLink>
        </h2>
        <p v-if="current.byline" class="mt-2 text-sm text-muted-foreground wrap-anywhere sm:mt-3 sm:text-lg">{{ current.byline }}</p>
      </div>
      <div class="col-span-2 min-w-0 sm:col-span-1 sm:self-start">
        <div class="flex flex-wrap items-center gap-2.5">
          <RouterLink
            v-for="(action, index) in current.actions"
            :key="action.label"
            :to="{
              name: 'reader',
              params: { bookId: current.id, fileId: action.fileId },
              query: { format: action.format, readAlong: action.label === 'Read along' ? '1' : undefined },
            }"
            :aria-label="action.label + ' ' + current.title + (action.percentage == null ? '' : ', ' + Math.round(action.percentage) + '%')"
            class="inline-flex min-h-12 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors sm:px-5"
            :class="
              index === 0 ? 'bg-primary text-primary-foreground hover:opacity-90' : 'bg-card text-foreground ring-1 ring-border hover:ring-primary'
            "
          >
            <component :is="icons[action.label]" :size="17" aria-hidden="true" />{{ action.label }}
            <span v-if="action.percentage != null" class="ml-1 border-l border-current/25 pl-3 text-xs tabular-nums"
              >{{ Math.round(action.percentage) }}%</span
            >
          </RouterLink>
          <RouterLink
            v-if="!current.actions?.length"
            :to="'/book/' + current.id"
            class="inline-flex min-h-12 items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground hover:opacity-90"
          >
            <BookOpen :size="17" aria-hidden="true" />Open book
          </RouterLink>
        </div>
        <RouterLink
          :to="{ name: 'clubs', query: { book: current.id } }"
          class="mt-2 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-muted-foreground hover:text-primary"
          :aria-label="'Read with a club · ' + current.title"
          ><Users :size="16" aria-hidden="true" />Read with a club</RouterLink
        >
      </div>
    </article>
    <div v-if="others.length" class="min-w-0 self-center lg:border-l lg:border-border lg:pl-8 xl:pl-10">
      <div class="flex items-baseline justify-between gap-3">
        <h2 class="font-serif text-[1.35rem] font-semibold">Also reading</h2>
        <span class="text-sm tabular-nums text-muted-foreground">{{ others.length }}</span>
      </div>
      <ul class="mt-2 divide-y divide-border/60">
        <li v-for="book in shown" :key="book.id">
          <button type="button" class="group flex w-full items-center gap-4 py-3 text-left" :title="book.title" @click="choose(book.id)">
            <HearthCover :book="book" class="w-10 sm:w-11" />
            <span class="min-w-0 flex-1">
              <span class="line-clamp-2 font-serif text-[17px] leading-tight font-semibold wrap-anywhere group-hover:text-primary">{{
                book.title
              }}</span>
              <span v-if="book.byline" class="mt-0.5 block truncate text-[13px] text-muted-foreground">{{ book.byline }}</span>
              <span v-if="book.progress != null" class="mt-1 flex items-center gap-3 text-xs tabular-nums text-muted-foreground">
                <span class="h-1 flex-1 overflow-hidden rounded-full bg-foreground/15" aria-hidden="true"
                  ><span class="block h-full rounded-full bg-primary" :style="{ width: book.progress + '%' }"
                /></span>
                {{ Math.round(book.progress) }}%
              </span>
            </span>
          </button>
        </li>
      </ul>
      <button
        v-if="others.length > preview"
        type="button"
        class="flex min-h-11 items-center gap-2 text-sm font-semibold text-primary"
        :aria-expanded="expanded"
        @click="toggleAll"
      >
        {{ expanded ? 'Show fewer' : 'Show all ' + others.length }}<ChevronDown :size="15" :class="{ 'rotate-180': expanded }" />
      </button>
    </div>
  </section>
</template>
