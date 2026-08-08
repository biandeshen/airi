// 世界状态存储服务
//
// 设计要点（依据 MASTER-PLAN §2.6 / §1.5 关键技术约束）：
// - 世界状态单一权威源在主进程，渲染进程只读 + 发指令
// - WorldStateService 本身是纯逻辑（不依赖 Electron），便于单测
// - 持久化先用 JSON 文件（electron app.getPath('userData')），简单优先
// - 通过 eventa context.emit 把状态变更推送给渲染窗口（airi 既有广播机制）
// - 私有世界（家园）独立存储到 private-world.json（P2-T1），与用户世界 state.json 分离

import type { BrowserWindow } from 'electron'

import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { AddItemInput, LogEntry, PetState, PrivateWorldState, UnlockedBlueprint, UserWorldState, WorldItem, WorldState } from './types'

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { app } from 'electron'

import type { Blueprint } from './blueprints'
import { BLUEPRINTS, findBlueprint } from './blueprints'

import {
  privateWorldAddItem,
  privateWorldGet,
  privateWorldRemoveItem,
  privateWorldStateChanged,
  privateWorldUnlockBlueprint,
  privateWorldUpdateItem,
  worldStateAddItem,
  worldStateChanged,
  worldStateGet,
  worldStateRemoveItem,
  worldStateUpdateItem,
  worldStateUpdatePet,
  worldSwitch,
} from './eventa'

/** eventa 主进程上下文类型（与 godot-stage 的 MainContext 定义一致） */
type MainContext = ReturnType<typeof createContext>['context']

/** 订阅世界状态变更的回调 */
export type WorldStateListener = (state: WorldState) => void

/** WorldStateService 构造选项——把 Electron 相关能力抽象成可注入参数，便于测试 */
export interface WorldStateServiceOptions {
  /** 解析持久化 JSON 文件的绝对路径（用户世界 state.json） */
  resolveFilePath: () => string
  /** 解析私有世界 JSON 文件的绝对路径（private-world.json） */
  resolvePrivateWorldPath: () => string
  /** 生成物品 id，默认基于现有 id 自增 */
  generateId?: (state: WorldState) => string
}

/** 创建默认初始用户世界状态（不含私有世界，私有世界独立存储） */
export function createDefaultWorldState(): UserWorldState {
  return {
    currentWorld: 'user',
    pet: {
      x: 10,
      y: 15,
      facing: 'down',
      activity: null,
      currency: 0,
      // P3-T1 意图驱动：初始精力充足、心情平静、刚回到当前世界
      mood: 'content',
      energy: 80,
      timeInWorld: 0,
    },
    items: [],
    log: [],
    // P3-T5 用户世界原生内容：首次启动时生成少量原生物品，避免过空
    userInitialResources: true,
  }
}

/** 创建默认私有世界状态 */
export function createDefaultPrivateWorldState(): PrivateWorldState {
  return {
    items: [],
    initialResources: true,
    unlockedBlueprints: [],
  }
}

/**
 * 生成用户世界原生内容（P3-T5）。
 *
 * 桌宠在用户世界（桌面）与用户共处，但桌面物品由用户通过编辑器创建。
 * 为避免用户世界过空、让桌宠有少量东西可互动，首次启动时生成少量「原生物品」。
 * 这些物品是桌宠自带的原生装饰/互动对象，用户可自行删除或保留。
 * 生成后 userInitialResources 置为 false，避免重复生成。
 */
export function generateUserWorldNativeItems(): WorldItem[] {
  const seq = (n: number) => String(n).padStart(3, '0')
  const items: WorldItem[] = [
    {
      id: 'u_native_' + seq(1),
      name: '小盆栽',
      description: '一盆小小的绿植，桌宠累了可以看看它发呆',
      x: 4,
      y: 6,
      count: 1,
      state: null,
    },
    {
      id: 'u_native_' + seq(2),
      name: '水杯',
      description: '一杯温水，桌宠口渴时可以喝一口',
      x: 8,
      y: 4,
      count: 1,
      state: null,
    },
    {
      id: 'u_native_' + seq(3),
      name: '小毯子',
      description: '一条柔软的小毯子，桌宠可以蜷在上面休息',
      x: 12,
      y: 8,
      count: 1,
      state: null,
    },
  ]
  return items
}

/**
 * 生成私有世界初始资源（P2-T1）。
 *
 * 当 initialResources=true 且 items 为空时调用，生成树木、空地、水塘，
 * 供桌宠在私有世界自主活动（砍树→建房、钓鱼等）。
 * 生成后 initialResources 置为 false，避免重复生成。
 */
export function generateInitialPrivateResources(): WorldItem[] {
  const now = Date.now()
  let seq = 1
  const items: WorldItem[] = []

  // 树木 x5（可砍伐获得木材）
  for (let i = 0; i < 5; i++) {
    items.push({
      id: `p_tree_${String(seq++).padStart(3, '0')}`,
      name: '树木',
      description: '一棵大树，可以用斧头砍伐获得木材',
      x: 3 + i * 2,
      y: 4,
      count: 1,
      state: null,
    })
  }

  // 空地 x3（可建造房屋）
  for (let i = 0; i < 3; i++) {
    items.push({
      id: `p_land_${String(seq++).padStart(3, '0')}`,
      name: '空地',
      description: '一块平整的空地，可以在上面建造房屋',
      x: 3 + i * 3,
      y: 8,
      count: 1,
      state: null,
    })
  }

  // 水塘 x1（可钓鱼）
  items.push({
    id: `p_pond_${String(seq++).padStart(3, '0')}`,
    name: '水塘',
    description: '一个水塘，里面有鱼，可以用鱼竿钓鱼',
    x: 12,
    y: 5,
    count: 1,
    state: null,
  })

  // 斧头 x1（初始工具，P2-T9 冷启动修复：让桌宠能立即砍树获得木材）
  items.push({
    id: `p_tool_${String(seq++).padStart(3, '0')}`,
    name: '斧头',
    description: '一把斧头，可以用来砍树获得木材。砍树消耗斧头耐久，产出木材',
    x: 2,
    y: 6,
    count: 1,
    state: null,
  })

  void now
  return items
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
 * - 内存中持有用户世界状态（UserWorldState）与私有世界状态（PrivateWorldState）
 * - 提供物品 / 桌宠的增删改查（用户世界 + 私有世界独立读写）
 * - 生成给 AI 用的世界状态摘要文本
 * - 持久化到本地 JSON 文件（原子写入：先写临时文件再 rename），两个文件独立
 * - 内部 pub/sub，状态变更后通知订阅者（广播接线的钩子）
 */
export class WorldStateService {
  private state: UserWorldState
  private privateWorldState: PrivateWorldState
  private readonly listeners = new Set<WorldStateListener>()
  private readonly filePath: () => string
  private readonly privateFilePath: () => string
  private readonly generateId: (state: WorldState) => string
  private readonly log = useLogg('main/world-state').useGlobalConfig()

  constructor(options: WorldStateServiceOptions) {
    this.filePath = options.resolveFilePath
    this.privateFilePath = options.resolvePrivateWorldPath
    this.generateId = options.generateId ?? defaultGenerateItemId
    this.state = createDefaultWorldState()
    this.privateWorldState = createDefaultPrivateWorldState()
  }

  /** 获取世界状态快照（返回深拷贝，合并用户世界 + 私有世界，避免外部直接改内部状态） */
  getState(): WorldState {
    return { ...structuredClone(this.state), privateWorld: structuredClone(this.privateWorldState) }
  }

  /** 获取私有世界状态快照（返回深拷贝） */
  getPrivateWorldState(): PrivateWorldState {
    return structuredClone(this.privateWorldState)
  }

  /**
   * 获取当前世界的完整状态快照（P2-T2）。
   *
   * 与 getState() 的区别：items 字段返回当前世界的物品（用户世界或私有世界），
   * 供 ExecutionAI / WorldEngine 等需要操作「当前世界物品」的模块使用。
   * getState() 的 items 始终是用户世界物品（供渲染层渲染桌面），语义不变。
   */
  getCurrentWorldState(): WorldState {
    if (this.state.currentWorld === 'private') {
      return {
        ...structuredClone(this.state),
        items: structuredClone(this.privateWorldState.items),
        privateWorld: structuredClone(this.privateWorldState),
      }
    }
    return this.getState()
  }

  /** 获取当前世界的物品列表（根据 currentWorld 返回对应世界的物品，深拷贝） */
  getCurrentWorldItems(): WorldItem[] {
    const items = this.state.currentWorld === 'private' ? this.privateWorldState.items : this.state.items
    return structuredClone(items)
  }

  /** 添加物品到当前世界（根据 currentWorld 分发到用户世界或私有世界） */
  addCurrentWorldItem(input: AddItemInput): WorldItem {
    if (this.state.currentWorld === 'private') {
      return this.addPrivateItem(input)
    }
    return this.addItem(input)
  }

  /** 从当前世界删除物品 */
  removeCurrentWorldItem(id: string): boolean {
    if (this.state.currentWorld === 'private') {
      return this.removePrivateItem(id)
    }
    return this.removeItem(id)
  }

  /** 更新当前世界的物品 */
  updateCurrentWorldItem(id: string, changes: Partial<WorldItem>): WorldItem | null {
    if (this.state.currentWorld === 'private') {
      return this.updatePrivateItem(id, changes)
    }
    return this.updateItem(id, changes)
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
      id: this.generateId(this.getState()),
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

  /** 日志最大条数（P2-T8 容量上限），超出时删除最旧的 */
  private static readonly MAX_LOG_ENTRIES = 500

  /** 追加一条行为日志（P2-T8：超出容量上限时删除最旧的） */
  addLog(entry: LogEntry): void {
    const log = [...this.state.log, entry]
    // 容量上限：超出时保留最近的 MAX_LOG_ENTRIES 条
    if (log.length > WorldStateService.MAX_LOG_ENTRIES) {
      log.splice(0, log.length - WorldStateService.MAX_LOG_ENTRIES)
    }
    this.state = { ...this.state, log }
    this.emitChange()
  }

  /** 添加私有世界物品 */
  addPrivateItem(input: AddItemInput): WorldItem {
    const item: WorldItem = {
      id: this.generatePrivateId(),
      name: input.name,
      description: input.description,
      x: input.x,
      y: input.y,
      count: input.count,
      state: input.state,
    }
    this.privateWorldState = {
      ...this.privateWorldState,
      items: [...this.privateWorldState.items, item],
    }
    this.emitPrivateWorldChange()
    return structuredClone(item)
  }

  /** 删除私有世界物品 */
  removePrivateItem(id: string): boolean {
    const existed = this.privateWorldState.items.some(item => item.id === id)
    if (!existed) {
      return false
    }
    this.privateWorldState = {
      ...this.privateWorldState,
      items: this.privateWorldState.items.filter(item => item.id !== id),
    }
    this.emitPrivateWorldChange()
    return true
  }

  /** 更新私有世界物品 */
  updatePrivateItem(id: string, changes: Partial<WorldItem>): WorldItem | null {
    let updated: WorldItem | null = null
    const items = this.privateWorldState.items.map((item) => {
      if (item.id !== id) {
        return item
      }
      updated = { ...item, ...changes, id: item.id }
      return updated
    })
    if (!updated) {
      return null
    }
    this.privateWorldState = { ...this.privateWorldState, items }
    this.emitPrivateWorldChange()
    return structuredClone(updated)
  }

  /** 切换世界（P2-T1 注册，P2-T2 自主决策调用） */
  switchWorld(world: 'user' | 'private'): boolean {
    if (this.state.currentWorld === world) {
      return false
    }
    this.state = { ...this.state, currentWorld: world }
    this.emitChange()
    return true
  }

  /**
   * 解锁蓝图（P2-T6）。
   *
   * 流程：校验蓝图存在 → 校验未解锁 → 校验货币够 → 扣减货币 → 添加到 unlockedBlueprints → 添加物品到私有世界 → 持久化
   *
   * @param blueprintId 蓝图 id
   * @returns 解锁结果（成功返回蓝图名，失败返回错误原因）
   */
  unlockBlueprint(blueprintId: string): { success: boolean, message: string } {
    const blueprint = findBlueprint(blueprintId)
    if (!blueprint) {
      return { success: false, message: `蓝图不存在: ${blueprintId}` }
    }

    // 校验是否已解锁（解锁不可逆）
    if (this.privateWorldState.unlockedBlueprints.some(b => b.id === blueprintId)) {
      return { success: false, message: `蓝图已解锁: ${blueprint.name}` }
    }

    // 校验货币够（余额不能为负）
    if (this.state.pet.currency < blueprint.cost) {
      return { success: false, message: `货币不足: 需要 ${blueprint.cost}，当前 ${this.state.pet.currency}` }
    }

    // 扣减货币
    this.state = {
      ...this.state,
      pet: { ...this.state.pet, currency: this.state.pet.currency - blueprint.cost },
    }

    // 添加到已解锁列表
    this.privateWorldState = {
      ...this.privateWorldState,
      unlockedBlueprints: [
        ...this.privateWorldState.unlockedBlueprints,
        {
          id: blueprint.id,
          name: blueprint.name,
          unlockedAt: new Date().toISOString(),
        },
      ],
    }

    // 添加物品到私有世界
    for (const itemInput of blueprint.grantItems) {
      this.addPrivateItem(itemInput)
    }

    // 记日志
    this.state = {
      ...this.state,
      log: [...this.state.log, {
        time: new Date().toISOString(),
        world: 'private',
        action: '解锁蓝图',
        detail: `消耗货币x${blueprint.cost}`,
        result: `解锁「${blueprint.name}」`,
      }],
    }

    this.emitChange()
    this.log.withFields({ blueprint: blueprint.name, cost: blueprint.cost }).log('Blueprint unlocked')
    return { success: true, message: `成功解锁「${blueprint.name}」，消耗货币 ${blueprint.cost}` }
  }

  /** 检查蓝图是否已解锁 */
  isBlueprintUnlocked(blueprintId: string): boolean {
    return this.privateWorldState.unlockedBlueprints.some(b => b.id === blueprintId)
  }

  /** 获取可解锁的蓝图列表（未解锁且货币够的） */
  getUnlockableBlueprints(): Blueprint[] {
    return BLUEPRINTS.filter(b =>
      !this.isBlueprintUnlocked(b.id) && this.state.pet.currency >= b.cost,
    )
  }

  /**
   * 生成给 AI 用的世界状态摘要文本。
   *
   * 主 AI 读这段文本就能知道当前世界有哪些物品、在哪、多少、什么状态，
   * 据此决定「干什么」，再交给执行 AI 推断「怎么干」。
   */
  getWorldSummary(): string {
    const { currentWorld, pet, log } = this.state
    const items = currentWorld === 'private' ? this.privateWorldState.items : this.state.items
    const lines: string[] = []
    lines.push(`当前世界: ${currentWorld === 'private' ? '私有家园' : '用户桌面'}`)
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

    // 最近 20 条行为日志（P2-T8：让 AI 能自述“今天干了什么”）
    const recentLogs = log.slice(-20).reverse()
    if (recentLogs.length > 0) {
      lines.push('最近行为:')
      for (const entry of recentLogs) {
        lines.push(`- [${entry.action}] ${entry.detail} → ${entry.result}`)
      }
    }

    // 已解锁蓝图（P2-T6）：让 AI 知道当前能力
    if (this.privateWorldState.unlockedBlueprints.length > 0) {
      lines.push('已解锁能力:')
      for (const bp of this.privateWorldState.unlockedBlueprints) {
        lines.push(`- ${bp.name}`)
      }
    }

    // 可解锁蓝图（P2-T6）：让 AI 知道可以花货币解锁什么
    const unlockable = this.getUnlockableBlueprints()
    if (unlockable.length > 0) {
      lines.push('可解锁蓝图（消耗货币）:')
      for (const bp of unlockable) {
        lines.push(`- ${bp.name} (需${bp.cost}货币): ${bp.description}`)
      }
    }

    return lines.join('\n')
  }

  /** 持久化到本地 JSON 文件（原子写入：临时文件 + rename），用户世界与私有世界分别写两个文件 */
  async persist(): Promise<void> {
    const path = this.filePath()
    const privatePath = this.privateFilePath()
    try {
      await mkdir(dirname(path), { recursive: true })
      // 用户世界 state.json（不含 privateWorld）
      const tmpPath = `${path}.${randomUUID()}.tmp`
      await writeFile(tmpPath, JSON.stringify(this.state, null, 2), 'utf-8')
      await rename(tmpPath, path)

      // 私有世界 private-world.json
      await mkdir(dirname(privatePath), { recursive: true })
      const tmpPrivatePath = `${privatePath}.${randomUUID()}.tmp`
      await writeFile(tmpPrivatePath, JSON.stringify(this.privateWorldState, null, 2), 'utf-8')
      await rename(tmpPrivatePath, privatePath)
    }
    catch (error) {
      this.log.withError(error).error(`Failed to persist world state to ${path}`)
      throw error
    }
  }

  /** 从本地 JSON 文件加载状态，文件不存在或解析失败时回退到默认状态 */
  async load(): Promise<void> {
    const path = this.filePath()
    const privatePath = this.privateFilePath()

    // 1. 加载用户世界 state.json
    if (!existsSync(path)) {
      this.log.withFields({ path }).log('World state file not found, using default state')
      this.state = createDefaultWorldState()
    }
    else {
      try {
        const raw = readFileSync(path, { encoding: 'utf-8' })
        const parsed = JSON.parse(raw) as unknown
        // 兼容旧数据：旧 state.json 里可能还嵌着 privateWorld，这里只取用户世界部分
        this.state = normalizeUserWorldState(parsed)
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

    // 2. 加载私有世界 private-world.json
    if (!existsSync(privatePath)) {
      this.log.withFields({ path: privatePath }).log('Private world state file not found, using default state')
      this.privateWorldState = createDefaultPrivateWorldState()
    }
    else {
      try {
        const raw = readFileSync(privatePath, { encoding: 'utf-8' })
        const parsed = JSON.parse(raw) as unknown
        this.privateWorldState = normalizePrivateWorldState(parsed)
        this.log.withFields({ path: privatePath, items: this.privateWorldState.items.length }).log('Private world state loaded')
      }
      catch (error) {
        this.log.withError(error).warn(`Failed to load private world state from ${privatePath}, using default state`)
        this.privateWorldState = createDefaultPrivateWorldState()
      }
    }

    // 3. 初始资源生成：initialResources=true 且 items 为空时生成
    if (this.privateWorldState.initialResources && this.privateWorldState.items.length === 0) {
      const initialItems = generateInitialPrivateResources()
      this.privateWorldState = {
        ...this.privateWorldState,
        items: initialItems,
        initialResources: false,
      }
      this.log.withFields({ count: initialItems.length }).log('Private world initial resources generated')
      // 生成后立即持久化，避免重启重复生成
      await this.persist().catch((error) => {
        this.log.withError(error).warn('Failed to persist after generating initial resources')
      })
    }

    // 4. 用户世界原生内容（P3-T5）：userInitialResources=true 且 items 为空时生成
    if (this.state.userInitialResources && this.state.items.length === 0) {
      const nativeItems = generateUserWorldNativeItems()
      this.state = {
        ...this.state,
        items: nativeItems,
        userInitialResources: false,
      }
      this.log.withFields({ count: nativeItems.length }).log('User world native items generated')
      // 生成后立即持久化，避免重启重复生成
      await this.persist().catch((error) => {
        this.log.withError(error).warn('Failed to persist after generating user world native items')
      })
    }
  }

  /**
   * 空世界触发式生成补充（P3-T5）。
   *
   * 用户可能把用户世界物品全部删光，导致桌宠在用户世界无事可做、显得过空。
   * 当用户世界处于 user 世界且 items 为空时，补充少量原生物品，保证不空。
   * 与 userInitialResources 不同，本方法不依赖持久化标记，可在运行中随时调用，
   * 由 AutonomousScheduler 在用户世界空闲时周期性触发。
   *
   * @returns 本次是否补充了物品
   */
  ensureUserWorldContent(): boolean {
    // 仅当当前在用户世界、且没有任何物品时补充
    if (this.state.currentWorld !== 'user' || this.state.items.length > 0) {
      return false
    }
    const nativeItems = generateUserWorldNativeItems()
    this.state = {
      ...this.state,
      items: nativeItems,
      userInitialResources: false,
    }
    this.log.withFields({ count: nativeItems.length }).log('User world content regenerated (empty world)')
    // 记一条日志
    this.state = {
      ...this.state,
      log: [...this.state.log, {
        time: new Date().toISOString(),
        world: 'user',
        action: '原生补充',
        detail: '用户世界空无一物',
        result: '补充了少量原生物品',
      }],
    }
    this.emitChange()
    void this.persist().catch((error) => {
      this.log.withError(error).warn('Failed to persist after regenerating user world content')
    })
    return true
  }

  /**
   * 跨世界携带产出回用户世界（阶段三探索：跨世界联动深化）。
   *
   * 桌宠在私有家园忙于生产（钓鱼/挖矿/砍树/采果），产出的「货物」（鱼/矿石/木材/水果）
   * 是私有世界的产出品。当桌宠从私有世界切换回用户桌面时，可携带少量产出品回到用户世界，
   * 作为「带给用户的小礼物」，让两个世界产生有意义的物品联动（家园产 → 桌面收）。
   *
   * 只搬运动态产出的「货物」（produce 类型物品），不搬工具、不搬地形（树/地/水塘）、
   * 不搬解锁蓝图。搬走后私有世界相应扣减，用户世界新增一份。
   *
   * @returns 本次是否携带了物品（true 表示带回一件产出到用户世界）
   */
  carryItemToUserWorld(): boolean {
    // 只搬运动态产出的「货物」名字集合（与 ExecutionAI 活动产出保持一致）
    const carriedGoods = new Set(['鱼', '矿石', '木材', '水果'])
    const source = this.privateWorldState.items
    const carry = source.find(it => carriedGoods.has(it.name) && it.count > 0)
    if (!carry) {
      return false
    }

    // 从私有世界扣减（count 减到 0 则移除）
    const nextCount = carry.count - 1
    const newPrivateItems = nextCount <= 0
      ? source.filter(it => it.id !== carry.id)
      : source.map(it => it.id === carry.id ? { ...it, count: nextCount } : it)
    this.privateWorldState = { ...this.privateWorldState, items: newPrivateItems }

    // 在用户世界新增一份（放在桌宠附近，id 用用户世界规则生成）
    const userItem: WorldItem = {
      id: this.generateId(this.getState()),
      name: carry.name,
      description: carry.description,
      x: this.state.pet.x,
      y: this.state.pet.y + 1,
      count: 1,
      state: null,
    }
    this.state = { ...this.state, items: [...this.state.items, userItem] }

    // 记日志
    this.state = {
      ...this.state,
      log: [...this.state.log, {
        time: new Date().toISOString(),
        world: 'user',
        action: '携带产出',
        detail: `从私有家园带回${carry.name}`,
        result: `${carry.name}+1（用户世界）`,
      }],
    }

    this.log.withFields({ item: carry.name }).log('Carried produced good from private to user world')
    this.emitChange()
    return true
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

  /** 生成私有世界物品 id（p_ 前缀，避免与用户世界 item_ 冲突） */
  private generatePrivateId(): string {
    let max = 0
    for (const item of this.privateWorldState.items) {
      const match = /_(\d+)$/.exec(item.id)
      if (match) {
        const n = Number.parseInt(match[1], 10)
        if (Number.isFinite(n) && n > max) {
          max = n
        }
      }
    }
    return `p_item_${String(max + 1).padStart(3, '0')}`
  }

  /** 私有世界状态变更通知 */
  private emitPrivateWorldChange(): void {
    // emitChange 已经会推送完整 WorldState（含 privateWorld），这里不再单独推送
    // 如需独立推送私有世界状态，可通过独立 listener 机制（P2-T4 家园窗口渲染用）
    this.emitChange()
  }
}

/**
 * 校验并归一化从磁盘读到的用户世界数据。
 *
 * 只做最基本的形状校验，保证关键字段存在；缺字段时用默认值补齐，
 * 避免坏数据导致后续逻辑崩溃。旧 state.json 里可能还嵌着 privateWorld，
 * 这里不再迁移（私有世界有独立文件），直接忽略。
 */
function normalizeUserWorldState(parsed: unknown): UserWorldState {
  const base = createDefaultWorldState()
  if (!parsed || typeof parsed !== 'object') {
    return base
  }

  const raw = parsed as Record<string, unknown>

  const petRaw = typeof raw.pet === 'object' && raw.pet !== null ? raw.pet as Record<string, unknown> : {}
  const itemsRaw = Array.isArray(raw.items) ? raw.items : []
  const logRaw = Array.isArray(raw.log) ? raw.log : []

  return {
    currentWorld: typeof raw.currentWorld === 'string' ? raw.currentWorld : base.currentWorld,
    pet: {
      x: Number.isFinite(petRaw.x) ? Number(petRaw.x) : base.pet.x,
      y: Number.isFinite(petRaw.y) ? Number(petRaw.y) : base.pet.y,
      facing: isFacing(petRaw.facing) ? petRaw.facing : base.pet.facing,
      activity: typeof petRaw.activity === 'string' ? petRaw.activity : null,
      currency: Number.isFinite(petRaw.currency) ? Number(petRaw.currency) : base.pet.currency,
      // P3-T1：兼容旧数据缺失字段
      mood: isPetMood(petRaw.mood) ? petRaw.mood : base.pet.mood,
      energy: clampEnergy(petRaw.energy),
      timeInWorld: Number.isFinite(petRaw.timeInWorld) ? Number(petRaw.timeInWorld) : base.pet.timeInWorld,
    },
    items: itemsRaw.map(normalizeItem).filter((item): item is WorldItem => item !== null),
    log: logRaw.map(normalizeLogEntry).filter((entry): entry is LogEntry => entry !== null),
    // P3-T5：兼容旧数据缺失字段（旧 state.json 无此字段，置 true 以便 load 时补原生内容）
    userInitialResources: typeof raw.userInitialResources === 'boolean' ? raw.userInitialResources : true,
  }
}

/** 校验并归一化从磁盘读到的私有世界数据 */
function normalizePrivateWorldState(parsed: unknown): PrivateWorldState {
  const base = createDefaultPrivateWorldState()
  if (!parsed || typeof parsed !== 'object') {
    return base
  }

  const raw = parsed as Record<string, unknown>
  const itemsRaw = Array.isArray(raw.items) ? raw.items : []
  const blueprintsRaw = Array.isArray(raw.unlockedBlueprints) ? raw.unlockedBlueprints : []

  return {
    items: itemsRaw.map(normalizeItem).filter((item): item is WorldItem => item !== null),
    initialResources: typeof raw.initialResources === 'boolean' ? raw.initialResources : true,
    unlockedBlueprints: blueprintsRaw.map(normalizeBlueprint).filter((b): b is UnlockedBlueprint => b !== null),
  }
}

function normalizeBlueprint(value: unknown): UnlockedBlueprint | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || typeof raw.name !== 'string') {
    return null
  }
  return {
    id: raw.id,
    name: raw.name,
    unlockedAt: typeof raw.unlockedAt === 'string' ? raw.unlockedAt : new Date().toISOString(),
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

/** P3-T1：校验情绪值 */
function isPetMood(value: unknown): value is PetState['mood'] {
  return value === 'energetic' || value === 'content' || value === 'tired' || value === 'bored'
}

/** P3-T1：精力限制在 0-100 之间，非法值回退默认 */
function clampEnergy(value: unknown): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Number(value))) : 80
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
 * 持久化文件落在 `app.getPath('userData')` 下的 `world-state/`：
 * - state.json：用户世界状态
 * - private-world.json：私有世界（家园）状态
 */
export function setupWorldStateService(): WorldStateService {
  const service = new WorldStateService({
    resolveFilePath: () => join(app.getPath('userData'), 'world-state', 'state.json'),
    resolvePrivateWorldPath: () => join(app.getPath('userData'), 'world-state', 'private-world.json'),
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
 *   （用户世界 + 私有世界各自独立的 invoke 契约）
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
    // 私有世界（P2-T1）独立 invoke 契约
    defineInvokeHandler(context, privateWorldGet, () => service.getPrivateWorldState()),
    defineInvokeHandler(context, privateWorldAddItem, input => service.addPrivateItem(input)),
    defineInvokeHandler(context, privateWorldRemoveItem, ({ id }) => service.removePrivateItem(id)),
    defineInvokeHandler(context, privateWorldUpdateItem, ({ id, changes }) => service.updatePrivateItem(id, changes)),
    // 解锁蓝图（P2-T6 / P2-T7 跨世界货币消耗）
    defineInvokeHandler(context, privateWorldUnlockBlueprint, ({ blueprintId }) => service.unlockBlueprint(blueprintId)),
    defineInvokeHandler(context, worldSwitch, ({ world }) => service.switchWorld(world)),
  ]

  // privateWorldStateChanged 目前未独立广播（emitChange 已推送完整 WorldState），
  // 此处引用避免未使用告警，并为 P2-T4 家园窗口独立订阅预留接线点。
  void privateWorldStateChanged

  const cleanup = () => {
    for (const fn of cleanups) {
      fn()
    }
  }

  window.on('closed', cleanup)
  return cleanup
}
