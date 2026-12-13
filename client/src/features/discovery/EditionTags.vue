<script setup lang="ts">
import { computed, ref } from 'vue'
import { ENVE_DISCOVERY_TAG_LIMIT, type EnveDiscoveryTag } from '@bookorbit/types'
import { matchingTag } from '@/features/book/lib/matching-tag'

const props = defineProps<{ tags: EnveDiscoveryTag[]; selected: number[]; query: string }>()
const emit = defineEmits<{ toggle: [id: number] }>()
const expanded = ref(false)
const preview = 3
const match = computed(() =>
  matchingTag(
    props.tags.map((tag) => tag.name),
    props.query,
  ),
)
const visible = computed(() => {
  const highlighted = (tag: EnveDiscoveryTag) => tag.name === match.value || props.selected.includes(tag.id)
  const ordered = [...props.tags.filter(highlighted), ...props.tags.filter((tag) => !highlighted(tag))]
  return expanded.value ? ordered : ordered.slice(0, preview)
})

function toggle(id: number) {
  emit('toggle', id)
}

function toggleExpanded() {
  expanded.value = !expanded.value
}
</script>

<template>
  <div v-if="tags.length" class="mt-2 flex flex-wrap gap-1 text-xs">
    <button
      v-for="tag in visible"
      :key="tag.id"
      type="button"
      class="max-w-full truncate rounded-full px-2.5 py-1.5 font-medium hover:text-primary disabled:opacity-60"
      :class="selected.includes(tag.id) || tag.name === match ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'"
      :title="tag.name"
      :aria-pressed="selected.includes(tag.id)"
      :disabled="selected.length >= ENVE_DISCOVERY_TAG_LIMIT && !selected.includes(tag.id)"
      @click="toggle(tag.id)"
    >
      {{ tag.name }}
    </button>
    <button
      v-if="tags.length > preview"
      type="button"
      class="rounded-full px-2.5 py-1.5 font-semibold text-primary hover:bg-primary/10"
      :aria-expanded="expanded"
      @click="toggleExpanded"
    >
      {{ expanded ? 'Fewer tags' : '+' + (tags.length - preview) }}<span v-if="!expanded" class="sr-only"> more tags</span>
    </button>
  </div>
</template>
