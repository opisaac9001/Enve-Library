<script setup lang="ts">
import { computed, ref } from 'vue'
import { Target } from '@lucide/vue'
import { useAnnualGoals } from './useAnnualGoals'
const props = defineProps<{ incoming: Record<string, number>; disabled: boolean }>()
const emit = defineEmits<{ saving: [value: boolean] }>()
const { goals, fallback, saving, error, save } = useAnnualGoals()
const selected = ref<string[]>([])
const message = ref('')
const years = computed(() => Object.keys(props.incoming).sort().reverse())

async function importGoals() {
  const changes = Object.fromEntries(selected.value.map((year) => [year, props.incoming[year]!]))
  emit('saving', true)
  const saved = await save(changes)
  emit('saving', false)
  selected.value = []
  message.value = saved ? 'Saved to your reading goals.' : ''
}
</script>
<template>
  <fieldset class="space-y-3 rounded-xl border border-border bg-background/60 p-4 text-sm" :disabled="disabled || saving">
    <h3 class="flex items-center gap-2 font-serif text-xl font-semibold"><Target :size="18" class="text-primary" />Reading goals</h3>
    <p class="text-muted-foreground">
      Choose which years to save. Each selection replaces that year’s target. Finished books come from your library history.
    </p>
    <div class="max-h-64 divide-y divide-border overflow-y-auto">
      <label v-for="year in years" :key="year" class="flex min-h-12 flex-wrap items-center gap-x-3 py-2">
        <input
          v-model="selected"
          class="size-4 accent-primary"
          type="checkbox"
          :value="year"
          :disabled="goals[year] === incoming[year]"
          :aria-label="'Import goal for ' + year"
          @change="message = ''"
        />
        <strong>{{ year }}</strong>
        <span>{{ incoming[year] }} {{ incoming[year] === 1 ? 'book' : 'books' }}</span>
        <span class="ml-auto text-xs text-muted-foreground">{{
          goals[year] === incoming[year] ? 'Already saved' : goals[year] ? 'Replaces ' + goals[year] : fallback ? 'Default · ' + fallback : 'New goal'
        }}</span>
      </label>
    </div>
    <button
      v-if="selected.length"
      class="min-h-11 rounded-full bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50"
      @click="importGoals"
    >
      {{ saving ? 'Saving…' : 'Save selected goals' }}
    </button>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </fieldset>
</template>
