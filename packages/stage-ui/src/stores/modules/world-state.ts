// 渲染进程侧世界状态缓存——给主 AI 的 context provider 用
//
// 设计要点（依据 MASTER-PLAN §2.2 / §2.6 / P1-T2）：
// - world-state 是 stage-tamagotchi app 特有功能，eventa 契约用字符串通道名调用
//   （与 artistry-autonomous 调 widgets 契约同一模式），不走 @proj-airi/stage-shared
// - 本地定义 WorldState 结构（与 main/world-state/types.ts 结构兼容），避免 package 反向依赖 app
// - context provider 是同步函数，必须预缓存：initialize 时订阅推送 + 拉取一次快照
// - 首次拉取是异步的，第一次 provider 调用可能返回 null（跳过注入），后续推送会补上

import { defineEventa, defineInvoke, defineInvokeEventa } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

// ─── 本地类型定义（与 main/world-state/types.ts 结构兼容）──────────
// 不直接 import app 的 types，避免 package → app 的反向依赖。

export type Facing = 'up' | 'down' | 'left' | 'right'

export interface PetState {
  x: number
  y: number
  facing: Facing
  activity: string | null
  currency: number
}

export interface WorldItem {
  id: string
  name: string
  description: string
  x: number
  y: number
  count: number
  state: string | null
  /** 资产库 ID（P1-T10），指向 backgroundStore 中的图片资源；为空表示无图片 */
  assetId?: string
}

/** 创建物品时传入的参数（id 由服务自动生成） */
export type AddItemInput = Omit<WorldItem, 'id'>

export interface LogEntry {
  time: string
  world: string
  action: string
  detail: string
  result: string
}

/** 已解锁的蓝图（P2-T6） */
export interface UnlockedBlueprint {
  id: string
  name: string
  unlockedAt: string
}

export interface WorldState {
  currentWorld: string
  pet: PetState
  items: WorldItem[]
  privateWorld: { items: WorldItem[], initialResources: boolean, unlockedBlueprints: UnlockedBlueprint[] }
  log: LogEntry[]
}

// ─── eventa 契约（字符串通道名，与 main/world-state/eventa.ts 一致）───
// 通道名是跨进程契约，两处必须一致；类型在本文件本地定义。

const worldStateChanged = defineEventa<WorldState>('eventa:event:world:state-changed')
const worldStateGet = defineInvokeEventa<WorldState>('eventa:invoke:world:state:get')
const worldStateAddItem = defineInvokeEventa<WorldItem, AddItemInput>('eventa:invoke:world:item:add')
const worldStateRemoveItem = defineInvokeEventa<boolean, { id: string }>('eventa:invoke:world:item:remove')
const worldStateUpdateItem = defineInvokeEventa<WorldItem | null, { id: string, changes: Partial<WorldItem> }>('eventa:invoke:world:item:update')

// ─── store ────────────────────────────────────────────────────────

/**
 * 世界状态缓存 store（渲染进程侧）。
 *
 * 持有主进程推送/拉取的最新 WorldState 快照，供 context provider 同步读取。
 * provider 是同步函数，不能在内部 await IPC，所以必须由本 store 预先缓存。
 */
export const useWorldStateStore = defineStore('world-state', () => {
  /** 最新世界状态快照，null 表示尚未拿到 */
  const latestState = ref<WorldState | null>(null)
  /** 是否已初始化（订阅 + 首次拉取已发起） */
  const initialized = ref(false)

  let unsubscribe: (() => void) | undefined

  /** 懒获取 eventa renderer context，preload 未注入 ipcRenderer 时返回 null */
  function getContext(): ReturnType<typeof createContext>['context'] | null {
    if (typeof window === 'undefined')
      return null
    const win = window as { electron?: { ipcRenderer?: unknown } }
    if (!win.electron?.ipcRenderer)
      return null
    return createContext(win.electron.ipcRenderer as Parameters<typeof createContext>[0]).context
  }

  /**
   * 初始化：订阅主进程状态变更推送 + 拉取一次当前快照。
   * 幂等，重复调用安全。
   */
  async function initialize(): Promise<void> {
    if (initialized.value)
      return
    const context = getContext()
    if (!context)
      return

    // 订阅推送：主进程状态变更后被动更新缓存
    const off = context.on(worldStateChanged, (evt: { body?: WorldState }) => {
      const state = evt?.body
      if (state)
        latestState.value = state
    })
    if (typeof off === 'function')
      unsubscribe = off

    // 拉取一次当前快照，保证 provider 尽快有数据可读
    try {
      const state = await defineInvoke(context, worldStateGet)()
      if (state)
        latestState.value = state
    }
    catch {
      // 拉取失败不阻塞：后续推送会补上
    }

    initialized.value = true
  }

  /** 释放订阅（测试 / 卸载时用） */
  function dispose(): void {
    unsubscribe?.()
    unsubscribe = undefined
    initialized.value = false
    latestState.value = null
  }

  /** 世界状态摘要文本，null 表示尚无数据 */
  const summary = computed(() => {
    const state = latestState.value
    if (!state)
      return null
    return buildWorldSummary(state)
  })

  /** 添加物品到当前世界（P1-T10/T11），返回创建好的物品（含 id） */
  async function addItem(input: AddItemInput): Promise<WorldItem | null> {
    const context = getContext()
    if (!context)
      return null
    try {
      return await defineInvoke(context, worldStateAddItem)(input)
    }
    catch {
      return null
    }
  }

  /** 删除物品（P1-T12），返回是否删除成功 */
  async function removeItem(id: string): Promise<boolean> {
    const context = getContext()
    if (!context)
      return false
    try {
      return await defineInvoke(context, worldStateRemoveItem)({ id })
    }
    catch {
      return false
    }
  }

  /** 更新物品（P1-T12），返回更新后的物品，不存在返回 null */
  async function updateItem(id: string, changes: Partial<WorldItem>): Promise<WorldItem | null> {
    const context = getContext()
    if (!context)
      return null
    try {
      return await defineInvoke(context, worldStateUpdateItem)({ id, changes })
    }
    catch {
      return null
    }
  }

  return { latestState, initialized, summary, initialize, dispose, addItem, removeItem, updateItem }
})

// ─── 摘要生成 ─────────────────────────────────────────────────────
// 与 main/execution-ai/prompt.ts 的 buildWorldSummary 等价，自包含、无副作用。
// 主 AI 读这段文本就能知道当前世界有哪些物品、在哪、多少、什么状态。

/**
 * 从世界状态快照生成给主 AI 看的可读摘要。
 */
export function buildWorldSummary(state: WorldState): string {
  const { currentWorld, pet, items, log } = state
  const lines: string[] = []
  lines.push(`当前世界: ${currentWorld}`)
  lines.push(
    `桌宠位置: (${pet.x}, ${pet.y}), 朝向: ${pet.facing}, 当前活动: ${pet.activity ?? '无'}, 货币: ${pet.currency}`,
  )

  if (items.length === 0) {
    lines.push('物品列表: 空')
  }
  else {
    lines.push('物品列表:')
    for (const item of items) {
      const stateText = item.state ?? '无'
      lines.push(
        `- id: ${item.id}, 名字: ${item.name}, 位置: (${item.x}, ${item.y}), 数量: ${item.count}, 状态: ${stateText}, 描述: ${item.description}`,
      )
    }
  }

  // 最近 20 条行为日志（P2-T8）：让 AI 能自述“今天干了什么”
  const recentLogs = log.slice(-20).reverse()
  if (recentLogs.length > 0) {
    lines.push('最近行为:')
    for (const entry of recentLogs) {
      lines.push(`- [${entry.action}] ${entry.detail} → ${entry.result}`)
    }
  }
  return lines.join('\n')
}
