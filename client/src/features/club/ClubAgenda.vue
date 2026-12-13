<script setup lang="ts">
import { ArrowUpRight, Users } from '@lucide/vue'
import type { ClubAgenda } from '@bookorbit/types'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { meetingTime } from './meeting'
defineProps<{ items: ClubAgenda[]; failed: boolean }>()
const { coverUrl } = useCoverVersions()
</script>
<template>
  <section v-if="items.length" class="min-w-0 space-y-3">
    <div class="flex items-center justify-between gap-3">
      <h2 class="font-serif text-2xl font-semibold">Reading together</h2>
      <RouterLink to="/clubs" class="text-sm font-medium text-primary">All clubs</RouterLink>
    </div>
    <div class="flex snap-x gap-3 overflow-x-auto pb-1">
      <RouterLink
        v-for="item in items"
        :key="item.id"
        :to="{ name: 'clubs', query: { club: item.clubId } }"
        class="hearth-card flex w-full min-w-0 shrink-0 snap-start items-center gap-4 rounded-2xl border border-border bg-card p-4 hover:border-primary"
        :class="{ 'sm:w-[48%]': items.length > 1 }"
      >
        <span class="hearth-cover relative block aspect-[2/3] w-14 shrink-0 overflow-hidden"
          ><BookCoverArtwork :src="coverUrl(item.bookId)" :has-cover="true" :title="item.title" author-line="" :seed="'book' + item.bookId"
        /></span>
        <div class="min-w-0 flex-1">
          <p class="truncate text-[11px] font-semibold uppercase tracking-widest text-primary">{{ item.name }}</p>
          <h3 class="truncate font-serif text-xl font-semibold">{{ item.title }}</h3>
          <p class="mt-1 text-sm text-muted-foreground">
            {{
              item.startsAt
                ? meetingTime(item.startsAt) + ' · ' + (item.checkpoint ? item.checkpoint + '%' : 'Before reading')
                : item.finishBy
                  ? 'Finish by ' + new Date(item.finishBy).toLocaleDateString()
                  : 'Join the discussion'
            }}
          </p>
        </div>
        <ArrowUpRight :size="19" aria-hidden="true" />
      </RouterLink>
    </div>
  </section>
  <RouterLink v-else to="/clubs" class="hearth-card flex items-center gap-4 rounded-2xl border border-border bg-card p-5 hover:border-primary">
    <Users :size="24" class="shrink-0 text-primary" aria-hidden="true" />
    <div class="flex-1">
      <h2 class="font-serif text-xl font-semibold">Enve Book Club</h2>
      <p class="mt-1 text-sm text-muted-foreground">
        {{
          failed
            ? 'Open your clubs to retry loading the schedule.'
            : 'Nominate a book, vote on the next read and join discussions as you reach each checkpoint.'
        }}
      </p>
    </div>
    <ArrowUpRight :size="20" aria-hidden="true" />
  </RouterLink>
</template>
