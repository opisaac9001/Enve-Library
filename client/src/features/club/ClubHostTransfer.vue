<script setup lang="ts">
import { ref } from 'vue'
import { Users } from '@lucide/vue'
import type { ClubHostCandidates } from '@bookorbit/types'
import { clubRequest } from './useClubs'

const props = defineProps<{ clubId: number; busy: boolean }>()
const emit = defineEmits<{ transfer: [userId: number] }>()
const page = ref<ClubHostCandidates>()
const selected = ref<ClubHostCandidates['members'][number]>()
const loading = ref(false)
const failure = ref('')
const secondary = 'min-h-11 rounded-full border border-input px-4 text-sm font-medium hover:bg-accent disabled:opacity-50'

async function loadPage() {
  if (loading.value || props.busy) return
  loading.value = true
  failure.value = ''
  const after = page.value?.next
  try {
    page.value = await clubRequest<ClubHostCandidates>('/' + props.clubId + '/members' + (after ? '?after=' + after : ''))
  } catch {
    failure.value = 'Could not load readers. Refresh the club and try again.'
  } finally {
    loading.value = false
  }
}

function close() {
  page.value = undefined
  selected.value = undefined
  failure.value = ''
}

function choose(member: ClubHostCandidates['members'][number]) {
  selected.value = member
}

function transfer() {
  if (!props.busy && selected.value) emit('transfer', selected.value.id)
}
</script>

<template>
  <section class="hearth-card space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-6">
    <h3 class="flex items-center gap-2 font-serif text-xl font-semibold"><Users :size="19" />Club host</h3>
    <template v-if="selected">
      <p class="break-words text-sm">
        Make <strong>{{ selected.name }}</strong> (reader #{{ selected.id }}) the new host?
      </p>
      <p class="text-sm text-muted-foreground">
        You’ll stay in the club as a reader. Unused invitations will expire. Only the new host can transfer the role back.
      </p>
      <div class="flex flex-wrap gap-2">
        <button :class="secondary" :disabled="busy" @click="close">Cancel</button>
        <button
          class="min-h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50"
          :disabled="busy"
          @click="transfer"
        >
          Confirm transfer
        </button>
      </div>
    </template>
    <template v-else-if="page">
      <p v-if="!page.members.length" class="text-sm text-muted-foreground">No eligible readers on this page.</p>
      <p v-else class="text-sm text-muted-foreground">Choose a reader to take over.</p>
      <div class="max-h-64 overflow-y-auto">
        <button
          v-for="member in page.members"
          :key="member.id"
          class="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 text-left text-sm hover:bg-accent"
          :disabled="busy || loading"
          @click="choose(member)"
        >
          <span class="min-w-0 break-words">{{ member.name }}</span><span class="text-xs text-muted-foreground">#{{ member.id }}</span>
        </button>
      </div>
      <div class="flex flex-wrap gap-2">
        <button :class="secondary" :disabled="busy || loading" @click="close">Cancel</button>
        <button v-if="page.next" :class="secondary" :disabled="busy || loading" @click="loadPage">More readers</button>
      </div>
    </template>
    <button v-else :class="secondary" :disabled="busy || loading" @click="loadPage">Transfer hosting</button>
    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Loading readers…</p>
    <p v-if="failure" role="alert" class="text-sm">{{ failure }}</p>
  </section>
</template>
