// 世界状态存储服务
//
// 设计要点（依据 MASTER-PLAN §2.6 / §1.5 关键技术约束）：
// - 世界状态单一权威源在主进程，渲染进程只读 + 发指令
// - WorldStateService 本身是纯逻辑（不依赖 Electron），便于单测
// - 持久化先用 JSON 文件（electron app.getPath('userData')），简单优先
// - 通过 eventa context.emit 把状态变更推送给渲染窗口（airi 既有广播机制）

import type { BrowserWindow } from 'electron'

import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { AddItemInput, LogEntry, PetState, WorldItem, WorldState } from './types'

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { app } from 'electron'

import {
  worldStateAddItem,
  worldStateChanged,
  worldStateGet,
  worldStateRemoveItem,
  worldStateUpdateItem,
  worldStateUpdatePet,
} from './eventa'

/** eventa 主进程上下文类型（与 godot-stage 的 MainContext 定义一致） */
type MainContext = ReturnType<typeof createContext>['context']

/** 订阅世界状态变更的回调 */
export type WorldStateListener = (state: WorldState) => void

/** WorldStateService 构造选项——把 Electron 相关能力抽象成可注入参数，便于测试 */
export interface WorldStateServiceOptions {
  /** 解析持久化 JSON 文件的绝对路径 */
  resolveFilePath: () => string
  /** 生成物品 id，默认基于现有 id 自增 */
  generateId?: (state: WorldState) => string
}

/** 创建默认初始世界状态 */
export function createDefaultWorldState(): WorldState {
  return {
    currentWorld: 'user',
    pet: {
      x: 10,
      y: 15,
      facing: 'down',
      activity: null,
      currency: 0,
    },
    items: [],
    privateWorld: {
      items: [],
      initialResources: true,
    },
    log: [],
  }
}

/**
 * 根据当前世界状态推断下一个物品 id。
 *
 * 从已有的 `item_xxx` 编号里取最大值 +1，保证重启加载后 id 仍然递增不冲突。
 */
export function defaultGenerateItemId(state: WorldState): string {
  let max = 0
  for (const item of state.items) {
    const match = /^item_(\d+)$/.exec(item.id)
    if (match) {
      const n = Number.parseInt(match[1], 10)
      if (Number.isFinite(n) && n > max) {
        max = n
      }
    }
  }
  return `item_${String(max + 1).padStart(3, '0')}`
}

/**
 * 世界状态存储服务——主进程单一权威源。
 *
 * 职责：
 * - 内存中持有完整 WorldState
 * - 提供物品 / 桌宠的增删改查
 * - 生成给 AI 用的世界状态摘要文本
 * - 持久化到本地 JSON 文件（原子写入：先写临时文件再 rename）
 * - 内部 pub/sub，状态变更后通知订阅者（广播接线的钩子）
 */
export class WorldStateService {
  private state: WorldState
  private readonly listeners = new Set<WorldStateListener>()
  private readonly filePath: () => string
  private readonly generateId: (state: WorldState) => string
  private readonly log = useLogg('main/world-state').useGlobalConfig()

  constructor(options: WorldStateServiceOptions) {
    this.filePath = options.resolveFilePath
    this.generateId = options.generateId ?? defaultGenerateItemId
    this.state = createDefaultWorldState()
  }

  /** 获取世界状态快照（返回深拷贝，避免外部直接改内部状态） */
  getState(): WorldState {
    return structuredClone(this.state)
  }

  /** 订阅世界状态变更，返回取消订阅函数 */
  subscribe(callback: WorldStateListener): () => void {
    this.listeners.add(callback)
    return () => {
      this.listeners.delete(callback)
    }
  }

  /** 添加物品，返回创建好的物品（含自动生成的 id） */
  addItem(input: AddItemInput): WorldItem {
    const item: WorldItem = {
      id: this.generateId(this.state),
      name: input.name,
      description: input.description,
      x: input.x,
      y: input.y,
      count: input.count,
      state: input.state,
    }
    this.state = { ...this.state, items: [...this.state.items, item] }
    this.emitChange()
    return structuredClone(item)
  }

  /** 删除物品，返回是否删除成功 */
  removeItem(id: string): boolean {
    const existed = this.state.items.some(item => item.id === id)
    if (!existed) {
      return false
    }
    this.state = {
      ...this.state,
      items: this.state.items.filter(item => item.id !== id),
    }
    this.emitChange()
    return true
  }

  /** 更新物品，返回更新后的物品（不存在则返回 null） */
  updateItem(id: string, changes: Partial<WorldItem>): WorldItem | null {
    let updated: WorldItem | null = null
    const items = this.state.items.map((item) => {
      if (item.id !== id) {
        return item
      }
      updated = { ...item, ...changes, id: item.id }
      return updated
    })
    if (!updated) {
      return null
    }
    this.state = { ...this.state, items }
    this.emitChange()
    return structuredClone(updated)
  }

  /** 更新桌宠状态，返回更新后的桌宠状态 */
  updatePet(changes: Partial<PetState>): PetState {
    this.state = {
      ...this.state,
      pet: { ...this.state.pet, ...changes },
    }
    this.emitChange()
    return structuredClone(this.state.pet)
  }

  /** 追加一条行为日志 */
  addLog(entry: LogEntry): void {
    this.state = { ...this.state, log: [...this.state.log, entry] }
    this.emitChange()
  }

  /**
   * 生成给 AI 用的世界状态摘要文本。
   *
   * 主 AI 读这段文本就能知道当前世界有哪些物品、在哪、多少、什么状态，
   * 据此决定「干什么」，再交给执行 AI 推断。
   */
  getWorldSummary(): string {
    const { currentWorld, pet, items, log } = this.state
    const lines: string[] = []
    lines.push(`当前世界: ${currentWorld}`)
    lines.push(`桌宠位置: (${pet.x}, ${pet.y}), 朝向: ${pet.facing}, 当前活动: ${pet.activity ?? '无'}, 货币: ${pet.currency}`)

    if (items.length === 0) {
      lines.push('物品列表: 空')
    }
    else {
      lines.push('物品列表:')
      for (const item of items) {
        const stateText = item.state ?? '无'
        lines.push(`- ${item.name} (x:${item.x}, y:${item.y}) x${item.count} [状态: ${stateText}] — ${item.description}`)
      }
    }

    // 最近 5 条行为日志（P1-T14）：让主 AI 决策时也能参考近期行为
    const recentLogs = log.slice(-5).reverse()
    if (recentLogs.length > 0) {
      lines.push('最近行为:')
      for (const entry of recentLogs) {
        lines.push(`- [${entry.action}] ${entry.detail} → ${entry.result}`)
      }
    }
    return lines.join('\n')
  }

  /** 持久化到本地 JSON 文件（原子写入：临时文件 + rename） */
  async persist(): Promise<void> {
    const path = this.filePath()
    try {
      await mkdir(dirname(path), { recursive: true })
      const tmpPath = `${path}.${randomUUID()}.tmp`
      await writeFile(tmpPath, JSON.stringify(this.state, null, 2), 'utf-8')
      await rename(tmpPath, path)
    }
    catch (error) {
      this.log.withError(error).error(`Failed to persist world state to ${path}`)
      throw error
    }
  }

  /** 从本地 JSON 文件加载状态，文件不存在或解析失败时回退到默认状态 */
  async load(): Promise<void> {
    const path = this.filePath()
    if (!existsSync(path)) {
      this.log.withFields({ path }).log('World state file not found, using default state')
      this.state = createDefaultWorldState()
      return
    }

    try {
      const raw = readFileSync(path, { encoding: 'utf-8' })
      const parsed = JSON.parse(raw) as unknown
      this.state = normalizeWorldState(parsed)
      this.log.withFields({ path, items: this.state.items.length }).log('World state loaded')
    }
    catch (error) {
      this.log.withError(error).warn(`Failed to load world state from ${path}, backing up and using default state`)
      // 解析失败时备份原文件，避免反复读到坏数据
      try {
        await copyFile(path, `${path}.bak`)
      }
      catch {
        // 备份失败不阻塞启动
      }
      this.state = createDefaultWorldState()
    }
  }

  /** 状态变更后通知所有订阅者 */
  private emitChange(): void {
    const snapshot = this.getState()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      }
      catch (error) {
        this.log.withError(error).warn('World state listener threw')
      }
    }
  }
}

/**
 * 校验并归一化从磁盘读到的数据。
 *
 * 只做最基本的形状校验，保证关键字段存在；缺字段时用默认值补齐，
 * 避免坏数据导致后续逻辑崩溃。
 */
function normalizeWorldState(parsed: unknown): WorldState {
  const base = createDefaultWorldState()
  if (!parsed || typeof parsed !== 'object') {
    return base
  }

  const raw = parsed as Record<string, unknown>

  const petRaw = typeof raw.pet === 'object' && raw.pet !== null ? raw.pet as Record<string, unknown> : {}
  const itemsRaw = Array.isArray(raw.items) ? raw.items : []
  const privateRaw = typeof raw.privateWorld === 'object' && raw.privateWorld !== null ? raw.privateWorld as Record<string, unknown> : {}
  const logRaw = Array.isArray(raw.log) ? raw.log : []

  return {
    currentWorld: typeof raw.currentWorld === 'string' ? raw.currentWorld : base.currentWorld,
    pet: {
      x: Number.isFinite(petRaw.x) ? Number(petRaw.x) : base.pet.x,
      y: Number.isFinite(petRaw.y) ? Number(petRaw.y) : base.pet.y,
      facing: isFacing(petRaw.facing) ? petRaw.facing : base.pet.facing,
      activity: typeof petRaw.activity === 'string' ? petRaw.activity : null,
      currency: Number.isFinite(petRaw.currency) ? Number(petRaw.currency) : base.pet.currency,
    },
    items: itemsRaw.map(normalizeItem).filter((item): item is WorldItem => item !== null),
    privateWorld: {
      items: Array.isArray(privateRaw.items) ? privateRaw.items.map(normalizeItem).filter((item): item is WorldItem => item !== null) : [],
      initialResources: typeof privateRaw.initialResources === 'boolean' ? privateRaw.initialResources : true,
    },
    log: logRaw.map(normalizeLogEntry).filter((entry): entry is LogEntry => entry !== null),
  }
}

function normalizeItem(value: unknown): WorldItem | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || typeof raw.name !== 'string' || typeof raw.description !== 'string') {
    return null
  }
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description,
    x: Number.isFinite(raw.x) ? Number(raw.x) : 0,
    y: Number.isFinite(raw.y) ? Number(raw.y) : 0,
    count: Number.isFinite(raw.count) ? Number(raw.count) : 1,
    state: typeof raw.state === 'string' ? raw.state : null,
    assetId: typeof raw.assetId === 'string' && raw.assetId ? raw.assetId : undefined,
  }
}

function normalizeLogEntry(value: unknown): LogEntry | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = value as Record<string, unknown>
  return {
    time: typeof raw.time === 'string' ? raw.time : new Date().toISOString(),
    world: typeof raw.world === 'string' ? raw.world : 'user',
    action: typeof raw.action === 'string' ? raw.action : '',
    detail: typeof raw.detail === 'string' ? raw.detail : '',
    result: typeof raw.result === 'string' ? raw.result : '',
  }
}

function isFacing(value: unknown): value is PetState['facing'] {
  return value === 'up' || value === 'down' || value === 'left' || value === 'right'
}

// ─── Electron 接线层 ────────────────────────────────────────────────
//
// 以下函数负责把纯逻辑的 WorldStateService 接入 Electron：
// - setupWorldStateService: 用 electron app.getPath('userData') 创建并加载服务
// - createWorldStateElectronService: 把服务绑到渲染窗口，订阅变更后通过
//   eventa context.emit 广播，并注册渲染进程的 invoke 处理器

/**
 * 创建并加载世界状态服务（Electron 主进程用）。
 *
 * 持久化文件落在 `app.getPath('userData')` 下的 `world-state/state.json`。
 */
export function setupWorldStateService(): WorldStateService {
  const service = new WorldStateService({
    resolveFilePath: () => join(app.getPath('userData'), 'world-state', 'state.json'),
  })
  // 启动时同步读取一次，保证主进程尽早有可用状态
  void service.load()
  return service
}

/**
 * 把世界状态服务绑定到一个渲染窗口。
 *
 * - 订阅服务状态变更 → 通过 eventa context.emit 推送给该窗口（广播）
 * - 注册 invoke 处理器 → 渲染进程可查询状态、增删改物品、更新桌宠
 *
 * 返回清理函数，窗口关闭时调用。
 */
export function createWorldStateElectronService(params: {
  context: MainContext
  service: WorldStateService
  window: BrowserWindow
}): () => void {
  const { context, service, window } = params

  // 订阅状态变更并广播给渲染窗口
  const unsubscribe = service.subscribe((state) => {
    if (!window.isDestroyed()) {
      context.emit(worldStateChanged, state)
    }
  })

  const cleanups: Array<() => void> = [
    unsubscribe,
    defineInvokeHandler(context, worldStateGet, () => service.getState()),
    defineInvokeHandler(context, worldStateAddItem, input => service.addItem(input)),
    defineInvokeHandler(context, worldStateRemoveItem, ({ id }) => service.removeItem(id)),
    defineInvokeHandler(context, worldStateUpdateItem, ({ id, changes }) => service.updateItem(id, changes)),
    defineInvokeHandler(context, worldStateUpdatePet, changes => service.updatePet(changes)),
  ]

  const cleanup = () => {
    for (const fn of cleanups) {
      fn()
    }
  }

  window.on('closed', cleanup)
  return cleanup
}
