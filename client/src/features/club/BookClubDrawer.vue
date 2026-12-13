<script setup lang="ts">
import { computed, ref, defineAsyncComponent } from 'vue'
import { Users, NotebookPen } from '@lucide/vue'
const BookClubPanel = defineAsyncComponent(() => import('./BookClubPanel.vue'))
const PrivateNotebook = defineAsyncComponent(() => import('@/features/notebook/PrivateNotebook.vue'))
const props = defineProps<{ bookId: number; inline?: boolean }>()
const open = ref<'club' | 'notebook'>()
const visited = ref(false)
const clubVisited = ref(false)
function toggleClub() {
  clubVisited.value = true
  open.value = open.value === 'club' ? undefined : 'club'
}
function toggleNotebook() {
  visited.value = true
  open.value = open.value === 'notebook' ? undefined : 'notebook'
}
const button = computed(() =>
  props.inline
    ? 'inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium text-muted-foreground hover:text-primary aria-expanded:text-primary'
    : 'flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full border border-input bg-card px-3 text-sm font-medium hover:bg-accent aria-expanded:border-primary',
)
</script>
<template>
  <div class="min-w-0 space-y-3">
    <div class="flex flex-wrap items-center" :class="inline ? 'gap-x-5' : 'gap-2'">
      <button :class="button" :aria-expanded="open === 'club'" @click="toggleClub"><Users :size="16" />Read with a club</button>
      <button :class="button" :aria-expanded="open === 'notebook'" @click="toggleNotebook"><NotebookPen :size="16" />My notebook</button>
    </div>
    <div v-if="clubVisited" v-show="open === 'club'"><BookClubPanel :key="bookId" :book-id="bookId" /></div>
    <div v-if="visited" v-show="open === 'notebook'"><PrivateNotebook :key="bookId" :book-id="bookId" /></div>
  </div>
</template>
