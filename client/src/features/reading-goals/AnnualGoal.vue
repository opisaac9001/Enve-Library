<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowUpRight, ChevronDown, Target } from '@lucide/vue'
import { validReadingGoal, type ReadingGoalWidgetData } from '@bookorbit/types'
import { useAnnualGoals } from './useAnnualGoals'

const { data } = defineProps<{ data: ReadingGoalWidgetData }>()
const emit = defineEmits<{ refresh: [] }>()
const { goals, fallback, saving, error, save } = useAnnualGoals()
const editing = ref(false)
const editor = ref<HTMLFormElement>()
const confirmation = ref('')
const year = ref(0)
const target = ref<number | string>('')
const years = computed(() => {
  const current = data.year
  return [...new Set([current + 1, current, current - 1, ...Object.keys(goals.value).map(Number)])].sort((a, b) => b - a)
})
const goal = computed(() => goals.value[data.year] ?? fallback.value)
const remaining = computed(() => Math.max(0, (goal.value ?? 0) - data.completedBooks))
const button = 'min-h-11 rounded-full border border-input px-4 text-sm font-medium hover:bg-accent disabled:opacity-50'
function populate() {
  target.value = goals.value[year.value] ?? fallback.value ?? ''
  error.value = ''
}
async function toggle() {
  confirmation.value = ''
  editing.value = !editing.value
  if (editing.value) {
    year.value = data.year
    populate()
    await nextTick()
    const form = editor.value
    if (form && form.getBoundingClientRect().bottom > window.innerHeight - 104) form.scrollIntoView({ block: 'center' })
  }
}
async function update(value: number | null) {
  if (await save({ [year.value]: value })) {
    confirmation.value =
      value === null
        ? 'Removed the individual goal for ' + year.value + '.'
        : 'Saved ' + value + (value === 1 ? ' book' : ' books') + ' for ' + year.value + '.'
    editing.value = false
    emit('refresh')
  }
}
function submit() {
  if (validReadingGoal(String(year.value), target.value)) return update(target.value)
}
function reset() {
  return update(null)
}
</script>
<template>
  <section class="hearth-card space-y-4 rounded-2xl border border-border bg-card p-4 sm:px-6" aria-label="Reading goals">
    <div class="flex flex-wrap items-center gap-x-5 gap-y-3">
      <div class="flex flex-1 items-center gap-3">
        <Target class="shrink-0 text-primary" :size="24" />
        <div class="min-w-40">
          <h2 class="font-serif text-xl font-semibold">{{ data.year }} in books</h2>
          <RouterLink
            :to="{ name: 'reading-history', query: { year: String(data.year) } }"
            class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
          >
            {{ data.completedBooks }} {{ goal ? 'of ' + goal : data.completedBooks === 1 ? 'book' : 'books' }} finished <ArrowUpRight :size="14" />
          </RouterLink>
        </div>
      </div>
      <div v-if="goal" class="min-w-48 flex-1 space-y-2 text-xs">
        <div class="flex justify-between gap-2">
          <span class="font-medium">{{ remaining ? remaining + (remaining === 1 ? ' book left' : ' books left') : 'Goal reached' }}</span>
          <span class="text-muted-foreground">{{ goals[data.year] ? data.year + ' goal' : 'Default goal' }}</span>
        </div>
        <div
          role="progressbar"
          :aria-label="data.year + ' reading goal'"
          :aria-valuemax="goal"
          :aria-valuenow="Math.min(data.completedBooks, goal)"
          :aria-valuemin="0"
          class="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div class="h-full rounded-full bg-primary" :style="{ width: Math.min(100, (data.completedBooks * 100) / goal) + '%' }"></div>
        </div>
      </div>
      <button :class="button" :aria-expanded="editing" :disabled="saving" @click="toggle">
        {{ editing ? 'Close' : goal || Object.keys(goals).length ? 'Manage goals' : 'Set a goal' }}
        <ChevronDown :size="15" class="ml-1 inline" :class="{ 'rotate-180': editing }" />
      </button>
    </div>
    <p v-if="confirmation" role="status" class="text-sm text-muted-foreground">{{ confirmation }}</p>
    <form ref="editor" v-if="editing" class="space-y-3 border-t border-border pt-4 text-sm" @submit.prevent="submit">
      <p>
        Set a goal for one year.
        {{ fallback ? 'Other years use your dashboard default of ' + fallback + '.' : 'You can set a default for all other years on the dashboard.' }}
      </p>
      <div class="flex flex-wrap items-end gap-3">
        <label class="grid gap-1"
          >Year
          <select
            aria-label="Year"
            v-model.number="year"
            :disabled="saving"
            class="min-h-11 rounded-xl border border-input bg-background px-3"
            @change="populate"
          >
            <option v-for="item in years" :key="item" :value="item">
              {{ item }}{{ goals[item] ? ' · ' + goals[item] + (goals[item] === 1 ? ' book' : ' books') : '' }}
            </option>
          </select>
        </label>
        <label class="grid gap-1"
          >Target in books
          <input
            v-model.number="target"
            class="min-h-11 w-32 rounded-xl border border-input bg-background px-3"
            type="number"
            min="1"
            max="1000"
            step="1"
            required
            :disabled="saving"
          />
        </label>
        <button
          class="min-h-11 rounded-full bg-primary px-5 font-semibold text-primary-foreground disabled:opacity-50"
          :disabled="saving || !validReadingGoal(String(year), target) || goals[year] === target"
        >
          {{ saving ? 'Saving…' : 'Save goal' }}
        </button>
        <button v-if="goals[year]" type="button" :class="button" :disabled="saving" @click="reset">
          {{ fallback ? 'Use default' : 'Remove goal' }}
        </button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
    </form>
  </section>
</template>
