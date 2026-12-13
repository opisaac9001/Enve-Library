<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from 'vue'
import LibraryTitle from '@/components/LibraryTitle.vue'
import PrivateNotebook from '@/features/notebook/PrivateNotebook.vue'
import { useAuth } from '@/features/auth/composables/useAuth'
const JournalTransfer = defineAsyncComponent(() => import('@/features/notebook/transfer/JournalTransfer.vue'))
const { user } = useAuth()
const transferring = ref(false)
function begin() {
  transferring.value = true
}
function close() {
  transferring.value = false
}
watch(() => user.value?.id, close, { flush: 'sync' })
</script>
<template>
  <div class="mx-auto w-full max-w-3xl space-y-5 px-2 pb-24 sm:px-6 sm:pt-3">
    <LibraryTitle title="My notebook" />
    <JournalTransfer v-if="transferring && user" :key="user.id" :account-id="user.id" @close="close" />
    <PrivateNotebook v-else @transfer="begin" />
  </div>
</template>
