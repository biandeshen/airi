<script setup lang="ts">
import MarkdownStressPage from '@proj-airi/stage-pages/pages/devtools/markdown-stress.vue'
</script>

<template>
  <MarkdownStressPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: tamagotchi.settings.devtools.pages.markdown-stress.title
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>