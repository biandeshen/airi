<script setup lang="ts">
import IoTracerPage from '@proj-airi/stage-pages/pages/devtools/io-tracer/index.vue'
</script>

<template>
  <IoTracerPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: tamagotchi.settings.devtools.pages.io-tracer.title
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>