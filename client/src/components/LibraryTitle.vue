<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <header class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3" data-testid="page-title-row">
    <h1 class="font-serif text-3xl leading-tight font-bold tracking-tight sm:text-[2.625rem]">{{ title }}</h1>
    <div v-if="$slots.search" class="flex min-w-0 flex-1 max-md:order-last max-md:basis-full md:justify-end"><slot name="search" /></div>
    <div v-if="$slots.actions" class="flex max-w-full flex-wrap items-center gap-2"><slot name="actions" /></div>
  </header>
</template>
