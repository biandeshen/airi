<script setup lang="ts">
import WebSocketInspectorPage from '@proj-airi/stage-pages/pages/devtools/websocket-inspector.vue'
</script>

<template>
  <WebSocketInspectorPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  title: WebSocket Inspector
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>