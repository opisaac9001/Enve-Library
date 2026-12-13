<script setup lang="ts">
import { ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { Check, ListOrdered, ListPlus, Search, Tags, X } from '@lucide/vue'
import { ENVE_DISCOVERY_MODES, ENVE_DISCOVERY_TAG_LIMIT } from '@bookorbit/types'
import LibraryTitle from '@/components/LibraryTitle.vue'
import { useRefreshOnBookChanges } from '@/features/book/composables/useRefreshOnBookChanges'
import { durations, useDiscover } from '@/features/discovery/useDiscover'
import { useQueue } from '@/features/discovery/useQueue'
import EditionCard from '@/features/discovery/EditionCard.vue'
import EditionTags from '@/features/discovery/EditionTags.vue'
import TagPicker from '@/features/discovery/TagPicker.vue'

const labels = {
  all: 'All books',
  read: 'Read',
  listen: 'Listen',
  paired: 'Text + audio',
  'read-along': 'Read along',
}
const {
  data,
  user,
  tagIds,
  selectedTags,
  filterQuery,
  toggleTag,
  clearTags,
  query,
  mode,
  minutes,
  timed,
  page,
  busy,
  failed,
  refresh,
  changeDuration,
  clearSearch,
  submit,
  location,
} = useDiscover()
const { queued, message, busy: saving, failed: queueFailed, change, refresh: reloadQueue } = useQueue()
useRefreshOnBookChanges(refresh, false, 'all')

const compact = useMediaQuery('(max-width: 959px)')
const tagButton = ref<HTMLButtonElement>()
const showTags = ref(false)

function togglePicker() {
  showTags.value = !showTags.value
}

function closePicker() {
  showTags.value = false
  tagButton.value?.focus()
}

function addTag(id: number) {
  if (tagIds.value.length + 1 === ENVE_DISCOVERY_TAG_LIMIT) closePicker()
  toggleTag(id)
}
</script>

<template>
  <div class="mx-auto w-full max-w-6xl space-y-5 px-2 pb-16 sm:px-6 sm:pt-3">
    <LibraryTitle title="Discover">
      <template #actions>
        <RouterLink
          to="/up-next"
          class="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90"
        >
          <ListOrdered :size="16" aria-hidden="true" />Up next <span v-if="queued.size" class="tabular-nums">{{ queued.size }}</span>
        </RouterLink>
      </template>
    </LibraryTitle>
    <form class="space-y-3" role="search" @submit.prevent="submit">
      <div class="flex flex-wrap items-center gap-3">
        <label
          class="flex min-h-12 min-w-52 flex-1 items-center gap-3 rounded-full border border-input bg-card px-4 focus-within:ring-2 focus-within:ring-ring"
        >
          <Search :size="18" aria-hidden="true" />
          <input
            v-model="query"
            maxlength="200"
            type="text"
            class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            aria-label="Search your library"
            :placeholder="compact ? 'Books or tags' : 'Title, author, series, narrator or tag'"
            @keydown.esc="clearSearch"
          />
          <button v-if="query" type="button" aria-label="Clear search" @click="clearSearch"><X :size="18" /></button>
        </label>
        <button
          ref="tagButton"
          type="button"
          :aria-expanded="showTags"
          :aria-controls="showTags ? 'discover-tags' : undefined"
          class="inline-flex min-h-12 items-center gap-2 rounded-full border px-4 text-sm font-semibold"
          :class="showTags || tagIds.length ? 'border-primary/50 bg-primary/10 text-primary' : 'border-input bg-card hover:bg-accent'"
          @click="togglePicker"
        >
          <Tags :size="16" aria-hidden="true" />Tags <span v-if="tagIds.length" class="tabular-nums">{{ tagIds.length }}</span>
        </button>
        <select
          v-if="timed"
          :value="minutes ?? 0"
          aria-label="Maximum audiobook length"
          class="min-h-12 rounded-full border border-input bg-card px-4 text-sm"
          @change="changeDuration"
        >
          <option :value="0">Any length</option>
          <option v-for="time in durations" :key="time" :value="time">Up to {{ time < 60 ? time + ' min' : time / 60 + ' hr' }}</option>
        </select>
      </div>
      <nav aria-label="Book formats" class="flex items-stretch justify-between gap-x-1 border-b border-border sm:justify-start sm:gap-x-6">
        <RouterLink
          v-for="key in ENVE_DISCOVERY_MODES"
          :key="key"
          :to="location(key)"
          :aria-current="mode === key ? 'true' : undefined"
          class="inline-flex min-h-11 items-center justify-center border-b-2 px-0.5 text-center text-[11px] leading-tight font-bold text-balance uppercase sm:text-[13px] sm:tracking-wider"
          :class="mode === key ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'"
        >
          {{ labels[key] }}
        </RouterLink>
      </nav>
      <p v-if="mode === 'paired'" class="text-sm text-muted-foreground">A readable edition and a separate audiobook. Each saves its own place.</p>
      <p v-if="mode === 'read-along'" class="text-sm text-muted-foreground">Follow highlighted text in time with the narrator.</p>
    </form>
    <div v-if="tagIds.length" role="group" aria-label="Selected tags" class="flex flex-wrap items-center gap-2 text-sm">
      <span v-if="tagIds.length > 1" class="text-muted-foreground">Match all</span>
      <button
        v-for="tag in selectedTags"
        :key="tag.id"
        type="button"
        class="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full bg-primary/10 px-3 font-semibold text-primary hover:bg-primary/15"
        @click="toggleTag(tag.id)"
      >
        <span class="sr-only">Remove </span><span class="wrap-anywhere">{{ tag.name ?? (data ? 'Unavailable tag' : 'Tag ' + tag.id) }}</span>
        <X :size="14" class="shrink-0" aria-hidden="true" />
      </button>
      <button v-if="tagIds.length > 1" type="button" class="min-h-11 px-2 font-semibold text-primary hover:underline" @click="clearTags">
        Clear tags
      </button>
    </div>
    <p v-if="showTags && tagIds.length >= ENVE_DISCOVERY_TAG_LIMIT" id="discover-tags" role="status" class="text-sm text-muted-foreground">
      You can filter by up to {{ ENVE_DISCOVERY_TAG_LIMIT }} tags. Remove one to add another.
    </p>
    <TagPicker v-else-if="showTags && user" id="discover-tags" :key="user.id" :filters="filterQuery" @select="addTag" @dismiss="closePicker" />
    <p v-if="queueFailed" role="alert">Up next is unavailable. <button class="text-primary underline" @click="reloadQueue">Retry</button></p>
    <p v-else-if="message" role="alert">{{ message }}</p>
    <p v-if="failed" role="alert">Your library could not load. <button class="text-primary underline" @click="refresh">Try again</button></p>
    <p v-else-if="busy && !data" role="status">Looking through your library…</p>
    <template v-if="data">
      <div
        v-if="data.books.length"
        class="grid grid-cols-1 gap-y-5 sm:grid-cols-3 sm:gap-x-5 sm:gap-y-10 lg:grid-cols-4 xl:grid-cols-5"
        :aria-busy="busy"
      >
        <EditionCard v-for="book in data.books" :key="book.id" :book="book" :mode="mode" layout="gallery">
          <template #tags>
            <EditionTags :query="query" :tags="book.tags" :selected="tagIds" @toggle="toggleTag" />
          </template>
          <template #save>
            <button
              type="button"
              :aria-label="'Up next · ' + book.title"
              :aria-pressed="queued.has(book.id)"
              :disabled="queueFailed || saving"
              :title="queued.has(book.id) ? 'Remove from Up next' : 'Add to Up next'"
              class="ml-auto grid size-11 place-items-center rounded-full hover:bg-accent disabled:opacity-60"
              :class="queued.has(book.id) ? 'bg-primary/10 text-primary' : 'text-muted-foreground'"
              @click="change(book.id)"
            >
              <component :is="queued.has(book.id) ? Check : ListPlus" :size="20" aria-hidden="true" />
            </button>
          </template>
        </EditionCard>
      </div>
      <div v-else class="mx-auto max-w-md py-10 text-center" role="status">
        <h2 class="font-serif text-2xl font-semibold">No matching books</h2>
        <p v-if="selectedTags.some((tag) => !tag.name)" class="mt-2 text-sm text-muted-foreground">Remove unavailable tags to see results.</p>
        <p v-else-if="mode === 'read-along'" class="mt-2 text-sm text-muted-foreground">
          Read along needs an EPUB with synchronized narration. Look in Text + audio for books you can read or listen to separately.
        </p>
        <RouterLink to="/discover" class="mt-2 inline-flex min-h-11 items-center font-semibold text-primary">Show all books</RouterLink>
      </div>
      <nav v-if="page > 1 || data.hasMore" aria-label="Discover pages" class="flex items-center justify-center gap-6 text-sm">
        <RouterLink v-if="page > 1" :to="location(mode, page - 1)" class="inline-flex min-h-11 items-center font-semibold text-primary"
          >Previous</RouterLink
        >
        <span>Page {{ page }}</span>
        <RouterLink v-if="data.hasMore" :to="location(mode, page + 1)" class="inline-flex min-h-11 items-center font-semibold text-primary"
          >Next</RouterLink
        >
      </nav>
    </template>
  </div>
</template>
