<script setup lang="ts">
import { computed, ref } from 'vue'
import { FileUp, LockKeyhole, NotebookPen, Search, ArrowLeft, ArrowRight } from '@lucide/vue'
import { BOOK_JOURNAL_BODY_MAX_LENGTH, BOOK_JOURNAL_QUOTE_MAX_LENGTH, NOTEBOOK_SEARCH_MAX_LENGTH } from '@bookorbit/types'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import { useNotebook } from './useNotebook'
const emit = defineEmits<{ transfer: [] }>()
function transfer() {
  emit('transfer')
}
const props = defineProps<{ bookId?: number }>()
const {
  query,
  filter,
  page,
  loading,
  saving,
  error,
  status,
  editor,
  confirming,
  trash,
  cursors,
  refresh,
  next,
  previous,
  start,
  edit,
  cancel,
  save,
  remove,
  restore,
} = useNotebook(props.bookId)
const { coverUrl } = useCoverVersions()
const labels = { journal: 'Journal', highlight: 'Highlight', bookmark: 'Bookmark', review: 'Review' }
const locked = computed(() => saving.value || !!editor.value)
const head = ref<HTMLElement>()
const field = 'min-h-11 min-w-0 rounded-xl border border-input bg-background px-3 text-sm'
const pill =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-input px-4 text-sm font-medium hover:bg-accent disabled:opacity-50'
const primary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50'
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
function focusHead() {
  head.value?.focus()
}
async function older() {
  await next()
  focusHead()
}
async function newer() {
  await previous()
  focusHead()
}
</script>
<template>
  <section ref="head" tabindex="-1" class="min-w-0 space-y-4 outline-none" aria-label="Private notebook" @keydown.stop>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-2 text-xs font-semibold text-foreground"
        ><LockKeyhole :size="14" />Only you</span
      >
      <button v-if="bookId && !editor" :class="primary" type="button" :disabled="saving" @click="start"><NotebookPen :size="16" />New entry</button>
      <button v-if="!bookId && !editor" :disabled="saving" :class="pill" type="button" @click="transfer"><FileUp :size="16" />Import notes</button>
      <RouterLink v-if="!bookId" to="/annotations" class="text-sm font-medium text-primary hover:underline">Manage highlights</RouterLink>
    </div>
    <form v-if="editor" class="space-y-3 rounded-2xl border border-primary/40 bg-primary/5 p-4" @submit.prevent="save">
      <h3 class="font-serif text-xl font-semibold">{{ editor.editing ? 'Edit journal entry' : 'New journal entry' }}</h3>
      <p v-if="!bookId" class="break-words text-sm">{{ page?.books[editor.bookId]?.title }}</p>
      <label class="block text-sm font-medium"
        >Passage (optional)
        <textarea
          v-model="editor.quote"
          rows="2"
          :maxlength="BOOK_JOURNAL_QUOTE_MAX_LENGTH"
          :disabled="saving"
          class="mt-1 block w-full py-2 font-serif"
          :class="field"
          placeholder="A line to remember"
        />
      </label>
      <label class="block text-sm font-medium"
        >Private note
        <textarea
          v-model="editor.body"
          rows="4"
          required
          :maxlength="BOOK_JOURNAL_BODY_MAX_LENGTH"
          :disabled="saving"
          class="mt-1 block w-full py-2"
          :class="field"
          placeholder="What would you like to remember?"
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <button type="submit" :class="primary" :disabled="saving || !editor.body.trim()">Save privately</button
        ><button type="button" :class="pill" :disabled="saving" @click="cancel">Cancel</button>
      </div>
    </form>
    <div v-else class="flex flex-wrap gap-2">
      <label v-if="!trash" class="flex min-w-36 flex-1 items-center gap-2 focus-within:ring-2 focus-within:ring-ring" :class="field">
        <Search :size="16" /><input
          v-model="query"
          type="search"
          :maxlength="NOTEBOOK_SEARCH_MAX_LENGTH"
          class="min-w-0 flex-1 bg-transparent outline-none"
          aria-label="Search notebook"
          placeholder="Search notebook"
        />
      </label>
      <select v-model="filter" :class="field" :disabled="saving" aria-label="Entry type">
        <option value="">All entries</option>
        <option value="journal">Journal</option>
        <option value="highlight">Highlights</option>
        <option value="bookmark">Bookmarks</option>
        <option value="review">Reviews</option>
        <option v-if="!bookId" value="trash">Trash</option>
      </select>
    </div>
    <p v-if="error" role="alert" class="text-sm">{{ error }} <button v-if="!editor" class="underline" @click="refresh">Retry</button></p>
    <p v-if="status" role="status" class="text-sm">{{ status }}</p>
    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Opening notebook…</p>
    <div
      v-else-if="page && !page.items.length && !error && !editor"
      class="rounded-2xl border border-border bg-card p-6 text-sm text-muted-foreground"
    >
      <p v-if="trash">Your trash is empty.</p>
      <p v-else-if="filter || query">No entries match this view.</p>
      <p v-else-if="bookId">Keep a passage or jot down a question for your next meeting. Your notes stay out of club discussions.</p>
      <p v-else>Open a book and choose <strong>My notebook</strong> to write your first entry. Highlights, bookmarks and reviews appear here too.</p>
    </div>
    <div v-if="page && !editor" class="grid min-w-0 gap-3">
      <article
        v-for="item in page.items"
        :key="item.kind + ':' + item.id"
        class="hearth-card flex min-w-0 items-start gap-4 rounded-2xl border border-border bg-card p-4"
        :class="{ 'sm:p-6': !bookId }"
      >
        <RouterLink
          v-if="!bookId"
          :to="'/book/' + item.bookId"
          :aria-label="'Open ' + page.books[item.bookId]?.title"
          class="hearth-cover relative hidden aspect-[2/3] w-20 shrink-0 overflow-hidden sm:block"
        >
          <BookCoverArtwork
            :src="coverUrl(item.bookId, 'thumbnail', page.books[item.bookId]?.coverVersion)"
            :has-cover="!!page.books[item.bookId]?.hasCover"
            :title="page.books[item.bookId]?.title || 'Untitled'"
            :author-line="page.books[item.bookId]?.author || ''"
            :seed="'book' + item.bookId"
          />
        </RouterLink>
        <div class="min-w-0 flex-1 space-y-2 break-words">
          <p class="text-xs font-medium text-muted-foreground">
            <span class="font-semibold text-primary">{{ labels[item.kind] }}</span> ·
            <time :datetime="item.createdAt">{{ date.format(new Date(item.createdAt)) }}</time>
          </p>
          <RouterLink v-if="!bookId" :to="'/book/' + item.bookId" class="block font-serif text-xl font-semibold hover:underline">{{
            page.books[item.bookId]?.title || 'Untitled'
          }}</RouterLink>
          <p v-if="'chapterTitle' in item && item.chapterTitle" class="text-xs text-muted-foreground">{{ item.chapterTitle }}</p>
          <blockquote
            v-if="item.kind === 'highlight' || (item.kind === 'journal' && item.quote)"
            class="border-l-2 border-primary pl-3 font-serif whitespace-pre-wrap"
          >
            {{ item.kind === 'highlight' ? item.text : item.quote }}
          </blockquote>
          <p v-if="item.kind === 'bookmark'" class="font-medium">{{ item.title }}</p>
          <p v-if="item.kind === 'review' && item.rating" class="text-sm text-primary">{{ item.rating }} / 5</p>
          <p class="whitespace-pre-wrap">{{ 'body' in item ? item.body : item.note }}</p>
          <button v-if="trash" :class="pill" :disabled="locked" @click="restore(item)">Restore</button>
          <div v-else-if="item.kind === 'journal'" class="flex flex-wrap gap-4 text-sm font-medium">
            <button class="min-h-10 hover:underline" :disabled="locked" @click="edit(item)">Edit entry</button>
            <button class="min-h-10 text-muted-foreground hover:underline" :disabled="locked" @click="remove(item)">
              {{ confirming === item.clientId ? 'Confirm trash' : 'Move to trash' }}
            </button>
          </div>
        </div>
      </article>
    </div>
    <div v-if="!editor && (page?.nextCursor || cursors.length)" class="flex flex-wrap gap-2">
      <button :disabled="!cursors.length || loading" :class="pill" @click="newer"><ArrowLeft :size="15" />Newer</button>
      <button :disabled="!page?.nextCursor || loading" :class="pill" @click="older">Older<ArrowRight :size="15" /></button>
    </div>
    <RouterLink v-if="bookId && !editor" to="/notebook" class="inline-flex min-h-10 items-center text-sm font-medium text-primary hover:underline"
      >All books in my notebook</RouterLink
    >
  </section>
</template>
