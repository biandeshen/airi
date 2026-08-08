<script setup lang="ts">
import PluginHostPage from '@proj-airi/stage-pages/pages/devtools/plugin-host.vue'
</script>

<template>
  <PluginHostPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Plugin Host Debug
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>