<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 24 })
</script>

<template>
  <img src="/enve-library.svg" alt="" :width="size" :height="size" class="shrink-0 rounded-[22%]" />
</template>
