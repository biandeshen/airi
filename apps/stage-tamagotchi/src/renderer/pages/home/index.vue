<script setup lang="ts">
// P2-T4：家园窗口 Canvas 2D 渲染
// P3-T2：家园地图可缩放全览（缩放 / 拖拽 / 桌宠实时路径）
//
// 设计要点（依据 MASTER-PLAN §2.1 / P2-T4 / §7.2 已定案）：
// - 全屏 Canvas 渲染私有世界（网格坐标系，固定视角）
// - 物品用 emoji 渲染（私有世界物品没有图片资源，初始资源是代码生成的）
// - 桌宠用 🐱 emoji 渲染，显示当前位置和活动
// - P3-T2：相机支持滚轮缩放（以光标为中心）、指针拖拽平移、双击/按钮重置视图
// - P3-T2：桌宠移动时记录轨迹，绘制半透明实时路径线
// - 右侧侧边栏显示行为日志（传记）+ 蓝图目录
// - 只读：不提供任何编辑功能

import { useWorldStateStore } from '@proj-airi/stage-ui/stores/modules/world-state'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

// ─── 渲染配置 ────────────────────────────────────────────────────
const GRID_SIZE = 56
const EMOJI_SIZE = 40
const LABEL_FONT = '11px sans-serif'
const LABEL_COLOR = 'rgba(255, 255, 255, 0.92)'
const LABEL_BG = 'rgba(0, 0, 0, 0.55)'
const GRID_COLOR = 'rgba(0, 0, 0, 0.04)'

// ─── 相机配置（P3-T2）────────────────────────────────────────────
const MIN_ZOOM = 0.4
const MAX_ZOOM = 4
const MAX_TRAIL = 60

// ─── 物品名称 → emoji 映射 ──────────────────────────────────────
const ITEM_EMOJI: Record<string, string> = {
  树木: '🌳',
  空地: '⬜',
  水塘: '💧',
  小屋: '🏠',
  农田: '🌾',
  木材: '🪵',
  鱼: '🐟',
  矿石: '🪨',
  作物: '🌱',
  种子: '🌰',
  矿镐: '⛏️',
  鱼竿: '🎣',
  斧头: '🪓',
}

function getEmoji(name: string): string {
  return ITEM_EMOJI[name] ?? '📦'
}

// ─── stores ──────────────────────────────────────────────────────
const worldStateStore = useWorldStateStore()

// ─── canvas 引用 ─────────────────────────────────────────────────
const canvasRef = ref<HTMLCanvasElement>()

// ─── 状态 ────────────────────────────────────────────────────────
const state = ref(worldStateStore.latestState)
const showLogs = ref(true)

// ─── 相机状态（P3-T2：缩放 / 拖拽）────────────────────────────────
const zoom = ref(1)
const offsetX = ref(0)
const offsetY = ref(0)
const isDragging = ref(false)
let dragStartX = 0
let dragStartY = 0
let dragStartOffsetX = 0
let dragStartOffsetY = 0

// 桌宠移动轨迹（P3-T2：实时路径，网格坐标序列）
const petTrail = ref<Array<{ x: number, y: number }>>([])

// ─── 坐标换算 ────────────────────────────────────────────────────
function screenToWorld(sx: number, sy: number): { x: number, y: number } {
  return { x: (sx - offsetX.value) / zoom.value, y: (sy - offsetY.value) / zoom.value }
}

function zoomAt(sx: number, sy: number, factor: number): void {
  const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom.value * factor))
  const world = screenToWorld(sx, sy)
  zoom.value = newZoom
  offsetX.value = sx - world.x * newZoom
  offsetY.value = sy - world.y * newZoom
  draw()
}

function zoomCenter(factor: number): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  zoomAt(rect.width / 2, rect.height / 2, factor)
}

function resetView(): void {
  zoom.value = 1
  offsetX.value = 0
  offsetY.value = 0
  draw()
}

// ─── 画布事件（缩放 / 拖拽）───────────────────────────────────────
function handleWheel(e: WheelEvent): void {
  e.preventDefault()
  const canvas = canvasRef.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  const mx = e.clientX - rect.left
  const my = e.clientY - rect.top
  const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
  zoomAt(mx, my, factor)
}

function handlePointerDown(e: PointerEvent): void {
  isDragging.value = true
  dragStartX = e.clientX
  dragStartY = e.clientY
  dragStartOffsetX = offsetX.value
  dragStartOffsetY = offsetY.value
  canvasRef.value?.setPointerCapture(e.pointerId)
}

function handlePointerMove(e: PointerEvent): void {
  if (!isDragging.value) return
  offsetX.value = dragStartOffsetX + (e.clientX - dragStartX)
  offsetY.value = dragStartOffsetY + (e.clientY - dragStartY)
  draw()
}

function handlePointerUp(e: PointerEvent): void {
  isDragging.value = false
  canvasRef.value?.releasePointerCapture(e.pointerId)
}

// ─── 绘制 ────────────────────────────────────────────────────────
function draw(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const dpr = window.devicePixelRatio || 1
  const rect = canvas.getBoundingClientRect()
  canvas.width = rect.width * dpr
  canvas.height = rect.height * dpr
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const w = rect.width
  const h = rect.height

  // 背景
  ctx.fillStyle = '#f5f0e8'
  ctx.fillRect(0, 0, w, h)

  // 应用相机变换（世界坐标 → 屏幕）
  ctx.translate(offsetX.value, offsetY.value)
  ctx.scale(zoom.value, zoom.value)

  // 网格（只在可视范围内绘制，线宽保持屏幕 1px）
  ctx.strokeStyle = GRID_COLOR
  ctx.lineWidth = 1 / zoom.value
  const topLeft = screenToWorld(0, 0)
  const bottomRight = screenToWorld(w, h)
  const gxMin = Math.floor(topLeft.x / GRID_SIZE) * GRID_SIZE
  const gxMax = Math.ceil(bottomRight.x / GRID_SIZE) * GRID_SIZE
  const gyMin = Math.floor(topLeft.y / GRID_SIZE) * GRID_SIZE
  const gyMax = Math.ceil(bottomRight.y / GRID_SIZE) * GRID_SIZE
  for (let x = gxMin; x <= gxMax; x += GRID_SIZE) {
    ctx.beginPath()
    ctx.moveTo(x, gyMin)
    ctx.lineTo(x, gyMax)
    ctx.stroke()
  }
  for (let y = gyMin; y <= gyMax; y += GRID_SIZE) {
    ctx.beginPath()
    ctx.moveTo(gxMin, y)
    ctx.lineTo(gxMax, y)
    ctx.stroke()
  }

  const currentState = worldStateStore.latestState
  if (!currentState) return

  // 桌宠实时路径（P3-T2）：半透明轨迹线
  if (petTrail.value.length >= 2) {
    ctx.beginPath()
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.28)'
    ctx.lineWidth = 3 / zoom.value
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    petTrail.value.forEach((p, i) => {
      const px = p.x * GRID_SIZE + GRID_SIZE / 2
      const py = p.y * GRID_SIZE + GRID_SIZE / 2
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    ctx.stroke()

    // 轨迹点标记
    ctx.fillStyle = 'rgba(37, 99, 235, 0.35)'
    for (const p of petTrail.value) {
      ctx.beginPath()
      ctx.arc(p.x * GRID_SIZE + GRID_SIZE / 2, p.y * GRID_SIZE + GRID_SIZE / 2, 2.5 / zoom.value, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // 渲染私有世界物品
  const items = currentState.privateWorld.items
  for (const item of items) {
    const px = item.x * GRID_SIZE + GRID_SIZE / 2
    const py = item.y * GRID_SIZE + GRID_SIZE / 2

    // emoji
    ctx.font = `${EMOJI_SIZE}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(getEmoji(item.name), px, py)

    // 数量标签（count > 1 时显示）
    if (item.count > 1) {
      ctx.font = 'bold 12px sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'bottom'
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)'
      ctx.fillText(`x${item.count}`, px + GRID_SIZE / 2 - 4, py + GRID_SIZE / 2 - 4)
    }

    // 状态标签
    if (item.state) {
      ctx.font = LABEL_FONT
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      const text = item.state
      const metrics = ctx.measureText(text)
      const labelW = metrics.width + 8
      const labelH = 14
      const labelX = px - labelW / 2
      const labelY = py + GRID_SIZE / 2 - 2
      ctx.fillStyle = LABEL_BG
      ctx.fillRect(labelX, labelY - labelH, labelW, labelH)
      ctx.fillStyle = LABEL_COLOR
      ctx.fillText(text, px, labelY)
    }

    // 名称标签
    ctx.font = LABEL_FONT
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    const nameText = item.name
    const nameMetrics = ctx.measureText(nameText)
    const nameW = nameMetrics.width + 8
    const nameH = 14
    const nameX = px - nameW / 2
    const nameY = py - GRID_SIZE / 2 - 2
    ctx.fillStyle = LABEL_BG
    ctx.fillRect(nameX, nameY, nameW, nameH)
    ctx.fillStyle = LABEL_COLOR
    ctx.fillText(nameText, px, nameY + 1)
  }

  // 渲染桌宠（🐱）
  const pet = currentState.pet
  const petPx = pet.x * GRID_SIZE + GRID_SIZE / 2
  const petPy = pet.y * GRID_SIZE + GRID_SIZE / 2

  ctx.font = `${EMOJI_SIZE}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('🐱', petPx, petPy)

  // 桌宠活动标签
  if (pet.activity) {
    ctx.font = 'bold 12px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    const text = `正在${pet.activity}...`
    const metrics = ctx.measureText(text)
    const labelW = metrics.width + 12
    const labelH = 18
    const labelX = petPx - labelW / 2
    const labelY = petPy - GRID_SIZE / 2 - 4
    ctx.fillStyle = 'rgba(59, 130, 246, 0.9)'
    ctx.fillRect(labelX, labelY - labelH, labelW, labelH)
    ctx.fillStyle = '#fff'
    ctx.fillText(text, petPx, labelY)
  }
}

// ─── 响应窗口大小变化 ────────────────────────────────────────────
function handleResize(): void {
  draw()
}

// ─── 生命周期 ────────────────────────────────────────────────────
onMounted(() => {
  void worldStateStore.initialize()
  window.addEventListener('resize', handleResize)
  // 初始绘制（等 store 初始化后）
  setTimeout(() => draw(), 100)
})

onUnmounted(() => {
  window.removeEventListener('resize', handleResize)
  worldStateStore.dispose()
})

// 监听状态变化重绘
watch(() => worldStateStore.latestState, () => {
  state.value = worldStateStore.latestState
  draw()
}, { deep: true })

// ─── 计算属性 ────────────────────────────────────────────────────
const currentWorld = ref('user')
const petCurrency = ref(0)
const petActivity = ref<string | null>(null)
const privateItems = ref<Array<{ id: string, name: string, description: string, count: number, state: string | null }>>([])
const recentLogs = ref<Array<{ time: string, action: string, detail: string, result: string, world: string }>>([])
const unlockedBlueprints = ref<Array<{ id: string, name: string, unlockedAt: string }>>([])

// 蓝图目录（静态展示数据，与主进程 blueprints.ts 保持同步）
const BLUEPRINT_CATALOG = [
  { id: 'blueprint_axe', name: '斧头', cost: 5, description: '用来砍树获得木材' },
  { id: 'blueprint_fishing_rod', name: '鱼竿', cost: 8, description: '用来钓鱼' },
  { id: 'blueprint_house', name: '小屋', cost: 15, description: '在空地上建造小屋' },
] as const

// 合并已解锁状态 + 目录，生成完整展示列表
const blueprintDisplayList = computed(() => {
  return BLUEPRINT_CATALOG.map(bp => {
    const unlocked = unlockedBlueprints.value.find(u => u.id === bp.id)
    return {
      id: bp.id,
      name: bp.name,
      cost: bp.cost,
      description: bp.description,
      unlocked: !!unlocked,
      unlockedAt: unlocked?.unlockedAt ?? null,
      affordable: petCurrency.value >= bp.cost,
    }
  })
})

watch(() => worldStateStore.latestState, (newState) => {
  if (!newState) return
  currentWorld.value = newState.currentWorld
  petCurrency.value = newState.pet.currency
  petActivity.value = newState.pet.activity
  privateItems.value = newState.privateWorld.items
  recentLogs.value = newState.log.slice(-20).reverse()
  unlockedBlueprints.value = newState.privateWorld.unlockedBlueprints ?? []

  // P3-T2：记录桌宠移动轨迹（位置变化时追加）
  if (newState.pet) {
    const last = petTrail.value[petTrail.value.length - 1]
    const px = newState.pet.x
    const py = newState.pet.y
    if (!last || last.x !== px || last.y !== py) {
      petTrail.value.push({ x: px, y: py })
      if (petTrail.value.length > MAX_TRAIL) petTrail.value.shift()
    }
  }
}, { deep: true })

// 初始化数据
if (worldStateStore.latestState) {
  const s = worldStateStore.latestState
  currentWorld.value = s.currentWorld
  petCurrency.value = s.pet.currency
  petActivity.value = s.pet.activity
  privateItems.value = s.privateWorld.items
  recentLogs.value = s.log.slice(-20).reverse()
  unlockedBlueprints.value = s.privateWorld.unlockedBlueprints ?? []
}

function formatTime(time: string): string {
  try {
    const d = new Date(time)
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  catch {
    return time
  }
}
</script>

<template>
  <div class="home-container">
    <!-- 顶部状态栏 -->
    <header class="home-header">
      <h1>桌宠家园</h1>
      <div class="status-bar">
        <span class="status-item">
          <span class="status-label">世界</span>
          <span class="status-value">{{ currentWorld === 'private' ? '私有家园' : '用户桌面' }}</span>
        </span>
        <span class="status-item">
          <span class="status-label">货币</span>
          <span class="status-value">{{ petCurrency }}</span>
        </span>
        <span class="status-item">
          <span class="status-label">活动</span>
          <span class="status-value">{{ petActivity ?? '空闲' }}</span>
        </span>
        <span class="status-item">
          <span class="status-label">物品</span>
          <span class="status-value">{{ privateItems.length }}</span>
        </span>
      </div>
    </header>

    <!-- 主内容区：Canvas + 侧边栏 -->
    <main class="home-main">
      <!-- Canvas 渲染区 -->
      <div class="canvas-wrapper">
        <canvas
          ref="canvasRef"
          class="home-canvas"
          :class="{ 'is-dragging': isDragging }"
          @wheel="handleWheel"
          @pointerdown="handlePointerDown"
          @pointermove="handlePointerMove"
          @pointerup="handlePointerUp"
          @pointercancel="handlePointerUp"
          @dblclick="resetView"
        />
        <!-- 缩放工具条（P3-T2） -->
        <div class="canvas-toolbar">
          <button class="toolbar-btn" title="放大" @click="zoomCenter(1.25)">＋</button>
          <button class="toolbar-btn" title="缩小" @click="zoomCenter(0.8)">－</button>
          <button class="toolbar-btn" title="重置视图" @click="resetView">重置视图</button>
          <span class="zoom-level">{{ Math.round(zoom * 100) }}%</span>
        </div>
        <div class="canvas-hint">
          滚轮缩放 · 拖拽平移 · 双击重置
        </div>
      </div>

      <!-- 侧边栏：行为日志（传记） -->
      <aside v-if="showLogs" class="log-sidebar">
        <div class="sidebar-header">
          <h2>传记</h2>
          <button class="toggle-btn" @click="showLogs = false">
            收起
          </button>
        </div>
        <div class="log-list">
          <div v-if="recentLogs.length === 0" class="empty">
            还没有行为记录
          </div>
          <div v-for="(entry, i) in recentLogs" :key="i" class="log-entry">
            <div class="log-time">
              {{ formatTime(entry.time) }}
            </div>
            <div class="log-action" :class="{ 'log-private': entry.world === 'private' }">
              {{ entry.action }}
            </div>
            <div class="log-detail">
              {{ entry.detail }}
            </div>
            <div class="log-result">
              → {{ entry.result }}
            </div>
          </div>
        </div>
      </aside>
      <!-- 侧边栏收起时的展开按钮 -->
      <button v-else class="expand-btn" @click="showLogs = true">
        展开传记
      </button>
      <!-- 蓝图面板 -->
      <aside class="blueprint-sidebar">
        <div class="sidebar-header">
          <h2>蓝图</h2>
          <span class="blueprint-count">{{ unlockedBlueprints.length }}/{{ blueprintDisplayList.length }}</span>
        </div>
        <div class="blueprint-list">
          <div v-for="bp in blueprintDisplayList" :key="bp.id" class="blueprint-entry" :class="{ 'bp-unlocked': bp.unlocked, 'bp-affordable': !bp.unlocked && bp.affordable, 'bp-locked': !bp.unlocked && !bp.affordable }">
            <div class="blueprint-name">
              {{ bp.name }}
              <span v-if="bp.unlocked" class="bp-badge bp-badge-done">已解锁</span>
              <span v-else class="bp-badge bp-badge-cost">{{ bp.cost }}金</span>
            </div>
            <div class="blueprint-desc">
              {{ bp.description }}
            </div>
            <div v-if="bp.unlocked && bp.unlockedAt" class="blueprint-time">
              {{ formatTime(bp.unlockedAt) }}
            </div>
            <div v-else-if="bp.affordable" class="blueprint-hint">
              可解锁
            </div>
            <div v-else class="blueprint-hint">
              还差 {{ bp.cost - petCurrency }} 金
            </div>
          </div>
        </div>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.home-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  font-family: 'M PLUS Rounded 1c', system-ui, sans-serif;
  background: #f5f0e8;
}

.home-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.75rem 1.5rem;
  background: #fff;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  flex-shrink: 0;
}

.home-header h1 {
  font-size: 1.25rem;
  margin: 0;
  color: #333;
}

.status-bar {
  display: flex;
  gap: 1.5rem;
}

.status-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.125rem;
}

.status-label {
  font-size: 0.6875rem;
  color: #999;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.status-value {
  font-size: 0.9375rem;
  font-weight: 600;
  color: #333;
}

.home-main {
  flex: 1;
  display: flex;
  overflow: hidden;
}

.canvas-wrapper {
  flex: 1;
  overflow: hidden;
  position: relative;
}

.home-canvas {
  width: 100%;
  height: 100%;
  display: block;
  cursor: grab;
  touch-action: none;
}

.home-canvas.is-dragging {
  cursor: grabbing;
}

/* P3-T2：缩放工具条 */
.canvas-toolbar {
  position: absolute;
  top: 0.75rem;
  left: 0.75rem;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(0, 0, 0, 0.1);
  border-radius: 0.5rem;
  padding: 0.25rem 0.375rem;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.toolbar-btn {
  border: 1px solid rgba(0, 0, 0, 0.1);
  background: #fff;
  border-radius: 0.375rem;
  padding: 0.25rem 0.625rem;
  font-size: 0.875rem;
  cursor: pointer;
  color: #444;
  transition: background 0.2s;
}

.toolbar-btn:hover {
  background: #f0f0f0;
}

.zoom-level {
  font-size: 0.75rem;
  color: #666;
  padding: 0 0.25rem;
  min-width: 3rem;
  text-align: center;
}

.canvas-hint {
  position: absolute;
  bottom: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
  font-size: 0.6875rem;
  color: rgba(0, 0, 0, 0.35);
  background: rgba(255, 255, 255, 0.7);
  padding: 0.25rem 0.75rem;
  border-radius: 999px;
  pointer-events: none;
}

.log-sidebar {
  width: 300px;
  border-left: 1px solid rgba(0, 0, 0, 0.08);
  background: #fff;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.sidebar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}

.sidebar-header h2 {
  font-size: 1rem;
  margin: 0;
  color: #333;
}

.toggle-btn,
.expand-btn {
  border: 1px solid rgba(0, 0, 0, 0.1);
  background: #f5f5f5;
  border-radius: 0.375rem;
  padding: 0.25rem 0.75rem;
  font-size: 0.75rem;
  cursor: pointer;
  color: #666;
  transition: background 0.2s;
}

.toggle-btn:hover,
.expand-btn:hover {
  background: #e8e8e8;
}

.expand-btn {
  margin: 0.5rem;
  align-self: flex-start;
}

.log-list {
  flex: 1;
  overflow-y: auto;
  padding: 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.empty {
  text-align: center;
  padding: 2rem 1rem;
  color: #999;
  font-size: 0.875rem;
}

.log-entry {
  padding: 0.625rem;
  border-radius: 0.5rem;
  background: #f9f9f9;
  border: 1px solid rgba(0, 0, 0, 0.04);
}

.log-time {
  font-size: 0.6875rem;
  color: #aaa;
  margin-bottom: 0.25rem;
}

.log-action {
  font-size: 0.875rem;
  font-weight: 600;
  color: #333;
}

.log-action.log-private {
  color: #2563eb;
}

.log-detail {
  font-size: 0.8125rem;
  color: #666;
  margin-top: 0.125rem;
}

.log-result {
  font-size: 0.75rem;
  color: #888;
  margin-top: 0.125rem;
}

.blueprint-sidebar {
  width: 220px;
  border-left: 1px solid rgba(0, 0, 0, 0.08);
  background: #fff;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.blueprint-count {
  font-size: 0.75rem;
  color: #aaa;
  font-weight: 400;
}

.blueprint-list {
  flex: 1;
  overflow-y: auto;
  padding: 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.blueprint-entry {
  padding: 0.625rem;
  border-radius: 0.5rem;
  border: 1px solid transparent;
  transition: all 0.2s ease;
}

.bp-unlocked {
  background: #f0f7ff;
  border-color: rgba(37, 99, 235, 0.15);
}

.bp-affordable {
  background: #fffbeb;
  border-color: rgba(245, 158, 11, 0.25);
}

.bp-locked {
  background: #f9fafb;
  border-color: rgba(0, 0, 0, 0.06);
  opacity: 0.75;
}

.blueprint-name {
  font-size: 0.875rem;
  font-weight: 600;
  color: #2563eb;
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.bp-locked .blueprint-name {
  color: #9ca3af;
}

.bp-badge {
  font-size: 0.625rem;
  font-weight: 500;
  padding: 0.0625rem 0.375rem;
  border-radius: 0.25rem;
  white-space: nowrap;
}

.bp-badge-done {
  background: #dbeafe;
  color: #2563eb;
}

.bp-badge-cost {
  background: #fef3c7;
  color: #d97706;
}

.blueprint-desc {
  font-size: 0.6875rem;
  color: #666;
  margin-top: 0.25rem;
  line-height: 1.3;
}

.blueprint-time {
  font-size: 0.6875rem;
  color: #aaa;
  margin-top: 0.25rem;
}

.blueprint-hint {
  font-size: 0.6875rem;
  margin-top: 0.25rem;
}

.bp-affordable .blueprint-hint {
  color: #d97706;
  font-weight: 500;
}

.bp-locked .blueprint-hint {
  color: #aaa;
}
</style>