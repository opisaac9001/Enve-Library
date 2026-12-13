<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { ListPlus } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { addToQueue } from './useQueue'

const props = defineProps<{ bookId: number; compact?: boolean }>()
const router = useRouter()
const busy = ref(false)
async function add() {
  if (busy.value) return
  busy.value = true
  try {
    const response = await addToQueue(props.bookId)
    if (response.status === 409) {
      toast.error('Up next is full. Remove a book to make room.')
    } else if (response.ok) {
      toast.success('Saved in Up next', {
        action: {
          label: 'View list',
          onClick: () => {
            void router.push('/up-next')
          },
        },
      })
    } else throw new Error()
  } catch {
    toast.error('Could not save to Up next. Please try again.')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <button
    type="button"
    :disabled="busy"
    class="inline-flex items-center justify-center gap-2 text-sm font-medium hover:bg-accent disabled:opacity-60"
    :class="compact ? 'size-11 rounded-full text-primary' : 'min-h-10 w-full rounded-md border border-input bg-background px-3'"
    aria-label="Add to Up next"
    title="Add to Up next"
    @click="add"
  >
    <ListPlus :size="18" aria-hidden="true" /><template v-if="!compact">Add to Up next</template>
  </button>
</template>
