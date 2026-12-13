<script setup lang="ts">
import { ChevronDown } from '@lucide/vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { normalizeBookDetailTab, type BookDetailTab } from '@/features/book/lib/book-detail-tabs'

const props = defineProps<{ bookId: number; canEditMetadata?: boolean; hasChapters?: boolean }>()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()

const activeTab = computed(() => {
  const requested = normalizeBookDetailTab(route.query.tab)
  return requested === 'edit' && !props.canEditMetadata ? 'details' : requested
})

const tabs = computed<{ label: string; tab: BookDetailTab }[]>(() => {
  const result: { label: string; tab: BookDetailTab }[] = [{ label: t('book.detail.tabs.details'), tab: 'details' }]
  if (props.canEditMetadata) {
    result.push({ label: t('book.detail.tabs.editMetadata'), tab: 'edit' })
  }
  result.push({ label: t('book.detail.tabs.files'), tab: 'files' })
  if (props.hasChapters) result.push({ label: t('book.detail.tabs.chapters'), tab: 'chapters' })
  result.push({ label: t('book.detail.tabs.readingLog'), tab: 'reading-log' })
  result.push({ label: t('book.detail.tabs.highlights'), tab: 'highlights' })
  return result
})

function navigate(tab: BookDetailTab) {
  router.push({ name: 'book-detail', params: { bookId: props.bookId }, query: { tab } })
}
function changeTab(event: Event) {
  if (event.target instanceof HTMLSelectElement) navigate(normalizeBookDetailTab(event.target.value))
}
</script>

<template>
  <div class="@container/tabs flex flex-1 min-w-0 items-center">
    <div class="relative ms-auto flex min-w-0 items-center @min-[37rem]/tabs:hidden">
      <select
        :aria-label="t('book.actions.bookDetails')"
        :value="activeTab"
        class="min-h-11 min-w-0 max-w-full cursor-pointer appearance-none truncate rounded-full bg-card ps-4 pe-9 text-sm font-semibold text-foreground ring-1 ring-border"
        @change="changeTab"
      >
        <option v-for="item in tabs" :key="item.tab" :value="item.tab">{{ item.label }}</option>
      </select>
      <ChevronDown class="pointer-events-none absolute end-3 size-4 text-primary" aria-hidden="true" />
    </div>
    <div class="hidden min-w-0 items-center gap-1 overflow-x-auto @min-[37rem]/tabs:flex">
      <button
        v-for="tabItem in tabs"
        :key="tabItem.tab"
        class="min-h-11 rounded-full px-3 text-sm font-medium whitespace-nowrap transition-colors"
        :aria-current="activeTab === tabItem.tab ? 'page' : undefined"
        :class="activeTab === tabItem.tab ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'"
        @click="navigate(tabItem.tab)"
      >
        {{ tabItem.label }}
      </button>
    </div>
  </div>
</template>
