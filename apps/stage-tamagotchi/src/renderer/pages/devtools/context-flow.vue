<script setup lang="ts">
import ContextFlowPage from '@proj-airi/stage-pages/pages/devtools/context-flow/index.vue'
</script>

<template>
  <ContextFlowPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: tamagotchi.settings.devtools.pages.context-flow.title
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>