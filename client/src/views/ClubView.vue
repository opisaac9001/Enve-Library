<script setup lang="ts">
import { ref, watch } from 'vue'
import ClubMeetup from '@/features/club/ClubMeetup.vue'
import ClubHostTransfer from '@/features/club/ClubHostTransfer.vue'
import ClubArchive from '@/features/club/ClubArchive.vue'
import ClubDiscussion from '@/features/club/ClubDiscussion.vue'
import { RefreshCw, BookOpen, Ticket } from '@lucide/vue'
import LibraryTitle from '@/components/LibraryTitle.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import { useClubs } from '@/features/club/useClubs'

const { coverUrl } = useCoverVersions()
const {
  plan,
  attend,
  cancelMeeting,
  finish,
  leave,
  offline,
  removePost,
  list,
  room,
  current,
  busy,
  name,
  code,
  invitation,
  error,
  message,
  checkpoint,
  finishBy,
  proposal,
  replacing,
  changeClub,
  selectCheckpoint,
  refresh,
  create,
  join,
  invite,
  dismiss,
  nominate,
  vote,
  start,
  transfer,
  post,
} = useClubs()
const confirmation = ref(false)
watch([() => room.value?.id, () => room.value?.host, () => current.value?.id], () => {
  confirmation.value = false
})
function confirmAction() {
  if (!confirmation.value) {
    confirmation.value = true
    return
  }
  confirmation.value = false
  if (room.value?.host) void finish()
  else void leave()
}
function reset() {
  confirmation.value = false
}
const field = 'min-w-0 min-h-11 rounded-xl border border-input bg-background px-3 text-sm'
const button =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50'
const secondary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-input px-4 text-sm font-medium hover:bg-accent disabled:opacity-50'
const card = 'hearth-card min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-6'
function dateLabel(date: string) {
  return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
</script>

<template>
  <div class="mx-auto max-w-6xl space-y-5 px-2 pb-24 sm:px-6 sm:pt-3" :aria-busy="busy">
    <LibraryTitle title="Book Clubs" />
    <div class="flex flex-wrap items-center gap-3">
      <select v-if="list.length" :value="room?.id" :disabled="busy" aria-label="Your clubs" :class="field" class="max-w-full" @change="changeClub">
        <option v-for="item in list" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
      <details class="min-w-0 flex-1 basis-56" :open="!list.length">
        <summary class="cursor-pointer text-sm font-medium">Create or join a club</summary>
        <div class="mt-3 flex flex-wrap gap-3">
          <form class="flex min-w-0 flex-1 basis-60 gap-2" @submit.prevent="create">
            <input v-model="name" :class="field" required maxlength="80" class="flex-1" aria-label="Club name" placeholder="Club name" />
            <button :class="button" :disabled="busy || !name.trim()">Create</button>
          </form>
          <form class="flex min-w-0 flex-1 basis-60 gap-2" @submit.prevent="join">
            <input
              v-model="code"
              :class="field"
              required
              autocomplete="off"
              class="flex-1"
              aria-label="Invitation code"
              placeholder="Invitation code"
            />
            <button :class="secondary" :disabled="busy || !code.trim()">Join</button>
          </form>
        </div>
      </details>
    </div>
    <p v-if="error" role="alert" class="rounded-xl border border-border bg-card p-4">{{ error }}</p>
    <div v-if="proposal" :class="card" class="flex flex-wrap items-center gap-3 space-y-0">
      <p class="min-w-0 flex-1 basis-48 break-words">
        Nominate <strong>{{ proposal.title }}</strong> {{ room ? 'for ' + room.name + '?' : 'after you create or join a club.' }}
      </p>
      <button :class="secondary" @click="dismiss">Cancel</button>
      <button v-if="room" :class="button" :disabled="busy" @click="nominate">Nominate</button>
    </div>
    <div v-if="room" class="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(18rem,1fr)]">
      <main class="min-w-0 space-y-5">
        <section :class="card">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0">
              <h2 class="break-words font-serif text-2xl font-semibold">{{ room.name }}</h2>
              <p class="text-sm text-muted-foreground">{{ room.readers }} {{ room.readers === 1 ? 'reader' : 'readers' }} · Private club</p>
            </div>
            <button :class="secondary" :disabled="busy" aria-label="Refresh club" @click="refresh"><RefreshCw :size="16" /></button>
          </div>
          <div v-if="current" class="hearth-ledge flex items-start gap-4 pb-5 sm:gap-6">
            <RouterLink :to="'/book/' + current.bookId" class="hearth-cover relative block aspect-[2/3] w-24 shrink-0 overflow-hidden sm:w-36">
              <BookCoverArtwork
                :src="coverUrl(current.bookId)"
                :has-cover="true"
                :title="current.title"
                author-line=""
                :seed="'book' + current.bookId"
              />
            </RouterLink>
            <div class="min-w-0 flex-1 space-y-3 py-1">
              <p class="text-[11px] font-semibold uppercase tracking-widest text-primary">Reading together</p>
              <h3 class="break-words font-serif text-xl font-semibold sm:text-3xl">{{ current.title }}</h3>
              <p v-if="current.finishBy" class="text-sm">Finish by {{ dateLabel(current.finishBy) }}</p>
              <progress :value="current.progress" max="100" class="h-2 w-full accent-primary" aria-label="Your reading position" />
              <p class="text-xs text-muted-foreground">{{ current.progress }}% read · Only visible to you</p>
              <RouterLink :class="button" :to="'/book/' + current.bookId"><BookOpen :size="16" />Open book</RouterLink>
            </div>
          </div>
          <p v-else-if="room.restricted">You need library access to join this read.</p>
          <p v-else>
            Choose a book from your library and select <strong>Read with a club</strong> to nominate it. The host can start the read from the ballot.
          </p>
        </section>
        <ClubMeetup
          v-if="current"
          :key="current.id + '-' + current.meeting?.id"
          :current="current"
          :host="room.host"
          :busy="busy"
          @plan="plan"
          @attend="attend"
          @cancel="cancelMeeting"
        />
        <ClubDiscussion
          :key="current?.id"
          :club-id="room.id"
          v-if="current"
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
        <ClubArchive :key="room.id + '-' + current?.id" :club-id="room.id" :host="room.host" />
      </main>
      <aside class="min-w-0 space-y-5">
        <section :class="card">
          <h3 class="font-serif text-xl font-semibold">What’s next?</h3>
          <p class="text-sm text-muted-foreground">One vote per reader. You can change your vote until the host starts a read.</p>
          <label v-if="room.host && !room.restricted && room.ballot.length" class="flex flex-col gap-1 text-sm"
            >Finish by (optional)<input v-model="finishBy" :class="field" type="date"
          /></label>
          <article v-for="choice in room.ballot" :key="choice.id" class="space-y-3 border-t border-border pt-4">
            <RouterLink class="break-words font-serif text-lg font-semibold hover:underline" :to="'/book/' + choice.bookId">{{
              choice.title
            }}</RouterLink>
            <div class="flex flex-wrap gap-2">
              <button :class="choice.mine ? button : secondary" :aria-pressed="choice.mine" :disabled="busy" @click="vote(choice.id)">
                {{ choice.mine ? 'Voted' : 'Vote' }} · {{ choice.votes }}
              </button>
              <button v-if="room.host && !room.restricted" :class="secondary" :disabled="busy" @click="start(choice.id)">
                {{ replacing === choice.id ? 'Confirm change' : 'Start read' }}
              </button>
            </div>
            <p v-if="replacing === choice.id" class="text-sm">This closes the current discussion and resets votes.</p>
          </article>
          <RouterLink to="/hearth" class="inline-flex min-h-10 items-center font-medium text-primary hover:underline"
            >Find a book to nominate</RouterLink
          >
        </section>
        <section v-if="room.host" :class="card">
          <h3 class="flex items-center gap-2 font-serif text-xl font-semibold"><Ticket :size="19" />Invite a reader</h3>
          <p class="text-sm text-muted-foreground">
            Share a single-use code with another library account. Each code lasts 48 hours and replaces the previous one.
          </p>
          <code v-if="invitation" class="block select-all break-all rounded-xl bg-background p-3 text-sm">{{ invitation }}</code>
          <button :class="secondary" :disabled="busy" @click="invite">{{ invitation ? 'Replace code' : 'Create invitation' }}</button>
        </section>
        <ClubHostTransfer v-if="room.host && room.readers > 1" :key="room.id" :club-id="room.id" :busy="busy" @transfer="transfer" />
        <section v-if="!room.host || current" class="space-y-2 px-2">
          <p v-if="confirmation" class="text-sm">
            {{
              room.host
                ? 'This closes the discussion and any scheduled meeting. Your personal reading status stays the same.'
                : 'You’ll need a new invitation to return. Existing posts stay in the discussion.'
            }}
          </p>
          <button :class="secondary" :disabled="busy" @click="confirmAction">
            {{ confirmation ? 'Confirm' : room.host ? 'Archive this read' : 'Leave club' }}
          </button>
          <button v-if="confirmation" class="min-h-11 px-4 text-sm" @click="reset">Cancel</button>
        </section>
      </aside>
    </div>
    <section v-else-if="!busy && !error" :class="card">
      <h2 class="font-serif text-2xl">Read together</h2>
      <p>Create a private group or enter an invitation code. Vote on books from your library and unlock conversations as you read.</p>
    </section>
  </div>
</template>
