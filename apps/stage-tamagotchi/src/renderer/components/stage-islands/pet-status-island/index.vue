<script setup lang="ts">
import { useWorldStateStore } from '@proj-airi/stage-ui/stores/modules/world-state'
import { computed } from 'vue'

// 桌宠状态面板（P1-T8 + P1-T9）
// 展示：当前活动、货币余额、最近行为日志
// 默认右上角小气泡，hover 展开日志，避免遮挡 Live2D 角色

const worldStateStore = useWorldStateStore()
worldStateStore.initialize()

const pet = computed(() => worldStateStore.latestState?.pet)
const logs = computed(() => {
  const all = worldStateStore.latestState?.log ?? []
  // 最近 20 条，倒序（最新在上）
  return [...all].reverse().slice(0, 20)
})

function formatTime(iso: string): string {
  const d = new Date(iso)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}
</script>

<template>
  <div v-if="pet" class="absolute right-3 top-3 z-20 group flex flex-col items-end">
    <!-- 紧凑气泡（常驻，不遮挡角色） -->
    <div
      class="pointer-events-auto flex max-w-[220px] items-center gap-2 rounded-full border border-neutral-200/60 bg-white/80 px-3 py-1.5 text-xs backdrop-blur-md transition-shadow group-hover:shadow-md dark:border-neutral-700/40 dark:bg-neutral-900/75"
    >
      <div
        :class="[
          'size-2 shrink-0 rounded-full',
          pet.activity ? 'bg-emerald-500 animate-pulse' : 'bg-neutral-400',
        ]"
      />
      <span class="truncate font-medium">
        {{ pet.activity ?? '发呆中' }}
      </span>
      <span class="ml-auto shrink-0 text-amber-600 dark:text-amber-400">
        {{ pet.currency }}金
      </span>
    </div>

    <!-- 展开日志（hover 时下拉） -->
    <div
      class="pointer-events-none mt-1 max-h-0 w-64 max-w-[calc(100vw-1.5rem)] overflow-hidden opacity-0 transition-all duration-200 ease-out group-hover:max-h-72 group-hover:opacity-100"
    >
      <div
        class="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-xl border border-neutral-200/60 bg-white/90 p-2.5 backdrop-blur-md dark:border-neutral-700/40 dark:bg-neutral-900/85"
      >
        <div v-if="logs.length === 0" class="text-neutral-400 text-xs">
          暂无行为日志
        </div>
        <div
          v-for="(entry, i) in logs"
          :key="i"
          class="flex gap-1.5 text-xs leading-relaxed"
        >
          <span class="shrink-0 text-neutral-400">{{ formatTime(entry.time) }}</span>
          <span class="shrink-0 font-medium text-neutral-600 dark:text-neutral-300">
            {{ entry.action }}
          </span>
          <span v-if="entry.result" class="truncate text-neutral-500 dark:text-neutral-400">
            {{ entry.result }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
