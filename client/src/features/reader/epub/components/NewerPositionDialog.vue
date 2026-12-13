<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { Button } from '@/components/ui/button'
import { formatPercent } from '@/i18n/formatters'

const props = defineProps<{
  open: boolean
  reset: boolean
  remotePercentage: number
  localPercentage: number
}>()

const emit = defineEmits<{ follow: []; stay: [] }>()

const { t } = useI18n()

const remote = computed(() => formatPercent(props.remotePercentage / 100, 1))
const local = computed(() => formatPercent(props.localPercentage / 100, 1))

function focusPrompt(event: Event) {
  if (!(event.target instanceof HTMLElement)) return
  event.preventDefault()
  event.target.focus({ preventScroll: true })
}
</script>

<template>
  <DialogRoot :open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        aria-modal="true"
        tabindex="-1"
        @open-auto-focus="focusPrompt"
        class="fixed left-1/2 top-1/2 z-[70] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @escape-key-down.prevent
        @pointer-down-outside.prevent
        @interact-outside.prevent
      >
        <DialogTitle class="text-lg font-semibold text-foreground">{{
          reset ? t('reader.newerPositionDialog.resetTitle') : t('reader.newerPositionDialog.title')
        }}</DialogTitle>
        <DialogDescription class="mt-1 text-sm text-muted-foreground">
          {{ reset ? t('reader.newerPositionDialog.resetDescription', { local }) : t('reader.newerPositionDialog.description', { remote, local }) }}
        </DialogDescription>
        <div class="mt-6 flex flex-wrap justify-end gap-2">
          <Button variant="outline" @click="emit('stay')">{{ t('reader.newerPositionDialog.stay', { pct: local }) }}</Button>
          <Button @click="emit('follow')">{{
            reset ? t('reader.newerPositionDialog.beginning') : t('reader.newerPositionDialog.follow', { pct: remote })
          }}</Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
