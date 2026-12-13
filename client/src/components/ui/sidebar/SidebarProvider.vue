<script setup lang="ts">
import type { HTMLAttributes, Ref } from 'vue'
import { useEventListener, useMediaQuery, useVModel } from '@vueuse/core'
import { TooltipProvider } from 'reka-ui'
import { computed, ref, watch } from 'vue'
import { cn } from '@/lib/utils'
import { useSidebarPrefs } from '@/composables/useSidebarPrefs'
import { provideSidebarContext, SIDEBAR_KEYBOARD_SHORTCUT, SIDEBAR_WIDTH_ICON } from './utils'
import { useSidebarWidth } from './useSidebarWidth'

const { readDeviceValue, writeDeviceValue } = useSidebarPrefs()

const props = withDefaults(
  defineProps<{
    drawer?: boolean
    defaultOpen?: boolean
    open?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    defaultOpen: undefined,
    open: undefined,
  },
)

const emits = defineEmits<{
  'update:open': [open: boolean]
}>()

const narrow = useMediaQuery('(width < 48rem)')
const isMobile = computed(() => props.drawer || narrow.value)
const openMobile = ref(false)
watch([isMobile, () => props.drawer], () => {
  openMobile.value = false
})

const open = useVModel(props, 'open', emits, {
  defaultValue: props.defaultOpen ?? !readDeviceValue<boolean>('collapsed', false),
  passive: (props.open === undefined) as false,
}) as Ref<boolean>

function setOpen(value: boolean) {
  open.value = value
  writeDeviceValue('collapsed', !open.value)
}

function setOpenMobile(value: boolean) {
  openMobile.value = value
}

function toggleSidebar() {
  return isMobile.value ? setOpenMobile(!openMobile.value) : setOpen(!open.value)
}

useEventListener('keydown', (event: KeyboardEvent) => {
  if (event.key === SIDEBAR_KEYBOARD_SHORTCUT && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    toggleSidebar()
  }
})

const state = computed(() => (open.value ? 'expanded' : 'collapsed'))
const { widthPx, setWidth, minWidthPx, maxWidthPx } = useSidebarWidth()
const desktopSidebarWidth = computed(() => `${widthPx.value}px`)

provideSidebarContext({
  state,
  open,
  setOpen,
  isMobile,
  openMobile,
  setOpenMobile,
  toggleSidebar,
  widthPx,
  setWidth,
  minWidthPx,
  maxWidthPx,
})
</script>

<template>
  <div
    data-slot="sidebar-wrapper"
    :style="{
      '--sidebar-width': desktopSidebarWidth,
      '--sidebar-width-icon': SIDEBAR_WIDTH_ICON,
    }"
    :class="cn('group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex min-h-svh w-full', props.class)"
    v-bind="$attrs"
  >
    <TooltipProvider :delay-duration="0">
      <slot />
    </TooltipProvider>
  </div>
</template>
