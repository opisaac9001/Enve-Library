<script setup lang="ts">
import { computed } from 'vue'
import type { TaxonomyKind } from '@bookorbit/types'

/**
 * A genre or tag on the book page. It links to that name's page when the server sent its id; a
 * name without one, or a copy only used to measure the row, stays plain text.
 */
const props = defineProps<{
  kind: TaxonomyKind
  name: string
  id?: number | null
}>()

const emit = defineEmits<{ navigate: [] }>()

const to = computed(() => (props.id ? { name: props.kind === 'tag' ? 'tag-detail' : 'genre-detail', params: { id: props.id } } : null))
const label = computed(() => (props.kind === 'tag' ? `#${props.name}` : props.name))
const chipClass = computed(() => (props.kind === 'tag' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'))

function handleClick() {
  emit('navigate')
}
</script>

<template>
  <RouterLink
    v-if="to"
    :to="to"
    class="inline-flex min-h-7 max-w-full shrink-0 items-center rounded-full px-3 text-xs font-medium wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    :class="chipClass"
    @click="handleClick"
    >{{ label }}</RouterLink
  >
  <span v-else class="inline-flex min-h-7 max-w-full shrink-0 items-center rounded-full px-3 text-xs font-medium wrap-anywhere" :class="chipClass">{{
    label
  }}</span>
</template>
