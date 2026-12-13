<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import BookDetailTabs from './BookDetailTabs.vue'
import { useBookNavigation } from '../../composables/useBookNavigation'

const props = defineProps<{ bookId: number; canEditMetadata?: boolean; hasChapters?: boolean; parentLibrary?: { id: number; name: string } | null }>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const { bookIds, getNextId, getPrevId, hasContext, currentIndex, total } = useBookNavigation()

const nextId = ref<number | null>(null)
const prevId = ref<number | null>(null)
const index = computed(() => currentIndex(props.bookId))

watch(
  [() => props.bookId, bookIds],
  async ([id], _, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    prevId.value = getPrevId(id) ?? null
    nextId.value = null
    const next = await getNextId(id)
    if (current) nextId.value = next ?? null
  },
  { immediate: true },
)

async function navigateToBook(id: number) {
  await router.push({ name: 'book-detail', params: { bookId: id }, query: route.query })
}
function previousBook() {
  if (prevId.value) void navigateToBook(prevId.value)
}

function nextBook() {
  if (nextId.value) void navigateToBook(nextId.value)
}
</script>

<template>
  <div
    class="flex items-stretch border-b shrink-0 h-14 px-3 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:px-6"
  >
    <template v-if="parentLibrary">
      <RouterLink
        :to="{ name: 'library', params: { id: parentLibrary.id } }"
        class="-ms-1.5 me-2 flex h-11 min-w-11 shrink-0 justify-center items-center gap-1 self-center rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:text-foreground"
        :aria-label="t('book.detail.header.backToLibrary', { library: parentLibrary.name })"
      >
        <ChevronLeft :size="15" class="shrink-0 rtl:rotate-180" aria-hidden="true" />
        <span class="max-w-[26vw] truncate sm:max-w-[10rem]">{{ parentLibrary.name }}</span>
      </RouterLink>
      <span class="me-2 h-4 w-px shrink-0 self-center bg-border" aria-hidden="true" />
    </template>
    <BookDetailTabs :book-id="bookId" :can-edit-metadata="canEditMetadata" :has-chapters="hasChapters" />

    <div v-if="hasContext" class="hidden shrink-0 items-center gap-1 sm:flex sm:ms-2 sm:border-s sm:ps-2">
      <span v-if="index !== -1" class="text-xs text-muted-foreground mr-2 font-medium tabular-nums">
        {{ index + 1 }} <span class="opacity-50">/</span> {{ total }}
      </span>
      <button
        @click="previousBook"
        :disabled="!prevId"
        class="size-11 flex items-center justify-center rounded-full transition-colors"
        :class="prevId ? 'text-foreground hover:bg-muted' : 'text-muted-foreground cursor-not-allowed'"
        :title="t('book.detail.header.previousBook')"
      >
        <ChevronLeft :size="16" />
      </button>
      <button
        @click="nextBook"
        :disabled="!nextId"
        class="size-11 flex items-center justify-center rounded-full transition-colors"
        :class="nextId ? 'text-foreground hover:bg-muted' : 'text-muted-foreground cursor-not-allowed'"
        :title="t('book.detail.header.nextBook')"
      >
        <ChevronRight :size="16" />
      </button>
    </div>
  </div>
</template>
