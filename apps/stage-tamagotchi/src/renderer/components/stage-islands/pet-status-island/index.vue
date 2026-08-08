<script setup lang="ts">
import { useWorldStateStore } from '@proj-airi/stage-ui/stores/modules/world-state'
import { computed } from 'vue'

// 桌宠状态面板（P1-T8 + P1-T9）
// 展示：当前活动、货币余额、最近行为日志
// 数据来自 worldStateStore（主进程推送），无需额外 IPC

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
  <div
    v-if="pet"
    class="absolute left-3 top-3 z-20 w-64 flex flex-col gap-2 rounded-xl border border-neutral-200/60 bg-white/80 p-3 text-sm backdrop-blur-md dark:border-neutral-700/40 dark:bg-neutral-900/75"
  >
    <!-- 状态行：活动 + 货币 -->
    <div class="flex items-center gap-2">
      <div
        :class="[
          'size-2.5 rounded-full',
          pet.activity ? 'bg-emerald-500 animate-pulse' : 'bg-neutral-400',
        ]"
      />
      <span class="font-medium">
        {{ pet.activity ?? '发呆中' }}
      </span>
      <span class="ml-auto text-amber-600 dark:text-amber-400">
        {{ pet.currency }} 金币
      </span>
    </div>

    <!-- 分隔线 -->
    <div class="border-t border-neutral-200/40 dark:border-neutral-700/30" />

    <!-- 行为日志 -->
    <div class="flex max-h-40 flex-col gap-1 overflow-y-auto">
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
</template>
