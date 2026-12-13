<script setup lang="ts">
import { Download, AudioLines } from '@lucide/vue'
import { useM4bExport } from './useM4bExport'
const props = defineProps<{ bookId: number }>()
const { job, busy, error, start, cancel, download, retry } = useM4bExport(props.bookId)
</script>
<template>
  <div class="space-y-2 text-sm">
    <button
      v-if="!job"
      class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-border font-medium hover:bg-muted disabled:opacity-60"
      :disabled="busy"
      @click="start"
    >
      <AudioLines :size="16" aria-hidden="true" />{{ busy ? 'Starting export…' : 'Export as one M4B' }}
    </button>
    <div v-else class="rounded-xl border border-border bg-muted/40 p-3">
      <div v-if="job.status === 'preparing'" role="status">
        <p class="mb-2 flex justify-between text-xs font-medium">
          <span>Preparing M4B</span><span>{{ job.progress }}%</span>
        </p>
        <progress :value="job.progress" max="100" aria-label="M4B export" class="h-1.5 w-full accent-primary" />
      </div>
      <button
        v-else
        :disabled="busy"
        class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary font-medium text-primary-foreground"
        @click="download"
      >
        <Download :size="16" />{{ busy ? 'Downloading…' : 'Download M4B' }}
      </button>
      <div class="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span>{{ job.status === 'ready' ? 'Available for 15 minutes' : 'Original tracks stay in place' }}</span>
        <button :disabled="busy" class="min-h-10 px-1 font-semibold text-primary hover:underline" @click="cancel">Cancel</button>
      </div>
    </div>
    <p v-if="error" role="alert" class="text-xs text-destructive">
      {{ error }} <button v-if="job" class="min-h-10 font-medium underline" :disabled="busy" @click="retry">Retry</button>
    </p>
  </div>
</template>
