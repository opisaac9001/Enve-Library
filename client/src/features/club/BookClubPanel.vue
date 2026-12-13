<script setup lang="ts">
import { RefreshCw } from '@lucide/vue'
import { useClubs } from './useClubs'
import ClubDiscussion from './ClubDiscussion.vue'
const props = defineProps<{ bookId: number }>()
const { list, room, current, busy, error, message, checkpoint, refresh, changeClub, offline, removePost, selectCheckpoint, post } = useClubs(
  props.bookId,
)
</script>
<template>
  <div class="min-w-0 space-y-3 py-2" @keydown.stop>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="busy && !room" role="status">Loading discussions…</p>
    <div v-if="room && current" class="space-y-3">
      <div class="flex items-center gap-2">
        <select
          class="min-h-10 min-w-0 flex-1 rounded-lg border border-input bg-card px-2 text-sm"
          :value="room.id"
          aria-label="Choose a club"
          :disabled="busy"
          @change="changeClub"
        >
          <option v-for="item in list" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
        <button aria-label="Refresh discussion" class="rounded-full p-3 hover:bg-accent" :disabled="busy" @click="refresh">
          <RefreshCw :size="16" />
        </button>
      </div>
      <ClubDiscussion
        compact
        :club-id="room.id"
        v-model="message"
        :current="current"
        :host="room.host"
        @offline="offline"
        @remove="removePost"
        :busy="busy"
        :checkpoint="checkpoint"
        @select="selectCheckpoint"
        @post="post"
      />
    </div>
    <RouterLink
      v-if="!busy"
      :to="{ name: 'clubs', query: room ? { club: room.id } : { book: bookId } }"
      class="inline-flex min-h-10 items-center font-medium text-primary hover:underline"
      >{{ room ? 'Open club' : 'Nominate this book' }}</RouterLink
    >
  </div>
</template>
