<script setup lang="ts">
import { useId } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Compass, Flame, Headphones, LibraryBig, NotebookPen, Search, Users } from '@lucide/vue'
import { SidebarTrigger } from '@/components/ui/sidebar'
import EnveMark from '@/components/EnveMark.vue'
import { useCommandPalette } from '@/features/command-palette/composables/useCommandPalette'
import JobsNeedsYouDot from '@/features/jobs/components/JobsNeedsYouDot.vue'
import { useJobsNeedsYou } from '@/features/jobs/composables/useJobsSummary'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'
import { useMediaOverlay } from '@/features/reader/media-overlay/composables/useMediaOverlay'

const route = useRoute()
const { t } = useI18n()
const descriptionId = useId()
const needsYou = useJobsNeedsYou()
const { openPalette } = useCommandPalette()
const { playbackState } = useTtsPlayer()
const { isActive: narrationActive } = useMediaOverlay()

const destinations = [
  { name: 'hearth', label: 'Hearth', icon: Flame },
  { name: 'discover', label: 'Discover', icon: Compass },
  { name: 'listening', label: 'Listen', icon: Headphones },
  { name: 'clubs', label: 'Clubs', icon: Users },
  { name: 'notebook', label: 'Notebook', icon: NotebookPen },
]
</script>

<template>
  <header class="relative z-20 flex-none border-b border-border/70">
    <div class="mx-auto flex h-16 max-w-[90rem] items-center justify-between gap-2 px-3 sm:px-6 md:h-[4.75rem] lg:px-10">
      <div class="flex items-center gap-1 md:gap-2">
        <span class="relative flex">
          <SidebarTrigger class="size-11 rounded-full hover:bg-primary/10 [&_svg]:size-[19px]" :described-by="needsYou ? descriptionId : undefined" />
          <JobsNeedsYouDot :description-id="descriptionId" ring="shell" />
        </span>
        <RouterLink
          :to="{ name: 'hearth' }"
          class="flex min-h-11 items-center gap-2.5 font-serif text-lg font-bold tracking-tight sm:text-xl"
          aria-label="Enve Library"
        >
          <EnveMark :size="34" />
          <span class="whitespace-nowrap md:max-lg:hidden">Enve<span class="text-primary"> Library</span></span>
        </RouterLink>
      </div>
      <nav aria-label="Reading room" class="hidden h-full items-stretch gap-4 md:flex lg:gap-7 xl:gap-9">
        <RouterLink
          v-for="item in destinations"
          :key="item.name"
          :to="{ name: item.name }"
          class="relative inline-flex items-center gap-2 text-sm font-semibold transition-colors hover:text-primary"
          :class="route.name === item.name ? 'text-primary' : 'text-muted-foreground'"
        >
          <component :is="item.icon" class="hidden xl:block" :size="17" aria-hidden="true" />
          {{ item.label }}
          <span v-if="route.name === item.name" class="absolute inset-x-1/4 bottom-0 h-[3px] rounded-t-full bg-primary" />
        </RouterLink>
      </nav>
      <div class="flex items-center gap-0.5 sm:gap-2">
        <RouterLink
          to="/libraries"
          aria-label="Libraries"
          title="Libraries"
          class="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full text-sm font-medium hover:bg-primary/10 lg:px-3"
        >
          <LibraryBig :size="20" aria-hidden="true" /><span class="hidden lg:inline">Libraries</span>
        </RouterLink>
        <button
          type="button"
          :aria-label="t('common.search')"
          class="grid size-11 place-items-center rounded-full hover:bg-primary/10 md:bg-card/80"
          @click="openPalette"
        >
          <Search :size="19" aria-hidden="true" />
        </button>
      </div>
    </div>
  </header>
  <nav
    v-if="!narrationActive && playbackState === 'idle'"
    aria-label="Reading room"
    class="hearth-dock relative z-20 order-last flex flex-none justify-center border-t border-border bg-card px-1 pt-1 pb-[max(env(safe-area-inset-bottom),0.375rem)] md:hidden"
  >
    <RouterLink
      v-for="item in destinations"
      :key="item.name"
      :to="{ name: item.name }"
      class="flex min-h-14 min-w-0 max-w-24 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold"
      :class="route.name === item.name ? 'text-primary' : 'text-muted-foreground'"
    >
      <span class="grid h-8 w-12 place-items-center rounded-full" :class="{ 'bg-primary/10': route.name === item.name }">
        <component :is="item.icon" :size="20" aria-hidden="true" />
      </span>
      {{ item.label }}
    </RouterLink>
  </nav>
</template>
