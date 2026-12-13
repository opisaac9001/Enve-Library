<script setup lang="ts">
import { Star } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

defineProps<{ isRail: boolean }>()
const { t } = useI18n()
</script>

<template>
  <Tooltip>
    <TooltipTrigger as-child>
      <Button as-child variant="ghost" size="icon" class="size-[26px] rounded-md text-sidebar-foreground hover:bg-(--shell-accent-wash)">
        <a
          data-tour="github-star-cta"
          href="https://github.com/opisaac9001/Enve-Library"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="t('components.appHeader.starOnGithub')"
        >
          <Star :size="15" class="fill-current text-star-highlight" aria-hidden="true" />
        </a>
      </Button>
    </TooltipTrigger>
    <TooltipContent :side="isRail ? 'right' : 'top'">{{ t('components.appHeader.starOnGithub') }}</TooltipContent>
  </Tooltip>
</template>
