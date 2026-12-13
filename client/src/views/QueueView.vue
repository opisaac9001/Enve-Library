<script setup lang="ts">
import { ArrowDown, ArrowUp, ArrowUpToLine, Compass, X } from '@lucide/vue'
import { ENVE_QUEUE_LIMIT } from '@bookorbit/types'
import { useRefreshOnBookChanges } from '@/features/book/composables/useRefreshOnBookChanges'
import LibraryTitle from '@/components/LibraryTitle.vue'
import EditionCard from '@/features/discovery/EditionCard.vue'
import { useQueue } from '@/features/discovery/useQueue'

const { books, busy, loading, failed, message, change, move, refresh } = useQueue()
useRefreshOnBookChanges(refresh, false, 'all')
</script>

<template>
  <div class="mx-auto w-full max-w-4xl space-y-5 px-2 pb-16 sm:px-6 sm:pt-3">
    <LibraryTitle title="Up next">
      <template #actions>
        <RouterLink
          to="/discover"
          class="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90"
        >
          <Compass :size="16" aria-hidden="true" />Discover
        </RouterLink>
      </template>
    </LibraryTitle>
    <p v-if="message" role="alert">{{ message }}</p>
    <p v-if="failed" role="alert">Up next could not load. <button class="text-primary underline" @click="refresh">Try again</button></p>
    <p v-else-if="loading && !books.length" role="status">Loading Up next…</p>
    <template v-else-if="books.length">
      <p class="text-sm text-muted-foreground" role="status">Your private list · {{ books.length }} of {{ ENVE_QUEUE_LIMIT }} books</p>
      <ol class="divide-y divide-border border-y border-border" :aria-busy="busy">
        <li v-for="(book, index) in books" :key="book.id">
          <EditionCard :book="book" :rank="index + 1">
            <div class="flex w-full items-center gap-1 max-sm:justify-between sm:w-auto sm:self-center">
              <button
                class="grid size-11 place-items-center rounded-full hover:bg-accent disabled:opacity-35"
                :aria-label="'Move to top · ' + book.title"
                title="Move to top"
                :disabled="busy || !index"
                @click="move(index, 0)"
              >
                <ArrowUpToLine :size="17" />
              </button>
              <button
                class="grid size-11 place-items-center rounded-full hover:bg-accent disabled:opacity-35"
                :aria-label="'Move up · ' + book.title"
                title="Move up"
                :disabled="busy || !index"
                @click="move(index, index - 1)"
              >
                <ArrowUp :size="17" />
              </button>
              <button
                class="grid size-11 place-items-center rounded-full hover:bg-accent disabled:opacity-35"
                :aria-label="'Move down · ' + book.title"
                title="Move down"
                :disabled="busy || index === books.length - 1"
                @click="move(index, index + 1)"
              >
                <ArrowDown :size="17" />
              </button>
              <button
                class="grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-35"
                :aria-label="'Remove from Up next · ' + book.title"
                title="Remove from Up next"
                :disabled="busy"
                @click="change(book.id)"
              >
                <X :size="17" />
              </button>
            </div>
          </EditionCard>
        </li>
      </ol>
    </template>
    <section v-else class="rounded-2xl border border-border bg-card p-6">
      <h2 class="font-serif text-2xl font-semibold">What will you read next?</h2>
      <p class="mt-2 text-sm text-muted-foreground">
        Add books from Discover, Listen or a book’s details. You can change the order here without moving your reading or listening position.
      </p>
      <RouterLink to="/discover" class="mt-2 inline-flex min-h-11 items-center font-semibold text-primary">Browse your library</RouterLink>
    </section>
  </div>
</template>
