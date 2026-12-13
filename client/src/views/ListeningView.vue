<script setup lang="ts">
import { Compass, RefreshCw } from '@lucide/vue'
import { useRefreshOnBookChanges } from '@/features/book/composables/useRefreshOnBookChanges'
import LibraryTitle from '@/components/LibraryTitle.vue'
import ListeningCard from '@/features/listening/ListeningCard.vue'
import ListeningWeek from '@/features/listening/ListeningWeek.vue'
import { useListening } from '@/features/listening/useListening'
const { data, busy, failed, recent, refresh } = useListening()
useRefreshOnBookChanges(refresh, false, 'listening')
</script>
<template>
  <div class="mx-auto w-full max-w-6xl space-y-6 px-2 pb-16 sm:px-6 sm:pt-3">
    <LibraryTitle title="Listen">
      <template #actions>
        <RouterLink
          to="/discover?mode=listen"
          class="mr-2 inline-flex min-h-11 items-center gap-2 rounded-full bg-card border border-border px-4 text-sm font-semibold text-primary hover:bg-accent"
        >
          <Compass :size="16" aria-hidden="true" />Find audiobooks
        </RouterLink>
        <button
          type="button"
          aria-label="Refresh listening"
          class="grid size-11 place-items-center rounded-full border border-border hover:bg-accent disabled:opacity-60"
          :disabled="busy"
          @click="refresh"
        >
          <RefreshCw class="size-4" :class="busy ? 'motion-safe:animate-spin' : ''" />
        </button>
      </template>
    </LibraryTitle>
    <p v-if="failed" role="alert">
      Your listening shelves could not load. <button class="text-primary underline" @click="refresh">Try again</button>
    </p>
    <p v-else-if="busy && !data" role="status">Loading audiobooks…</p>
    <template v-if="data">
      <div class="grid gap-6 pb-4 lg:grid-cols-[minmax(0,2fr)_minmax(17rem,1fr)]">
        <ListeningCard v-if="data.listening[0]" :book="data.listening[0]" featured />
        <section v-else class="flex flex-col items-start justify-center gap-3 rounded-2xl border border-border bg-card p-6">
          <h2 class="font-serif text-2xl font-semibold">{{ data.recent.length ? 'Find your next listen' : 'Your audiobook shelf' }}</h2>
          <p class="text-sm text-muted-foreground">Start an audiobook in Enve Book Player or here. Your place will appear here when you pause.</p>
          <RouterLink
            to="/discover?mode=listen"
            class="inline-flex min-h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground"
            >Browse library</RouterLink
          >
        </section>
        <ListeningWeek :days="data.days" />
      </div>
      <template
        v-for="section in [
          { title: 'Also listening to', items: data.listening.slice(1) },
          { title: 'Want to listen', items: data.saved },
          { title: 'Recently added', items: recent },
        ]"
        :key="section.title"
      >
        <section v-if="section.items.length">
          <h2 class="mb-3 font-serif text-2xl font-semibold">{{ section.title }}</h2>
          <div class="grid grid-cols-1 gap-6 md:grid-cols-2 lg:gap-x-10">
            <ListeningCard v-for="book in section.items" :key="book.bookId" :book="book" />
          </div>
        </section>
      </template>
    </template>
  </div>
</template>
