<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Search, X } from '@lucide/vue'
import type { EnveDiscoveryTags } from '@bookorbit/types'
import { api } from '@/lib/api'

const props = defineProps<{ filters: string }>()
const emit = defineEmits<{ select: [id: number]; dismiss: [] }>()
const input = ref<HTMLInputElement>()
const query = ref('')
const page = ref(0)
const limit = 12
const retryKey = ref(0)
const results = ref<EnveDiscoveryTags>()
const failed = ref(false)

function select(id: number) {
  query.value = ''
  input.value?.focus()
  emit('select', id)
}

function selectFirst(event: KeyboardEvent) {
  const first = results.value?.tags[0]
  if (first && !event.isComposing && query.value.trim()) select(first.id)
}

function dismiss() {
  emit('dismiss')
}

function previous() {
  page.value--
  input.value?.focus()
}

function next() {
  page.value++
  input.value?.focus()
}

function retry() {
  retryKey.value++
  input.value?.focus()
}

async function load(signal: AbortSignal) {
  const params = new URLSearchParams(props.filters)
  if (query.value.trim()) params.set('tagQuery', query.value.trim())
  params.set('limit', String(limit))
  params.set('offset', String(page.value * limit))
  try {
    const response = await api('/api/v1/enve/discover/tags?' + params, { signal, cache: 'no-store' })
    if (!response.ok) throw new Error()
    const data: EnveDiscoveryTags = await response.json()
    if (!signal.aborted) results.value = data
  } catch {
    if (!signal.aborted) failed.value = true
  }
}

watch([query, () => props.filters], () => {
  page.value = 0
})
watch(
  [query, () => props.filters, page, retryKey],
  ([term], [previousTerm], onCleanup) => {
    const controller = new AbortController()
    failed.value = false
    results.value = undefined
    const timer = setTimeout(() => void load(controller.signal), term && term !== previousTerm ? 220 : 0)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)
onMounted(() => input.value?.focus())
</script>

<template>
  <section aria-label="Filter by tag" class="space-y-3 rounded-2xl border border-border bg-card p-4" @keydown.esc.stop.prevent="dismiss">
    <div class="flex items-center gap-2">
      <label
        class="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-full border border-input bg-background px-4 focus-within:ring-2 focus-within:ring-ring"
      >
        <Search :size="16" aria-hidden="true" />
        <input
          ref="input"
          v-model="query"
          aria-label="Search tags"
          type="search"
          maxlength="200"
          autocomplete="off"
          class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          placeholder="Search tags"
          @keydown.enter.prevent="selectFirst"
        />
      </label>
      <button type="button" aria-label="Close tags" class="grid size-11 place-items-center rounded-full hover:bg-accent" @click="dismiss">
        <X :size="18" aria-hidden="true" />
      </button>
    </div>
    <div aria-live="polite" class="text-sm">
      <p v-if="failed" role="alert">Couldn’t load tags. <button type="button" class="text-primary underline" @click="retry">Try again</button></p>
      <p v-else-if="!results" class="text-muted-foreground">Finding tags…</p>
      <p v-else-if="!results.tags.length" class="text-muted-foreground">No matching tags for these books.</p>
      <div v-else class="flex flex-wrap gap-2">
        <button
          v-for="tag in results.tags"
          :key="tag.id"
          type="button"
          class="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full border border-border px-3 font-medium hover:border-primary/50 hover:bg-primary/10"
          @click="select(tag.id)"
        >
          <span class="wrap-anywhere text-left">{{ tag.name }}</span>
          <span class="text-xs tabular-nums text-muted-foreground"
            >{{ tag.bookCount }}<span class="sr-only"> {{ tag.bookCount === 1 ? 'book' : 'books' }}</span></span
          >
        </button>
      </div>
    </div>
    <nav
      v-if="results && (page || results.hasMore)"
      aria-label="Tag pages"
      class="flex items-center justify-between text-sm font-semibold text-primary"
    >
      <button type="button" class="inline-flex min-h-11 items-center gap-1 disabled:invisible" :disabled="!page" @click="previous">
        <ChevronLeft :size="16" />Previous tags
      </button>
      <button type="button" class="inline-flex min-h-11 items-center gap-1 disabled:invisible" :disabled="!results.hasMore" @click="next">
        More tags<ChevronRight :size="16" />
      </button>
    </nav>
  </section>
</template>
