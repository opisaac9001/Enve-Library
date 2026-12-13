<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PLACEHOLDER_COVER_STYLES } from '@bookorbit/types'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { ListOrdered, Palette, Search, X } from '@lucide/vue'
import { useRefreshOnBookChanges } from '@/features/book/composables/useRefreshOnBookChanges'
import LibraryTitle from '@/components/LibraryTitle.vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import ReadingSpotlight from '@/features/hearth/ReadingSpotlight.vue'
import { useAuth } from '@/features/auth/composables/useAuth'
import AnnualGoal from '@/features/reading-goals/AnnualGoal.vue'
import HearthShelf from '@/features/hearth/HearthShelf.vue'
import { useHearth } from '@/features/hearth/useHearth'
import ClubAgenda from '@/features/club/ClubAgenda.vue'
import MagicShelf from '@/features/magic-shelf/MagicShelf.vue'
import { useThemeStore } from '@/stores/theme'
import { useLegalNotices } from '@/components/legal/useLegalNotices'

const { user } = useAuth()
const theme = useThemeStore()
const { t } = useI18n()
const { placeholderCoverStyle } = useDisplaySettings()
const { openLegalNotices } = useLegalNotices()
const { query, term, books, added, busy, error, agenda, agendaFailed, goal, refresh, refreshAll } = useHearth()
useRefreshOnBookChanges(refresh, false, 'all')
const palette = ref(document.documentElement.dataset.hearth ?? 'parchment')
const here = window.location.origin
const newToLibrary = computed(() => !term.value && !busy.value && !books.value.length && added.value.length > 0)
const recent = computed(() => (newToLibrary.value ? added.value.slice(1) : added.value))
watch(palette, (value) => {
  document.documentElement.dataset.hearth = value
  localStorage.setItem('enve-palette', value)
  if (value === 'oled') theme.setTheme('dark')
  if (value === 'eink') theme.setTheme('light')
})
function changeMode(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'system' || value === 'dark' || value === 'light') {
    if (palette.value === 'oled' || palette.value === 'eink') palette.value = 'parchment'
    theme.setTheme(value)
  }
}
function clearSearch() {
  query.value = ''
}
</script>

<template>
  <div class="mx-auto w-full max-w-6xl space-y-7 px-2 pb-16 sm:space-y-9 sm:px-6 sm:pt-3">
    <LibraryTitle title="Hearth">
      <template #actions>
        <RouterLink to="/up-next" class="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-semibold hover:bg-card">
          <ListOrdered :size="18" aria-hidden="true" />Up next
        </RouterLink>
        <Popover>
          <PopoverTrigger as-child>
            <button
              type="button"
              aria-label="Appearance"
              title="Appearance"
              class="grid size-11 place-items-center rounded-full bg-card hover:text-primary"
            >
              <Palette :size="18" aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" aria-label="Appearance" class="space-y-3 rounded-2xl">
            <h2 class="font-serif text-xl font-semibold">Appearance</h2>
            <label class="flex items-center justify-between gap-2 text-sm"
              >Palette
              <select v-model="palette" class="min-h-10 rounded-full border border-border bg-card px-2" aria-label="Hearth palette">
                <option value="parchment">Parchment</option>
                <option value="classic">Classic</option>
                <option value="oled">OLED</option>
                <option value="eink">E-ink</option>
                <option value="custom">Custom</option>
              </select>
            </label>
            <label class="flex items-center justify-between gap-2 text-sm"
              >Brightness
              <select
                :value="theme.theme"
                class="min-h-10 rounded-full border border-border bg-card px-2"
                aria-label="Brightness"
                @change="changeMode"
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <label class="flex items-center justify-between gap-2 text-sm">
              Missing covers
              <select
                v-model="placeholderCoverStyle"
                class="min-h-10 w-36 rounded-full border border-border bg-card px-2"
                aria-label="Missing covers"
              >
                <option v-for="style in PLACEHOLDER_COVER_STYLES" :key="style" :value="style">
                  {{ t(`settings.appearance.bookCovers.placeholderStyle.options.${style}`) }}
                </option>
              </select>
            </label>
          </PopoverContent>
        </Popover>
      </template>
      <template #search>
        <label
          class="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-full border border-border bg-card px-4 focus-within:ring-2 focus-within:ring-ring md:max-w-sm"
        >
          <Search :size="18" aria-hidden="true" />
          <input
            v-model="query"
            type="text"
            maxlength="500"
            class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            aria-label="Search books"
            placeholder="Title, author, series or tag"
            @keydown.esc="clearSearch"
          />
          <button v-if="query" type="button" aria-label="Clear search" @click="clearSearch"><X :size="18" /></button>
        </label>
      </template>
    </LibraryTitle>
    <p v-if="error && term" role="alert">Search failed. Check your connection and try again.</p>
    <p v-else-if="!term && (error || agendaFailed)" role="alert">
      Some library data could not load.
      <button class="min-h-11 px-2 font-medium text-primary hover:underline" @click="refreshAll">Try again</button>
    </p>
    <HearthShelf v-if="term" :books="books" title="Search results" />
    <ReadingSpotlight
      v-else-if="books.length || newToLibrary"
      :key="user?.id"
      :books="newToLibrary ? added.slice(0, 1) : books"
      :recent="newToLibrary"
    />
    <p v-if="busy" role="status" class="text-sm text-muted-foreground">Loading books…</p>
    <p v-else-if="term && !books.length && !error" role="status">No matches in your library.</p>
    <HearthShelf v-if="!term" :books="recent" title="Recently added" compact />
    <AnnualGoal v-if="!term && user && goal" :key="user.id" :data="goal" @refresh="refresh" />
    <ClubAgenda v-if="!term" :items="agenda" :failed="agendaFailed" />
    <div
      v-if="!term && !busy && !books.length && !added.length && !error"
      class="hearth-card rounded-2xl border border-border bg-card px-6 py-9 sm:p-10"
    >
      <p class="text-[11px] font-semibold tracking-[.15em] text-primary uppercase">Your first shelf</p>
      <h2 class="mt-2 font-serif text-3xl font-semibold">Make room for a good book.</h2>
      <p class="mt-2 text-muted-foreground">Add a library or ask your administrator for access. Your next read will appear here.</p>
      <RouterLink
        to="/dashboard"
        class="mt-5 inline-flex min-h-11 items-center rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground"
        >Open dashboard</RouterLink
      >
    </div>
    <MagicShelf v-if="!term" />
    <details class="rounded-xl border border-border bg-card p-4 text-sm">
      <summary class="cursor-pointer font-semibold">Connect Enve Book Player</summary>
      <p class="mt-3 text-muted-foreground">
        Choose <strong>Enve Library</strong> in Add Source, enter a server address your phone can reach and sign in. See the
        <a
          class="font-medium text-primary hover:underline"
          href="https://github.com/opisaac9001/Enve-Library#connect-enve-book-player"
          target="_blank"
          rel="noopener noreferrer"
          >connection guide</a
        >
        for compatible app versions and setup help.
      </p>
      <p class="mt-2 break-all font-medium">{{ here }}</p>
      <div class="mt-3 flex flex-wrap gap-x-5 gap-y-3 font-medium text-primary">
        <a href="https://apps.apple.com/us/app/enve-book-player/id6757518773" target="_blank" rel="noopener noreferrer">App Store</a>
        <a href="https://play.google.com/store/apps/details?id=com.enve.app" target="_blank" rel="noopener noreferrer">Google Play</a>
        <a href="https://envemedia.com/docs/" target="_blank" rel="noopener noreferrer">Player guides</a>
      </div>
    </details>
    <footer class="flex flex-wrap gap-5 text-[13px] text-muted-foreground">
      <RouterLink to="/statistics">Statistics</RouterLink><RouterLink to="/dashboard">Dashboard</RouterLink
      ><RouterLink to="/settings">Settings</RouterLink><button @click="openLegalNotices">Legal notices &amp; source</button>
      <a href="https://envemedia.com/" target="_blank" rel="noopener noreferrer">Enve apps</a>
      <a href="https://discord.gg/Hw4nmXRehb" target="_blank" rel="noopener noreferrer">Discord</a>
      <a href="https://buymeacoffee.com/envebookplayer" target="_blank" rel="noopener noreferrer">Buy me a coffee</a>
    </footer>
  </div>
</template>
