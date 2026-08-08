<script setup lang="ts">
// 物品编辑器页面（P1-T10 + P1-T11 + P1-T12）
//
// 功能：
// - P1-T10：用户输入物品名字+描述 → 调 artistry 生成图片 → 存入资产库（backgroundStore type='journal'）
// - P1-T11：资产库列表点击物品 → 通过 worldStateStore.addItem 放到桌宠附近
// - P1-T12：当前世界物品列表，点击删除按钮回收物品
//
// 图片生成复用 airi 的 artistryGenerateHeadless（ComfyUI/Replicate/Gemini）
// 资产存储复用 backgroundStore（IndexedDB localforage）
// 物品操作用 worldStateStore 的 addItem/removeItem（eventa IPC 到主进程）

import type { WorldItem } from '@proj-airi/stage-ui/stores/modules/world-state'

import { artistryGenerateHeadless } from '@proj-airi/stage-shared'
import { useBackgroundStore } from '@proj-airi/stage-ui/stores/background'
import { resolveArtistryConfigFromStore, useArtistryStore } from '@proj-airi/stage-ui/stores/modules/artistry'
import { useWorldStateStore } from '@proj-airi/stage-ui/stores/modules/world-state'
import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { computed, ref } from 'vue'

const backgroundStore = useBackgroundStore()
const artistryStore = useArtistryStore()
const worldStateStore = useWorldStateStore()

worldStateStore.initialize()
backgroundStore.initializeStore()

// ─── artistry 调用器 ──────────────────────────────────────────────
function getGenerateHeadless() {
  const win = window as { electron?: { ipcRenderer?: unknown } }
  if (!win.electron?.ipcRenderer)
    return null
  const { context } = createContext(win.electron.ipcRenderer as Parameters<typeof createContext>[0])
  return defineInvoke(context, artistryGenerateHeadless)
}

// ─── 生成物品状态 ──────────────────────────────────────────────────
const itemName = ref('')
const itemDescription = ref('')
const generating = ref(false)
const generateError = ref('')

// ─── 资产库（物品类） ──────────────────────────────────────────────
// 用 entries（全部条目），自己过滤 type='journal'，按时间倒序
const itemAssets = computed(() => {
  const all = Array.from(backgroundStore.entries.values())
  return all
    .filter(bg => bg.type === 'journal')
    .sort((a, b) => b.createdAt - a.createdAt)
})

// ─── P1-T10：生成物品 ─────────────────────────────────────────────
async function generateItem() {
  const name = itemName.value.trim()
  const desc = itemDescription.value.trim()
  if (!name || !desc) {
    generateError.value = '请填写物品名字和描述'
    return
  }

  const generateHeadless = getGenerateHeadless()
  if (!generateHeadless) {
    generateError.value = '无法连接图片生成服务'
    return
  }

  generating.value = true
  generateError.value = ''

  try {
    // 构建生成 prompt：物品名字 + 描述 + 风格指引
    const prompt = `像素风格游戏物品图标：${name}。${desc}。正方形构图，简洁背景，高对比度。`

    // 从 artistryStore 解析当前配置（处理 card 级覆盖 + 全局 fallback）
    const cfg = resolveArtistryConfigFromStore(artistryStore)
    const fullPrompt = cfg.promptPrefix ? `${cfg.promptPrefix} ${prompt}` : prompt

    const result = await generateHeadless({
      prompt: fullPrompt,
      model: cfg.model,
      provider: cfg.provider,
      options: { ...cfg.options },
      globals: { ...cfg.globals },
    }) as { imageUrl?: string, base64?: string, error?: string }

    if (result.error || (!result.base64 && !result.imageUrl)) {
      throw new Error(result.error || '生成失败：无输出')
    }

    // 转 Blob
    let blob: Blob
    if (result.base64) {
      const response = await fetch(result.base64)
      blob = await response.blob()
    }
    else {
      const response = await fetch(result.imageUrl!)
      blob = await response.blob()
    }

    // 存入资产库（addBackground 会自动用 activeCardId）
    await backgroundStore.addBackground('journal', blob, name, prompt)

    // 清空输入
    itemName.value = ''
    itemDescription.value = ''
  }
  catch (error) {
    generateError.value = String(error instanceof Error ? error.message : error)
  }
  finally {
    generating.value = false
  }
}

// ─── P1-T11：点击放置物品到桌面 ──────────────────────────────────
const placingId = ref<string | null>(null)

async function placeItem(assetId: string) {
  placingId.value = assetId
  try {
    const state = worldStateStore.latestState
    if (!state) {
      generateError.value = '世界状态未加载'
      return
    }

    // 放到桌宠附近（右下方）
    const x = state.pet.x + 1
    const y = state.pet.y + 1

    // 从资产条目读名字和 prompt（描述）
    const asset = itemAssets.value.find(a => a.id === assetId)
    const name = asset?.title ?? '未命名物品'
    const description = asset?.prompt ?? name

    await worldStateStore.addItem({
      name,
      description,
      x,
      y,
      count: 1,
      state: null,
      assetId,
    })
  }
  catch (error) {
    generateError.value = String(error instanceof Error ? error.message : error)
  }
  finally {
    placingId.value = null
  }
}

// ─── P1-T12：回收/删除物品 ────────────────────────────────────────
const removingItemId = ref<string | null>(null)

async function removeWorldItem(item: WorldItem) {
  removingItemId.value = item.id
  try {
    await worldStateStore.removeItem(item.id)
  }
  catch (error) {
    generateError.value = String(error instanceof Error ? error.message : error)
  }
  finally {
    removingItemId.value = null
  }
}

// 当前世界物品列表
const worldItems = computed(() => worldStateStore.latestState?.items ?? [])

// 获取物品图片 URL（从 backgroundStore 的缓存）
function getItemUrl(assetId?: string): string | null {
  if (!assetId)
    return null
  return backgroundStore.getBackgroundUrl(assetId)
}
</script>

<template>
  <main class="h-full w-full flex flex-col bg-$bg-color text-$fg-color">
    <!-- 头部 -->
    <header class="border-b border-neutral-200/40 px-6 py-4 dark:border-neutral-700/40">
      <h1 class="text-lg font-semibold">
        物品编辑器
      </h1>
      <p class="text-sm text-neutral-500 dark:text-neutral-400">
        描述你想要的物品，AI 生成图标后点击放置到桌面
      </p>
    </header>

    <!-- 内容区：左右分栏 -->
    <div class="flex flex-1 overflow-hidden">
      <!-- 左侧：生成 + 资产库 -->
      <div class="flex w-1/2 flex-col border-r border-neutral-200/40 dark:border-neutral-700/40">
        <!-- 生成表单 -->
        <section class="border-b border-neutral-200/40 p-4 dark:border-neutral-700/40">
          <h2 class="mb-3 text-sm font-medium">
            生成新物品
          </h2>
          <div class="flex flex-col gap-2">
            <input
              v-model="itemName"
              type="text"
              placeholder="物品名字（如：农田）"
              class="rounded-lg border border-neutral-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary dark:border-neutral-700"
              :disabled="generating"
            >
            <textarea
              v-model="itemDescription"
              placeholder="物品描述（如：可以种东西的地，需要种子）"
              rows="2"
              class="resize-none rounded-lg border border-neutral-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary dark:border-neutral-700"
              :disabled="generating"
            />
            <button
              class="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
              :disabled="generating || !itemName.trim() || !itemDescription.trim()"
              @click="generateItem"
            >
              {{ generating ? '生成中...' : '生成物品' }}
            </button>
            <p v-if="generateError" class="text-xs text-red-500">
              {{ generateError }}
            </p>
          </div>
        </section>

        <!-- 资产库 -->
        <section class="flex-1 overflow-y-auto p-4">
          <h2 class="mb-3 text-sm font-medium">
            资产库
            <span class="ml-1 text-xs text-neutral-400">({{ itemAssets.length }})</span>
          </h2>
          <div v-if="itemAssets.length === 0" class="text-sm text-neutral-400">
            还没有物品，先生成一个吧
          </div>
          <div v-else class="grid grid-cols-3 gap-3">
            <div
              v-for="asset in itemAssets"
              :key="asset.id"
              class="group cursor-pointer rounded-lg border border-neutral-200/60 p-2 transition hover:border-primary dark:border-neutral-700/40"
              :class="{ 'opacity-50': placingId === asset.id }"
              @click="placeItem(asset.id)"
            >
              <div class="mb-1 aspect-square overflow-hidden rounded bg-neutral-100 dark:bg-neutral-800">
                <img
                  v-if="getItemUrl(asset.id)"
                  :src="getItemUrl(asset.id)!"
                  :alt="asset.title"
                  class="h-full w-full object-cover"
                >
                <div v-else class="flex h-full items-center justify-center text-xs text-neutral-400">
                  无图
                </div>
              </div>
              <p class="truncate text-xs font-medium">
                {{ asset.title }}
              </p>
              <p class="mt-0.5 text-center text-xs text-primary opacity-0 group-hover:opacity-100">
                点击放置
              </p>
            </div>
          </div>
        </section>
      </div>

      <!-- 右侧：当前世界物品 -->
      <div class="flex w-1/2 flex-col">
        <section class="flex-1 overflow-y-auto p-4">
          <h2 class="mb-3 text-sm font-medium">
            桌面上的物品
            <span class="ml-1 text-xs text-neutral-400">({{ worldItems.length }})</span>
          </h2>
          <div v-if="worldItems.length === 0" class="text-sm text-neutral-400">
            桌面上还没有物品
          </div>
          <div v-else class="flex flex-col gap-2">
            <div
              v-for="item in worldItems"
              :key="item.id"
              class="flex items-center gap-3 rounded-lg border border-neutral-200/60 p-2 dark:border-neutral-700/40"
            >
              <!-- 物品图标 -->
              <div class="size-10 shrink-0 overflow-hidden rounded bg-neutral-100 dark:bg-neutral-800">
                <img
                  v-if="getItemUrl(item.assetId)"
                  :src="getItemUrl(item.assetId!)!"
                  :alt="item.name"
                  class="h-full w-full object-cover"
                >
                <div v-else class="flex h-full items-center justify-center text-xs text-neutral-400">
                  ?
                </div>
              </div>
              <!-- 物品信息 -->
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium">
                  {{ item.name }}
                  <span class="ml-1 text-xs text-neutral-400">x{{ item.count }}</span>
                </p>
                <p class="truncate text-xs text-neutral-500 dark:text-neutral-400">
                  {{ item.description }}
                </p>
                <p class="text-xs text-neutral-400">
                  位置: ({{ item.x }}, {{ item.y }})
                  <span v-if="item.state" class="ml-1 text-amber-500">[{{ item.state }}]</span>
                </p>
              </div>
              <!-- 删除按钮 -->
              <button
                class="shrink-0 rounded px-2 py-1 text-xs text-red-500 transition hover:bg-red-50 dark:hover:bg-red-900/20"
                :disabled="removingItemId === item.id"
                @click="removeWorldItem(item)"
              >
                {{ removingItemId === item.id ? '删除中...' : '删除' }}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  </main>
</template>
