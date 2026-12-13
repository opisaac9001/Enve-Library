<script setup lang="ts">
import { ref, watch, type Component } from 'vue'
import { BookOpen, ClipboardPaste, Clock, Headphones, Users, History, Sparkles, NotebookPen } from '@lucide/vue'
import { useMagicShelf } from './composables/useMagicShelf'
import { parseGrimmoryShelfJson, type TranslationResult } from './lib/grimmory-rules'
import { MAGIC_SHELF_PRESETS, type MagicShelfPreset } from './lib/presets'

const PRESET_ICONS: Record<string, Component> = { Sparkles, BookOpen, Headphones, Clock, Users, History, NotebookPen }

const { busyKey, createError, matchCount, createShelf } = useMagicShelf()
const importText = ref('')
const importName = ref('')
const parsed = ref<TranslationResult | null>(null)
const importCount = ref<number | null>(null)
const importError = ref<string | null>(null)
const checking = ref(false)

watch(importText, resetPreview)

function resetPreview() {
  parsed.value = null
  importCount.value = null
  importError.value = null
}

function createPreset(preset: MagicShelfPreset) {
  void createShelf(preset.key, preset)
}

async function previewImport() {
  resetPreview()
  const result = parseGrimmoryShelfJson(importText.value.trim())
  parsed.value = result
  if (!result.filter) return
  checking.value = true
  try {
    importCount.value = await matchCount(result.filter)
  } catch (e: unknown) {
    importError.value = e instanceof Error ? e.message : 'The translated filter could not be checked.'
  } finally {
    checking.value = false
  }
}

function createImported() {
  const filter = parsed.value?.filter
  const name = importName.value.trim()
  if (!filter || !name) return
  void createShelf('import', { name, icon: 'Sparkles', filter, defaultSort: [{ field: 'title', dir: 'asc' }] })
}
</script>

<template>
  <section class="hearth-card rounded-2xl border border-border bg-card p-5 sm:p-6">
    <div class="flex items-start gap-3">
      <Sparkles :size="22" class="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
      <div>
        <h2 class="font-serif text-xl font-semibold">Magic shelves</h2>
        <p class="mt-1 text-sm text-muted-foreground">Choose a rule to create a private shelf. It updates as you read and add books.</p>
      </div>
    </div>

    <div class="mt-4 grid gap-2 sm:grid-cols-2">
      <button
        v-for="preset in MAGIC_SHELF_PRESETS"
        :key="preset.key"
        type="button"
        :disabled="busyKey !== null"
        class="flex items-start gap-3 rounded-xl border border-border bg-background p-3 text-left transition-colors hover:border-primary disabled:opacity-60"
        @click="createPreset(preset)"
      >
        <component :is="PRESET_ICONS[preset.icon]" :size="18" class="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
        <span class="min-w-0">
          <span class="block text-sm font-semibold">{{ busyKey === preset.key ? 'Creating shelf…' : preset.name }}</span>
          <span class="block text-xs text-muted-foreground">{{ preset.description }}</span>
        </span>
      </button>
    </div>
    <p v-if="createError" role="alert" class="mt-3 text-sm text-destructive">{{ createError }}</p>

    <details class="mt-4 rounded-xl border border-border bg-background p-3 text-sm">
      <summary class="flex cursor-pointer items-center gap-2 font-semibold">
        <ClipboardPaste :size="15" class="shrink-0 text-primary" aria-hidden="true" />Import shelf rules
      </summary>
      <p class="mt-2 text-muted-foreground">
        Paste the filter JSON or a full shelf export. Check the matching books before saving. Unsupported rules block the import.
      </p>
      <textarea
        v-model="importText"
        :disabled="checking"
        rows="6"
        spellcheck="false"
        aria-label="Shelf filter JSON"
        placeholder='{"type":"group","join":"and","rules":[{"field":"authors","operator":"includes_any","value":["Ursula K. Le Guin"]}]}'
        class="mt-2 w-full rounded-lg border border-input bg-card p-3 font-mono text-xs"
      ></textarea>
      <div class="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          :disabled="!importText.trim() || checking"
          class="min-h-10 rounded-full border border-border px-4 font-medium hover:bg-accent disabled:opacity-60"
          @click="previewImport"
        >
          {{ checking ? 'Checking…' : 'Translate and check' }}
        </button>
        <span v-if="importCount !== null" role="status" class="text-muted-foreground">
          {{ parsed?.translated }} {{ parsed?.translated === 1 ? 'rule' : 'rules' }} translated, {{ importCount }} matching
          {{ importCount === 1 ? 'book' : 'books' }}
        </span>
      </div>
      <ul v-if="parsed && parsed.issues.length > 0" class="mt-2 space-y-1 text-xs">
        <li v-for="(issue, index) in parsed.issues" :key="index" :class="issue.severity === 'error' ? 'text-destructive' : 'text-muted-foreground'">
          {{ issue.message }}
        </li>
      </ul>
      <p v-if="importError" role="alert" class="mt-2 text-destructive">{{ importError }}</p>
      <div v-if="parsed?.filter && importCount !== null" class="mt-3 flex flex-wrap items-center gap-2">
        <input
          v-model="importName"
          maxlength="255"
          placeholder="Shelf name"
          aria-label="Shelf name"
          class="min-h-10 min-w-0 flex-1 rounded-lg border border-input bg-card px-3"
        />
        <button
          type="button"
          :disabled="!importName.trim() || busyKey !== null"
          class="min-h-10 rounded-full bg-primary px-5 font-semibold text-primary-foreground disabled:opacity-60"
          @click="createImported"
        >
          {{ busyKey === 'import' ? 'Creating shelf…' : 'Create private shelf' }}
        </button>
      </div>
    </details>
  </section>
</template>
