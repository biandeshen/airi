<script setup lang="ts">
import AliyunRealtimeTranscriptionPage from '@proj-airi/stage-pages/pages/devtools/providers-transcription-realtime-aliyun-nls.vue'
</script>

<template>
  <AliyunRealtimeTranscriptionPage />
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Aliyun Real-time Transcriber
  subtitleKey: tamagotchi.settings.devtools.title
  stageTransition:
    name: slide
</route>