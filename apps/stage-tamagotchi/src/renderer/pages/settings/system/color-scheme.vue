<script setup lang="ts">
import ColorSchemePage from '@proj-airi/stage-pages/pages/settings/system/color-scheme.vue'
</script>

<template>
  <ColorSchemePage />
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.system.color-scheme.title
  subtitleKey: settings.title
  stageTransition:
    name: slide
</route>