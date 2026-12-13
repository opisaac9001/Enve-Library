<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Eye, Headphones, Layers, Speech } from '@lucide/vue'
import { READER_OPENABLE_FORMATS, isAudioFormat, type AudiobookPlaybackState, type BookDetailFile } from '@bookorbit/types'
import type { FlatReadingProgress } from '@/lib/reading-progress'
import { formatBytes } from '@/lib/formatting'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { fileFormatKey, formatKeyName, type BookFormatEntry } from '@/features/book/lib/book-formats'
import { hasReadAlong } from '@/features/book/lib/file-capabilities'
import { progressPercentLabel } from '@/features/book/lib/progress-percent'

type Mode = 'read' | 'listen' | 'narrate'
const props = defineProps<{
  bookId: number
  entries: BookFormatEntry<BookDetailFile>[]
  positions: Record<number, FlatReadingProgress>
  audio: AudiobookPlaybackState | null
}>()
const { t } = useI18n()
const menuOpen = ref(false)
const icons = { read: BookOpen, listen: Headphones, narrate: Speech }
const files = computed(() =>
  props.entries
    .flatMap((entry) => (entry.audio ? entry.files.slice(0, 1) : entry.files))
    .filter((file) => file.format && READER_OPENABLE_FORMATS.has(file.format.toLowerCase())),
)
const text = computed(() => files.value.filter((file) => !isAudioFormat(file.format!)))
const primary = computed(() => files.value.find((file) => file.role === 'primary') ?? files.value[0])
const finished = computed(() => !!props.audio?.completed || (props.audio?.percentage ?? 0) >= 100)

function location(file: BookDetailFile, mode?: 'peek' | 'narrate') {
  return {
    name: 'reader',
    params: { bookId: props.bookId, fileId: file.id },
    query: {
      format: file.format!,
      ...(mode === 'peek' ? { mode } : {}),
      ...(mode === 'narrate' ? { readAlong: '1' } : {}),
      ...(!mode && isAudioFormat(file.format!) && finished.value ? { at: '0' } : {}),
    },
  }
}

function lastTextUpdate(file: BookDetailFile) {
  const row = props.positions[file.id]
  if (!row || row.resetAt || (!row.percentage && !row.cfi && !row.pageNumber && !row.koreaderProgress)) return 0
  const saved = row.textUpdatedAt ?? row.updatedAt
  return saved ? Date.parse(saved) || 0 : 0
}

const actions = computed(() => {
  const primaryText = text.value.find((file) => file.role === 'primary')
  const plain = text.value.find((file) => file.format?.toLowerCase() === 'epub' && !hasReadAlong(file))
  const recent = text.value.filter((file) => lastTextUpdate(file) > 0).sort((a, b) => lastTextUpdate(b) - lastTextUpdate(a))[0]
  const read = recent ?? (hasReadAlong(primaryText) ? plain : undefined) ?? primaryText ?? text.value[0]
  const listen = files.value.find((file) => isAudioFormat(file.format!))
  const narrate = hasReadAlong(read) ? read : text.value.find(hasReadAlong)
  const result: { mode: Mode; file: BookDetailFile; label: string; percentage: number; updated?: string | null }[] = []
  if (read) {
    const position = props.positions[read.id]
    result.push({
      mode: 'read',
      file: read,
      label: t('book.detail.details.read'),
      percentage: position?.percentage ?? 0,
      updated: position?.textUpdatedAt ?? (!position?.narrationUpdatedAt ? position?.updatedAt : null),
    })
  }
  if (listen) {
    result.push({
      mode: 'listen',
      file: listen,
      label: finished.value ? t('book.card.dock.listenAgain') : t('book.detail.details.listen'),
      percentage: props.audio?.percentage ?? 0,
      updated: props.audio?.capturedAt,
    })
  }
  if (narrate) {
    const position = props.positions[narrate.id]
    result.push({
      mode: 'narrate',
      file: narrate,
      label: t('book.detail.details.readAlongAction'),
      percentage: position?.narrationPercentage ?? 0,
      updated: position?.narrationUpdatedAt,
    })
  }
  return result
})

const preferred = computed(() => {
  const ongoing = actions.value.filter((item) => item.percentage > 0 && item.percentage < 100)
  const latest = ongoing.sort((a, b) => (Date.parse(b.updated ?? '') || 0) - (Date.parse(a.updated ?? '') || 0))[0]
  const primaryMode = isAudioFormat(primary.value?.format ?? '') ? 'listen' : 'read'
  return (
    latest ??
    actions.value.find((item) => item.mode === primaryMode && item.percentage < 100) ??
    actions.value.find((item) => item.percentage < 100) ??
    actions.value[0]
  )
})

function closeMenu() {
  menuOpen.value = false
}
</script>
<template>
  <div v-if="primary" class="@container/resume flex flex-wrap items-center gap-2">
    <RouterLink
      v-for="action in actions"
      :key="action.mode"
      :data-test="'resume-' + action.mode"
      :to="location(action.file, action.mode === 'narrate' ? 'narrate' : undefined)"
      class="inline-flex min-h-12 items-center justify-center gap-1.5 rounded-full px-3 py-2 text-sm font-semibold transition-colors @min-[20rem]/resume:gap-2 @min-[20rem]/resume:px-4 @min-[27rem]/resume:px-5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      :class="
        preferred === action ? 'bg-primary text-primary-foreground hover:opacity-90' : 'bg-card text-foreground ring-1 ring-border hover:ring-primary'
      "
    >
      <component :is="icons[action.mode]" :size="18" aria-hidden="true" />
      {{ action.label }}
      <span
        v-if="action.percentage > 0"
        class="border-s border-current/25 ps-1.5 text-xs tabular-nums @min-[20rem]/resume:ps-2 @min-[27rem]/resume:ms-1 @min-[27rem]/resume:ps-3"
        >{{ progressPercentLabel(action.percentage, t) }}</span
      >
    </RouterLink>
    <Popover v-if="text.length > 1" v-model:open="menuOpen">
      <PopoverTrigger as-child>
        <button type="button" class="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-medium hover:bg-muted">
          <Layers :size="16" aria-hidden="true" />{{ t('book.detail.details.chooseFormat') }}
        </button>
      </PopoverTrigger>
      <PopoverContent class="max-h-80 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto p-1" align="start">
        <RouterLink
          v-for="file in text"
          :key="file.id"
          :to="location(file)"
          class="flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted"
          @click="closeMenu"
        >
          <span class="flex-1">{{ formatKeyName(fileFormatKey(file)!) }}</span>
          <span class="text-xs text-muted-foreground">{{ formatBytes(file.sizeBytes) }}</span>
          <span v-if="positions[file.id]?.percentage" class="text-xs text-primary tabular-nums">{{
            progressPercentLabel(positions[file.id]!.percentage, t)
          }}</span>
        </RouterLink>
      </PopoverContent>
    </Popover>
    <RouterLink
      :to="location(primary, 'peek')"
      :title="t('book.detail.details.peek')"
      :aria-label="t('book.detail.details.peek')"
      class="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <Eye :size="16" aria-hidden="true" /><span class="hidden @min-[27rem]/resume:inline">{{ t('book.detail.details.peek') }}</span>
    </RouterLink>
  </div>
</template>
