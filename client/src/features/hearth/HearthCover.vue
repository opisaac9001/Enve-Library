<script setup lang="ts">
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import type { ShelfBook } from './catalog'

defineProps<{ book: ShelfBook }>()
const { coverUrl } = useCoverVersions()
</script>

<template>
  <span class="hearth-cover relative block aspect-[2/3] shrink-0 overflow-hidden">
    <BookCoverArtwork :src="coverUrl(book.id)" :has-cover="book.hasCover" :title="book.title" :author-line="book.byline" :seed="'book' + book.id" />
  </span>
</template>
