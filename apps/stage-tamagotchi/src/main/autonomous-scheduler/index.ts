// 自主行为调度器（autonomous-scheduler）
//
// 设计要点（依据 MASTER-PLAN §2.2 / §2.7 / P1-T5）：
// - airi 没有定时器驱动的自主行为循环，本模块自建 setInterval 调度器
// - 每个 tick：检查暂停条件 → 读世界状态 → 主 AI 决策 → 执行 AI 推断 → 世界引擎执行
// - 暂停条件：手动暂停 / 用户正在对话 / 桌宠正在活动中
// - 防并发：ticking 标志防止 LLM 调用耗时超过 tick 间隔时重叠
// - 纯逻辑设计（不依赖 Electron），便于单测
//
// 双 AI 闭环：
//   DecisionAI.decide(摘要) → 指令
//   ExecutionAI.execute(指令, 世界状态) → 计划/拒绝
//   WorldEngine.applyPlan(计划) → 改数据 + 注册活动结束定时器
//   拒绝 → 记日志，下个 tick 重新决策

import type { WorldStateService } from '../world-state/index'
import type { PetState, WorldState } from '../world-state/types'
import type { ExecutionAI } from '../execution-ai/index'
import type { DecisionAI } from '../decision-ai/index'
import type { WorldEngine } from '../world-engine/index'

import { useLogg } from '@guiiai/logg'

/** AutonomousScheduler 构造选项 */
export interface AutonomousSchedulerOptions {
  /** 世界状态存储服务 */
  worldState: WorldStateService
  /** 世界引擎 */
  worldEngine: WorldEngine
  /** 执行 AI */
  executionAI: ExecutionAI
  /** 主 AI 决策器 */
  decisionAI: DecisionAI
  /** 对话状态查询（true 表示用户正在对话，暂停自主循环） */
  chatSendingProvider: () => boolean
  /** tick 间隔（毫秒），默认 5000 */
  tickIntervalMs?: number
}

/**
 * 自主行为调度器——驱动桌宠的自主行为循环。
 *
 * 用法：构造后调 start() 启动定时循环，stop() 停止。
 * 用户开始对话时调 pause()，结束后调 resume()。
 * 也可通过 chatSendingProvider 自动暂停。
 */
export class AutonomousScheduler {
  private readonly worldState: WorldStateService
  private readonly worldEngine: WorldEngine
  private readonly executionAI: ExecutionAI
  private readonly decisionAI: DecisionAI
  private readonly chatSendingProvider: () => boolean
  private readonly tickIntervalMs: number
  private readonly log = useLogg('main/autonomous-scheduler').useGlobalConfig()

  private timer?: ReturnType<typeof setInterval>
  private paused = false
  /** 防并发：上一个 tick 还在跑时跳过 */
  private ticking = false

  constructor(options: AutonomousSchedulerOptions) {
    this.worldState = options.worldState
    this.worldEngine = options.worldEngine
    this.executionAI = options.executionAI
    this.decisionAI = options.decisionAI
    this.chatSendingProvider = options.chatSendingProvider
    this.tickIntervalMs = options.tickIntervalMs ?? 5000
  }

  /** 启动自主行为循环 */
  start(): void {
    if (this.timer) {
      return
    }
    this.timer = setInterval(() => {
      void this.tick()
    }, this.tickIntervalMs)
    this.log.log('Autonomous scheduler started')
  }

  /** 停止自主行为循环 */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.log.log('Autonomous scheduler stopped')
  }

  /** 手动暂停（如编辑器打开时） */
  pause(): void {
    this.paused = true
  }

  /** 恢复（如编辑器关闭后） */
  resume(): void {
    this.paused = false
  }

  /**
   * 单次 tick——自主行为循环的核心逻辑。
   *
   * 流程：检查暂停 → 读世界状态 → 决策 → 执行推断 → 世界引擎执行
   * 任何环节出错都 catch 住，不影响下一个 tick。
   */
  async tick(): Promise<void> {
    // 防并发
    if (this.ticking) {
      return
    }
    this.ticking = true

    try {
      // 1. 检查暂停条件
      if (this.paused) {
        return
      }
      if (this.chatSendingProvider()) {
        return
      }

      // 2. 读世界状态（P2-T2：用 getCurrentWorldState 获取当前世界的完整状态）
      const state = this.worldState.getCurrentWorldState()
      // 桌宠正在活动中 → 跳过（等 WorldEngine 的活动结束定时器触发 finishActivity）
      if (state.pet.activity != null) {
        return
      }

      // P3-T1 时间感知 + 精力维护：空闲 tick 停留时间 +1，精力缓慢恢复
      this.worldState.updatePet({
        timeInWorld: (state.pet.timeInWorld ?? 0) + 1,
        energy: Math.min(100, (state.pet.energy ?? 80) + 2),
        mood: this.deriveMood(state.currentWorld, Math.min(100, (state.pet.energy ?? 80) + 2)),
      })

      // 2.4 自然再生（循环机制）：私有世界树木不足时自动补树，保证砍树后资源不枯竭
      if (state.currentWorld === 'private') {
        const treeCount = state.items.filter(i => i.name === '树木' || i.name === '树苗').length
        if (treeCount < 2) {
          // 优先把空地变成树
          const emptyLand = state.items.find(i => i.name === '空地')
          if (emptyLand) {
            this.worldState.updateCurrentWorldItem(emptyLand.id, {
              name: '树木',
              description: '一棵大树，可以用斧头砍伐获得木材',
              state: null,
            })
          }
          else {
            // 没有空地则在空位补一棵新树
            const occupied = new Set(state.items.map(i => `${i.x},${i.y}`))
            let plantX = 3
            let plantY = 4
            for (let cx = 3; cx <= 11; cx += 2) {
              if (!occupied.has(`${cx},4`)) { plantX = cx; plantY = 4; break }
            }
            this.worldState.addCurrentWorldItem({
              name: '树木',
              description: '一棵大树，可以用斧头砍伐获得木材',
              x: plantX,
              y: plantY,
              count: 1,
              state: null,
            })
          }
          this.worldState.addLog({
            time: new Date().toISOString(),
            world: 'private',
            action: '自然再生',
            detail: '空地上自然生长出一棵树',
            result: '树木+1',
          })
          void this.worldState.persist().catch(() => {})
          this.log.log('Tree naturally regenerated in private world')
          return
        }
      }

      // 2.5 世界切换决策（P2-T2）：根据状态决定是否切换世界
      const targetWorld = this.shouldSwitchWorld(state)
      if (targetWorld !== null) {
        const switched = this.worldState.switchWorld(targetWorld)
        if (switched) {
          // P3-T1：切换后重置时间感知，避免刚切换就又触发时间阈值
          this.worldState.updatePet({ timeInWorld: 0 })
          // 阶段三探索：从私有家园切回桌面时，携带一件产出「小礼物」给用户
          if (targetWorld === 'user') {
            this.worldState.carryItemToUserWorld()
          }
          this.log.withFields({ from: state.currentWorld, to: targetWorld }).log('World switched')
          this.worldState.addLog({
            time: new Date().toISOString(),
            world: targetWorld,
            action: '切换世界',
            detail: `从${state.currentWorld === 'user' ? '用户桌面' : '私有家园'}切换到${targetWorld === 'user' ? '用户桌面' : '私有家园'}`,
            result: '成功',
          })
          void this.worldState.persist().catch(() => {})
          // 切换后跳过本次 tick，等下个 tick 在新世界决策
          return
        }
      }

      // 2.6 自主解锁蓝图（P2-T6）：货币足够时自主解锁蓝图
      const unlockable = this.worldState.getUnlockableBlueprints()
      if (unlockable.length > 0) {
        // 解锁第一个可解锁的蓝图（优先级按 BLUEPRINTS 顺序）
        const target = unlockable[0]
        const result = this.worldState.unlockBlueprint(target.id)
        if (result.success) {
          this.log.withFields({ blueprint: target.name }).log('Blueprint auto-unlocked')
          void this.worldState.persist().catch(() => {})
          // 解锁后跳过本次 tick，等下个 tick 在新能力下决策
          return
        }
      }

      // 3. 主 AI 决策
      const summary = this.worldState.getWorldSummary()
      const command = await this.decisionAI.decide(summary)

      // idle 指令 → 不干活（P3-T5：在用户世界则执行一个原生小动作兜底，避免显得过空）
      if (command === 'idle') {
        if (state.currentWorld === 'user') {
          await this.runNativeActivity(state)
        }
        return
      }

      // 4. 执行 AI 推断
      const result = await this.executionAI.execute(command, state)

      // 5a. 拒绝 → 记日志，下个 tick 重新决策
      if (result.status === 'rejected') {
        this.worldState.addLog({
          time: new Date().toISOString(),
          world: state.currentWorld,
          action: '决策被拒',
          detail: `指令: ${command}`,
          result: result.reason,
        })
        void this.worldState.persist().catch(() => {})
        this.log.withFields({ command, reason: result.reason }).log('Decision rejected by execution AI')
        return
      }

      // 5b. 世界引擎应用执行计划
      const applyResult = await this.worldEngine.applyPlan(result)
      if (!applyResult.success) {
        this.log.warn(`Apply plan failed: ${applyResult.message}`)
      }
      else {
        // P3-T1：活动消耗精力，情绪随之变化
        const newEnergy = Math.max(0, (state.pet.energy ?? 80) - 15)
        this.worldState.updatePet({
          energy: newEnergy,
          mood: this.deriveMood(state.currentWorld, newEnergy),
        })
        this.log.withFields({ command, action: result.action }).log('Activity started')
      }
    }
    catch (error) {
      this.log.withError(error).warn('Tick failed')
    }
    finally {
      this.ticking = false
    }
  }

  /**
   * 用户世界原生小动作兜底（P3-T5）。
   *
   * 主 AI 决策为 idle 且桌宠在用户世界时，随机挑一件原生物品执行无消耗小动作
   * （观察/摆弄），避免用户世界显得过空、桌宠无事可做。
   * 若用户世界没有任何物品，则退化为「发呆」。
   */
  private async runNativeActivity(state: WorldState): Promise<void> {
    // P3-T5 接线修复：用户世界若被删空，先补充原生物品，保证不空、可恢复
    const ensured = this.worldState.ensureUserWorldContent()
    if (ensured) {
      // ensureUserWorldContent 已更新世界状态，重新读取，兜底小动作才有物品可观察
      state = this.worldState.getCurrentWorldState()
    }
    const candidor = state.items.filter(
      it => it.id.startsWith('u_native_'),
    )
    if (candidor.length > 0) {
      const item = candidor[Math.floor(Math.random() * candidor.length)]
      await this.worldEngine.startNativeActivity(`观察${item.name}`, item.id)
      this.log.withFields({ item: item.name }).log('Native activity started (user world)')
    }
    else {
      await this.worldEngine.startNativeActivity('发呆')
      this.log.log('Native activity started (loitering, user world empty)')
    }
  }

  /**
   * 由精力 + 世界推导情绪（P3-T1）。
   *
   * - 精力 >= 70 → energetic（精力充沛，想干活）
   * - 精力 >= 40 → content（平静）
   * - 精力 < 40 → tired（累了，想休息）
   */
  private deriveMood(_world: string, energy: number): PetState['mood'] {
    if (energy >= 70) return 'energetic'
    if (energy >= 40) return 'content'
    return 'tired'
  }

  /**
   * 世界切换决策（P3-T1 意图驱动，替代 P2-T2 的货币阈值）。
   *
   * 动机模型（不再用货币阈值，避免 currency 1-9 死循环）：
   * - 在用户桌面（陪用户）：
   *   - 若私有家园有「可建设目标」（可解锁蓝图）且精力充足 → 桌宠"想去家园忙活"
   *   - 若在用户桌面待太久（timeInWorld 超阈值）→ 桌宠"也想回自己家园看看"
   * - 在私有家园（忙活）：
   *   - 若精力低（累了）→ 桌宠"想回桌面休息、陪陪用户"
   *   - 若在家园忙太久了 → 桌宠"想出去透透气、看看用户"
   * - 其余情况不切换
   *
   * @returns 目标世界（'user' | 'private'）或 null（不切换）
   */
  private shouldSwitchWorld(state: WorldState): 'user' | 'private' | null {
    const { currentWorld, pet } = state
    const hasUnlockable = this.worldState.getUnlockableBlueprints().length > 0
    const privateHasContent = state.privateWorld.items.length > 0

    if (currentWorld === 'user') {
      // 动机1：家园有可解锁蓝图且精力充足 → 想回家建设
      if (hasUnlockable && pet.energy >= 50) {
        return 'private'
      }
      // 动机2：在用户桌面待太久（时间感知）→ 想回自己家园看看
      if (privateHasContent && pet.timeInWorld >= 8) {
        return 'private'
      }
      return null
    }

    // currentWorld === 'private'
    // 动机3：精力低（累了）→ 想回桌面休息、陪用户
    if (pet.energy <= 30) {
      return 'user'
    }
    // 动机4：在家园忙太久了 → 想出去透透气、看看用户
    if (pet.timeInWorld >= 12) {
      return 'user'
    }
    return null
  }
}
