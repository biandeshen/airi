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

      // 2. 读世界状态
      const state = this.worldState.getState()
      // 桌宠正在活动中 → 跳过（等 WorldEngine 的活动结束定时器触发 finishActivity）
      if (state.pet.activity != null) {
        return
      }

      // 3. 主 AI 决策
      const summary = this.worldState.getWorldSummary()
      const command = await this.decisionAI.decide(summary)

      // idle 指令 → 不干活
      if (command === 'idle') {
        return
      }

      // 4. 执行 AI 推断
      const result = await this.executionAI.execute(command, state)

      // 5a. 拒绝 → 记日志，下个 tick 重新决策
      if (result.status === 'rejected') {
        this.worldState.addLog({
          time: new Date().toISOString(),
          world: 'user',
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
}
