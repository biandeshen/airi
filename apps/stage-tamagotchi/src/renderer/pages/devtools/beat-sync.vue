<script setup lang="ts">
import BeatSyncPage from '@proj-airi/stage-pages/pages/devtools/beat-sync.vue'
</script>

<template>
  <BeatSyncPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Beat Sync Visualizer
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>