<script setup lang="ts">
import { computed, ref } from 'vue'
import { JOURNAL_IMPORT_BATCH } from '@bookorbit/types'
import { ArrowLeft, ArrowRight, BookOpen, Check, FileUp, LockKeyhole, Search } from '@lucide/vue'
import AnnotationBookThumb from '@/features/annotations/components/AnnotationBookThumb.vue'
import GoalImport from '@/features/reading-goals/GoalImport.vue'
import { useJournalTransfer } from './useJournalTransfer'
const props = defineProps<{ accountId: number }>()
const emit = defineEmits<{ close: [] }>()
const {
  file,
  index,
  current,
  completed,
  term,
  choices,
  destination,
  searching,
  busy,
  applying,
  stopping,
  stop,
  jump,
  toggleAll,
  checked,
  imported,
  progress,
  error,
  selected,
  previewPage,
  pageSize,
  page,
  read,
  reset,
  choose,
  toggle,
  review,
  save,
  previous,
  next,
  back,
  forward,
  changeEdition,
  search,
} = useJournalTransfer(props.accountId)
const savingGoals = ref(false)
function goalStatus(value: boolean) {
  savingGoals.value = value
}
const result = computed(() => imported.value ?? checked.value)
const start = computed(() => previewPage.value * pageSize)
const pill =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-input px-4 text-sm font-medium hover:bg-accent disabled:opacity-50'
const primary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50'
function close() {
  emit('close')
}
</script>
<template>
  <section class="hearth-card min-w-0 space-y-5 rounded-2xl border border-border bg-card p-4 sm:p-6" aria-label="Import notes">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="flex items-center gap-2 font-serif text-2xl font-semibold"><FileUp class="text-primary" :size="22" />Import notes</h2>
      <button :class="pill" :disabled="busy || savingGoals" @click="close"><ArrowLeft :size="16" />Back to notebook</button>
    </div>
    <p class="flex items-start gap-2 text-sm text-muted-foreground">
      <LockKeyhole :size="16" class="mt-0.5 shrink-0" />Only you can see these entries. Your file stays in this tab. Checking sends the selected notes
      to your library without saving them.
    </p>
    <template v-if="!file">
      <div class="space-y-2 rounded-xl border border-dashed border-input p-5 text-sm">
        <h3 class="font-semibold">Choose an export</h3>
        <p>
          Open <strong>journal.json</strong> from Enve Book Club to review your notes and yearly goals, or choose
          <strong>notebook-export.md</strong> from a Markdown notebook export.
        </p>
        <p class="text-muted-foreground">Up to 8 MB and 20,000 entries. Passages become journal quotes. Your reading position stays where it is.</p>
        <input
          aria-label="Journal export"
          type="file"
          accept=".json,.md,application/json,text/markdown"
          :disabled="busy"
          class="mt-2 block w-full max-w-full text-sm file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-full file:bg-primary file:px-5 file:font-semibold file:text-primary-foreground"
          @change="read"
        />
      </div>
    </template>
    <GoalImport v-if="file?.goals" :incoming="file.goals" :disabled="busy" @saving="goalStatus" />
    <template v-if="file && !current">
      <p class="text-sm text-muted-foreground">
        No journal entries to import.<span v-if="file.skipped"> {{ file.skipped }} skipped.</span>
      </p>
      <button :class="pill" :disabled="savingGoals" @click="reset">Choose a different file</button>
    </template>
    <template v-if="file && current">
      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div>
          <p class="text-xs font-semibold tracking-wider text-primary uppercase">
            {{ file.source === 'club' ? 'Book Club journal' : 'Markdown notebook' }} · {{ file.count }} {{ file.count === 1 ? 'entry' : 'entries' }}
          </p>
          <p class="mt-1 text-sm text-muted-foreground">
            Group
            <input
              v-if="file.books.length > 3"
              type="number"
              min="1"
              :max="file.books.length"
              :value="index + 1"
              :disabled="busy"
              aria-label="Go to group"
              class="min-h-11 w-20 rounded-lg border border-input bg-background px-2 text-foreground"
              @change="jump"
            />
            <template v-else>{{ index + 1 }}</template> of {{ file.books.length }} · {{ completed.size }} imported
          </p>
        </div>
        <div class="flex gap-2" v-if="file.books.length > 1">
          <button :class="pill" :disabled="busy || !index" @click="previous"><ArrowLeft :size="15" />Previous</button>
          <button :class="pill" :disabled="busy || index + 1 === file.books.length" @click="next">Next book<ArrowRight :size="15" /></button>
        </div>
      </div>
      <p v-if="file.skipped" role="status" class="text-sm">
        {{ file.skipped }} skipped. Empty, invalid, repeated ID or oversized entries stay in the original file.
      </p>
      <div class="space-y-1 break-words">
        <h3 class="font-serif text-2xl font-semibold">{{ current.title }}</h3>
        <p v-if="current.author || current.isbn" class="text-sm text-muted-foreground">
          {{ [current.author, current.isbn].filter(Boolean).join(' · ') }}
        </p>
        <p v-if="current.unassigned" class="text-sm">This entry has no book. Choose where to keep it or leave it in your export.</p>
        <div class="flex items-center gap-3 text-sm">
          <span class="text-muted-foreground">{{ selected.size }} of {{ current.entries.length }} selected</span>
          <button v-if="current.entries.length > pageSize" class="min-h-11 font-medium hover:underline" :disabled="busy" @click="toggleAll">
            {{ selected.size ? 'Clear selection' : 'Select all' }}
          </button>
        </div>
      </div>
      <div class="divide-y divide-border rounded-xl border border-border bg-background/60">
        <label v-for="(entry, i) in page" :key="start + i" class="flex cursor-pointer gap-3 p-4">
          <input
            type="checkbox"
            class="mt-1 size-4 shrink-0 accent-primary"
            :checked="selected.has(start + i)"
            :disabled="busy"
            :aria-label="'Import entry ' + (start + i + 1)"
            @change="toggle(start + i)"
          />
          <span class="min-w-0 flex-1 space-y-2 break-words">
            <span v-if="entry.chapterTitle || entry.createdAt" class="block text-xs font-medium text-muted-foreground">{{
              [entry.chapterTitle, entry.createdAt?.slice(0, 10)].filter(Boolean).join(' · ')
            }}</span>
            <span v-if="entry.quote" class="block max-h-44 overflow-y-auto border-l-2 border-primary pl-3 font-serif whitespace-pre-wrap">{{
              entry.quote
            }}</span>
            <span class="block max-h-44 overflow-y-auto text-sm whitespace-pre-wrap">{{ entry.body }}</span>
          </span>
        </label>
      </div>
      <div v-if="current.entries.length > pageSize" class="flex flex-wrap items-center justify-between gap-2">
        <button :class="pill" :disabled="!previewPage" @click="back">Earlier entries</button>
        <span class="text-sm">{{ start + 1 }}–{{ start + page.length }} of {{ current.entries.length }}</span>
        <button :class="pill" :disabled="start + page.length === current.entries.length" @click="forward">More entries</button>
      </div>
      <div class="space-y-3">
        <h3 class="flex items-center gap-2 text-sm font-semibold"><BookOpen :size="16" />Choose the edition in your library</h3>
        <template v-if="!destination">
          <label
            class="flex min-h-11 items-center gap-2 rounded-xl border border-input bg-background px-3 text-sm focus-within:ring-2 focus-within:ring-ring"
          >
            <Search :size="16" /><input
              v-model="term"
              type="search"
              aria-label="Find a library book"
              maxlength="1000"
              placeholder="Search by title"
              class="min-w-0 flex-1 bg-transparent outline-none"
              @input="search"
            />
          </label>
          <p v-if="searching" role="status" class="text-sm">Finding books…</p>
          <p v-else-if="term.trim() && !choices.length && !error" class="text-sm text-muted-foreground">No matching editions. Try a shorter title.</p>
          <div class="grid max-h-72 gap-2 overflow-y-auto">
            <button
              v-for="book in choices"
              :key="book.bookId"
              class="flex min-w-0 items-center gap-3 rounded-xl border border-border p-3 text-left hover:border-primary"
              @click="choose(book)"
            >
              <AnnotationBookThumb :book-id="book.bookId" class="h-14 w-10" />
              <span class="min-w-0 flex-1 break-words"
                ><strong class="block">{{ book.title || 'Untitled' }}</strong
                ><span class="text-xs text-muted-foreground">{{
                  [book.author, book.year, book.format?.toUpperCase(), '#' + book.bookId].filter(Boolean).join(' · ')
                }}</span></span
              >
              <ArrowRight :size="16" />
            </button>
          </div>
        </template>
        <div v-else class="flex flex-wrap items-center gap-3 rounded-xl border border-primary/50 bg-primary/5 p-3">
          <AnnotationBookThumb :book-id="destination.bookId" class="h-16 w-11" />
          <div class="min-w-28 flex-1 break-words">
            <p class="font-semibold">{{ destination.title || 'Untitled' }}</p>
            <p class="text-xs text-muted-foreground">
              {{ [destination.author, destination.year, destination.format?.toUpperCase(), '#' + destination.bookId].filter(Boolean).join(' · ') }}
            </p>
          </div>
          <button :class="pill" :disabled="busy" @click="changeEdition">Change book</button>
        </div>
      </div>
      <div v-if="result" role="status" class="space-y-1 text-sm">
        <p class="flex items-center gap-2 font-semibold">
          <Check :size="16" class="text-primary" />{{ result.fresh }} {{ imported ? 'added to your journal' : 'new' }} · {{ result.existing }} already
          here · {{ result.trashed }} in trash · {{ result.elsewhere }} on another book
        </p>
        <p class="text-muted-foreground">Existing notes and items in trash stay unchanged.</p>
      </div>
      <p v-if="busy" role="status" class="text-sm">{{ applying ? 'Importing' : 'Checking' }} {{ progress }} of {{ selected.size }}…</p>
      <div class="flex flex-wrap items-center gap-3">
        <button v-if="busy && selected.size > JOURNAL_IMPORT_BATCH" :class="pill" :disabled="stopping" @click="stop">
          {{ stopping ? 'Stopping…' : 'Stop after this batch' }}
        </button>
        <button v-if="destination && !checked && !imported && !busy" :class="primary" :disabled="busy || !selected.size" @click="review">
          Check entries
        </button>
        <button v-if="checked?.fresh" :class="primary" :disabled="busy" @click="save">
          Import {{ checked.fresh }} {{ checked.fresh === 1 ? 'entry' : 'entries' }}
        </button>
        <button v-if="result && index + 1 < file.books.length" :class="pill" :disabled="busy" @click="next">Continue to next book</button>
        <button class="min-h-11 text-sm font-medium text-muted-foreground hover:underline" :disabled="busy || savingGoals" @click="reset">
          Choose a different file
        </button>
      </div>
    </template>
    <p v-if="error" role="alert" class="text-sm">{{ error }}</p>
  </section>
</template>
