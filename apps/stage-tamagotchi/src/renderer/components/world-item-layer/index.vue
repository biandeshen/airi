<script setup lang="ts">
// P1-T15 + T16：Canvas 2D 世界物品渲染层 + 桌宠移动插值动画
//
// 设计要点（依据 MASTER-PLAN §2.4）：
// - 在桌宠窗口叠加一个 pointer-events-none 的 Canvas 层渲染物品图标
// - 坐标系采用 camera-follow：以桌宠网格位置为参考点，物品相对偏移渲染
// - P1-T16：pet 位置变化时不直接跳变，而是用 requestAnimationFrame 逐帧插值
//   displayedPetX/Y → targetPetX/Y，让物品"平滑滚动"产生移动感
// - 图片来自 backgroundStore（通过 assetId 查找），预加载后缓存 Image 对象

import type { WorldItem } from '@proj-airi/stage-ui/stores/modules/world-state'

import { useBackgroundStore } from '@proj-airi/stage-ui/stores/background'
import { useWorldStateStore } from '@proj-airi/stage-ui/stores/modules/world-state'
import { onMounted, onUnmounted, ref, watch } from 'vue'

// ─── 渲染配置 ────────────────────────────────────────────────────
const GRID_SIZE = 64
const ICON_SIZE = 48
const LABEL_FONT = '11px sans-serif'
const LABEL_COLOR = 'rgba(255, 255, 255, 0.92)'
const LABEL_BG = 'rgba(0, 0, 0, 0.55)'

// ─── 插值动画配置 ────────────────────────────────────────────────
/** 每帧插值速度因子（0-1），越大移动越快；0.08 ≈ 约 30 帧到位 */
const LERP_FACTOR = 0.08
/** 位置差小于此阈值时直接吸附，避免无限趋近 */
const LERP_THRESHOLD = 0.02

// ─── stores ──────────────────────────────────────────────────────
const worldStateStore = useWorldStateStore()
const backgroundStore = useBackgroundStore()

// ─── canvas 引用 ─────────────────────────────────────────────────
const canvasRef = ref<HTMLCanvasElement>()

// ─── 图片缓存 ────────────────────────────────────────────────────
const imageCache = new Map<string, HTMLImageElement>()
const loadingSet = new Set<string>()

function loadImage(assetId: string, url: string): void {
  if (imageCache.has(assetId) || loadingSet.has(assetId))
    return
  loadingSet.add(assetId)
  const img = new Image()
  img.onload = () => {
    imageCache.set(assetId, img)
    loadingSet.delete(assetId)
    draw()
  }
  img.onerror = () => {
    loadingSet.delete(assetId)
  }
  img.src = url
}

function ensureImages(items: WorldItem[]): void {
  for (const item of items) {
    if (!item.assetId)
      continue
    const url = backgroundStore.getBackgroundUrl(item.assetId)
    if (url)
      loadImage(item.assetId, url)
  }
}

// ─── 插值动画状态（P1-T16）───────────────────────────────────────
/** 当前显示的桌宠位置（逐帧插值向 target 靠拢） */
let displayedPetX = 0
let displayedPetY = 0
/** 目标桌宠位置（来自 worldStateStore.latestState.pet） */
let targetPetX = 0
let targetPetY = 0
/** 是否已初始化 displayed 值（首次拿到状态时直接吸附，不插值） */
let petInitialized = false
/** rAF handle */
let rafId: number | undefined

function startAnimationLoop(): void {
  if (rafId !== undefined)
    return
  const loop = () => {
    const dx = targetPetX - displayedPetX
    const dy = targetPetY - displayedPetY
    if (Math.abs(dx) < LERP_THRESHOLD && Math.abs(dy) < LERP_THRESHOLD) {
      displayedPetX = targetPetX
      displayedPetY = targetPetY
      rafId = undefined
      draw()
      return
    }
    displayedPetX += dx * LERP_FACTOR
    displayedPetY += dy * LERP_FACTOR
    draw()
    rafId = requestAnimationFrame(loop)
  }
  rafId = requestAnimationFrame(loop)
}

// ─── 坐标变换（camera-follow，使用插值后的 displayed 位置）─────────
function worldToScreen(
  worldX: number,
  worldY: number,
  canvasW: number,
  canvasH: number,
): { x: number, y: number } {
  const screenX = canvasW / 2 + (worldX - displayedPetX) * GRID_SIZE
  const screenY = canvasH * 0.75 - (worldY - displayedPetY) * GRID_SIZE
  return { x: screenX, y: screenY }
}

// ─── 绘制 ────────────────────────────────────────────────────────
function draw(): void {
  const canvas = canvasRef.value
  if (!canvas)
    return
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  const state = worldStateStore.latestState
  const w = canvas.width
  const h = canvas.height
  ctx.clearRect(0, 0, w, h)

  if (!state)
    return

  const { items } = state

  for (const item of items) {
    const { x: sx, y: sy } = worldToScreen(item.x, item.y, w, h)

    if (sx < -ICON_SIZE || sx > w + ICON_SIZE || sy < -ICON_SIZE || sy > h + ICON_SIZE)
      continue

    const img = item.assetId ? imageCache.get(item.assetId) : undefined
    const dx = sx - ICON_SIZE / 2
    const dy = sy - ICON_SIZE / 2

    if (img) {
      ctx.drawImage(img, dx, dy, ICON_SIZE, ICON_SIZE)
    }
    else {
      ctx.fillStyle = 'rgba(200, 200, 200, 0.5)'
      ctx.fillRect(dx, dy, ICON_SIZE, ICON_SIZE)
      ctx.strokeStyle = 'rgba(140, 140, 140, 0.8)'
      ctx.lineWidth = 1
      ctx.strokeRect(dx, dy, ICON_SIZE, ICON_SIZE)
    }

    const label = item.name
    ctx.font = LABEL_FONT
    const metrics = ctx.measureText(label)
    const labelW = metrics.width + 8
    const labelH = 16
    const labelX = sx - labelW / 2
    const labelY = sy + ICON_SIZE / 2 + 2

    ctx.fillStyle = LABEL_BG
    ctx.fillRect(labelX, labelY, labelW, labelH)
    ctx.fillStyle = LABEL_COLOR
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, labelX + 4, labelY + labelH / 2)
  }
}

// ─── resize ──────────────────────────────────────────────────────
function resize(): void {
  const canvas = canvasRef.value
  if (!canvas)
    return
  const parent = canvas.parentElement
  if (!parent)
    return
  const rect = parent.getBoundingClientRect()
  canvas.width = Math.max(1, Math.floor(rect.width))
  canvas.height = Math.max(1, Math.floor(rect.height))
  draw()
}

let resizeObserver: ResizeObserver | undefined

// ─── 生命周期 ────────────────────────────────────────────────────
onMounted(() => {
  worldStateStore.initialize()
  backgroundStore.initializeStore()
  resize()
  resizeObserver = new ResizeObserver(resize)
  if (canvasRef.value?.parentElement)
    resizeObserver.observe(canvasRef.value.parentElement)
})

onUnmounted(() => {
  if (rafId !== undefined)
    cancelAnimationFrame(rafId)
  rafId = undefined
  resizeObserver?.disconnect()
  resizeObserver = undefined
  imageCache.clear()
  loadingSet.clear()
})

// 世界状态变化 → 更新目标位置 + 加载图片 + 启动插值
watch(
  () => worldStateStore.latestState,
  (state) => {
    if (state) {
      ensureImages(state.items)
      targetPetX = state.pet.x
      targetPetY = state.pet.y
      if (!petInitialized) {
        displayedPetX = targetPetX
        displayedPetY = targetPetY
        petInitialized = true
        draw()
      }
      else {
        startAnimationLoop()
      }
    }
  },
  { deep: true },
)
</script>

<template>
  <canvas
    ref="canvasRef"
    class="pointer-events-none absolute left-0 top-0 z-1"
  />
</template>
