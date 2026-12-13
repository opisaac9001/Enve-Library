<script setup lang="ts">
import { computed } from 'vue'
import type { EnveListening } from '@bookorbit/types'
import { listeningTime } from './useListening'
const props = defineProps<{ days: EnveListening['days'] }>()
const total = computed(() => props.days.reduce((sum, day) => sum + day.seconds, 0))
const peak = computed(() => Math.max(1, ...props.days.map((day) => day.seconds)))
const name = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' })
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
</script>

<template>
  <section class="rounded-2xl border border-border bg-card p-5">
    <h2 class="text-xs font-semibold tracking-[.12em] uppercase text-muted-foreground">Last seven days</h2>
    <p class="mt-2 font-serif text-3xl font-semibold tabular-nums">{{ listeningTime(total * 1000) }}</p>
    <ol class="mt-4 flex gap-2">
      <li
        v-for="item in days"
        :key="item.day"
        class="flex min-w-0 flex-1 flex-col items-center gap-1 text-[11px]"
        :title="date.format(new Date(item.day)) + ', ' + listeningTime(item.seconds * 1000)"
      >
        <span class="sr-only">{{ date.format(new Date(item.day)) }} {{ listeningTime(item.seconds * 1000) }}</span>
        <div class="flex h-20 w-full max-w-8 items-end overflow-hidden rounded-lg bg-muted" aria-hidden="true">
          <div class="w-full rounded-lg bg-primary" :class="item.seconds ? 'min-h-1' : ''" :style="{ height: (item.seconds / peak) * 100 + '%' }" />
        </div>
        <span aria-hidden="true" class="text-muted-foreground">{{ name.format(new Date(item.day)) }}</span>
      </li>
    </ol>
    <p class="mt-3 text-xs text-muted-foreground">Time from synced listening sessions.</p>
  </section>
</template>
