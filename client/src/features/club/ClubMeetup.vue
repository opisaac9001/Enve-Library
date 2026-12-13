<script setup lang="ts">
import { ref, computed } from 'vue'
import { CalendarDays, Download, Check } from '@lucide/vue'
import { CLUB_CHECKPOINTS, type ClubRoom } from '@bookorbit/types'
import { calendarFile, meetingTime } from './meeting'
const props = defineProps<{ current: NonNullable<ClubRoom['current']>; host: boolean; busy: boolean }>()
const emit = defineEmits<{ plan: [startsAt: string, checkpoint: number]; attend: []; cancel: [] }>()
const meeting = computed(() => props.current.meeting)
const ended = computed(() => !!meeting.value && Date.parse(meeting.value.startsAt) <= Date.now())
const point = ref(50)
const time = ref('')
const warning = ref('')
const confirm = ref(false)
function plan() {
  const date = new Date(time.value)
  if (!(date.getTime() > Date.now())) {
    warning.value = 'Choose a future date and time.'
    return
  }
  warning.value = ''
  emit('plan', date.toISOString(), point.value)
}
function cancel() {
  if (!confirm.value) {
    confirm.value = true
    return
  }
  confirm.value = false
  emit('cancel')
}
function attend() {
  emit('attend')
}
function download() {
  if (!meeting.value) return
  const url = URL.createObjectURL(new Blob([calendarFile(meeting.value)], { type: 'text/calendar;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'book-club.ics'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const button =
  'inline-flex gap-2 items-center min-h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50'
const chip = 'inline-flex gap-2 items-center min-h-11 rounded-full border border-input px-4 text-sm font-medium hover:bg-accent disabled:opacity-50'
const input = 'block mt-1 w-full max-w-full min-w-0 rounded-xl border border-input bg-background px-2 min-h-11'
</script>
<template>
  <section v-if="host || meeting" class="hearth-card min-w-0 space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-6">
    <h3 class="flex items-center gap-2 font-serif text-xl font-semibold">
      <CalendarDays class="text-primary" :size="20" />{{ ended ? 'Past meeting' : 'Next meeting' }}
    </h3>
    <template v-if="meeting">
      <time class="block font-medium" :datetime="meeting.startsAt">{{ meetingTime(meeting.startsAt) }}</time>
      <p class="text-sm text-muted-foreground">
        {{ meeting.checkpoint ? 'Read through ' + meeting.checkpoint + '%' : 'Before reading' }} · {{ meeting.going }} going
      </p>
      <p v-if="!ended && meeting.checkpoint > Math.max(current.progress, current.offline)" class="text-sm">
        You have {{ meeting.checkpoint - Math.max(current.progress, current.offline) }}% of the book left to reach this checkpoint.
      </p>
      <div v-if="!ended" class="flex flex-wrap gap-2">
        <button :class="meeting.attending ? button : chip" :aria-pressed="meeting.attending" :disabled="busy" @click="attend">
          <Check v-if="meeting.attending" :size="16" />{{ meeting.attending ? 'Going' : 'Count me in' }}
        </button>
        <button :class="chip" @click="download"><Download :size="16" />Calendar</button>
      </div>
      <p v-if="confirm" class="text-sm">This clears all RSVPs. Downloaded calendars won’t update.</p>
      <button v-if="host" class="min-h-10 text-sm text-muted-foreground hover:underline" :disabled="busy" @click="cancel">
        {{ confirm ? 'Confirm removal' : ended ? 'Clear meeting' : 'Cancel meeting' }}
      </button>
    </template>
    <form v-else class="space-y-3 text-sm" @submit.prevent="plan">
      <label class="block">Local date and time<input v-model="time" type="datetime-local" required :class="input" /></label>
      <label class="block"
        >Discuss through<select v-model.number="point" :class="input">
          <option v-for="value in CLUB_CHECKPOINTS" :key="value" :value="value">{{ value ? value + '%' : 'Before reading' }}</option>
        </select></label
      >
      <p v-if="warning" role="alert">{{ warning }}</p>
      <button :class="button" :disabled="busy || !time">Schedule meeting</button>
    </form>
  </section>
</template>
