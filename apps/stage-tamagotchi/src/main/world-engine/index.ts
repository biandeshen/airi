// 世界引擎（world-engine）
//
// 设计要点（依据 MASTER-PLAN §2.6 / §2.2 双 AI 分层架构）：
// - 世界引擎拿到执行 AI 返回的 ExecutionPlan 后，应用计划 → 改数据 → 记日志 → 处理延时产出
// - 世界引擎不能做计划以外的事，只负责忠实地执行计划
// - 纯逻辑设计（与 WorldStateService / ExecutionAI 一致），不依赖 Electron，便于单测
//
// 职责边界：
// - 校验消耗物品是否存在且数量够 → 不够直接返回失败，不改任何状态
// - 扣减消耗（count 归 0 自动删除物品）
// - 改地形状态
// - 立即产出 + 延时产出（setTimeout 注册）
// - 设桌宠活动状态
// - 记行为日志
// - 持久化

import type { WorldStateService } from '../world-state/index'
import type { ExecutionPlan } from '../execution-ai/types'
import type { ApplyResult, DelayedProduce } from './types'

/**
 * 世界引擎——应用执行计划，驱动世界状态变更。
 *
 * 用法：传入 WorldStateService 构造，调用 applyPlan(plan) 应用计划。
 * durationMs 到期后调 finishActivity() 让桌宠恢复空闲。
 * 用户打断时调 interruptActivity() 取消所有未触发的延时产出。
 */
export class WorldEngine {
  private readonly worldState: WorldStateService
  /** 待触发的延时产出定时器，interruptActivity 时全部取消 */
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>()
  /** 活动结束定时器，durationMs 到期后让桌宠恢复空闲 */
  private activityTimer?: ReturnType<typeof setTimeout>

  constructor(worldState: WorldStateService) {
    this.worldState = worldState
  }

  /**
   * 应用执行计划——核心方法。
   *
   * 流程：校验 → 扣减消耗 → 改地形 → 产出 → 设桌宠状态 → 记日志 → 持久化 → 返回结果
   *
   * @param plan 执行 AI 返回的执行计划
   * @returns 应用结果（成功 / 失败 + 待产出列表）
   */
  async applyPlan(plan: ExecutionPlan): Promise<ApplyResult> {
    const state = this.worldState.getCurrentWorldState()

    // 1. 校验：检查 consume 的物品是否存在且数量够
    for (const entry of plan.consume) {
      const item = state.items.find(it => it.id === entry.itemId)
      if (!item) {
        return { success: false, message: `消耗的物品不存在: ${entry.itemId} (${entry.name})`, delayedProduces: [] }
      }
      if (item.count < entry.count) {
        return { success: false, message: `物品数量不足: ${entry.name} 需要 ${entry.count} 个，实际只有 ${item.count} 个`, delayedProduces: [] }
      }
    }

    // 记录桌宠位置，产出物品放在桌宠下方
    let petX = state.pet.x
    let petY = state.pet.y

    // 1.5 移动桌宠到目标物品旁边（P1-T16）
    // 从 consume / terrainChanges 中找第一个被操作物品，桌宠移动到它左侧
    const targetItem = state.items.find(it =>
      plan.consume.some(c => c.itemId === it.id)
      || plan.terrainChanges.some(t => t.itemId === it.id),
    )
    if (targetItem) {
      petX = targetItem.x - 1
      petY = targetItem.y
      this.worldState.updatePet({ x: petX, y: petY, facing: 'right' })
    }

    // 2. 扣减消耗：count 减到 0 则删除物品
    for (const entry of plan.consume) {
      const item = state.items.find(it => it.id === entry.itemId)!
      const newCount = item.count - entry.count
      if (newCount <= 0) {
        this.worldState.removeCurrentWorldItem(entry.itemId)
      }
      else {
        this.worldState.updateCurrentWorldItem(entry.itemId, { count: newCount })
      }
    }

    // 3. 改地形
    for (const entry of plan.terrainChanges) {
      this.worldState.updateCurrentWorldItem(entry.itemId, { state: entry.newState })
    }

    // 4 & 5. 产出：立即产出直接 addItem，延时产出用 setTimeout 注册
    const delayedProduces: DelayedProduce[] = []
    for (const entry of plan.produce) {
      if (!entry.delayMs || entry.delayMs <= 0) {
        // 立即产出，放在桌宠下方
        this.worldState.addCurrentWorldItem({
          name: entry.name,
          description: entry.description,
          x: petX,
          y: petY + 1,
          count: entry.count,
          state: null,
        })
      }
      else {
        // 延时产出，注册 setTimeout
        delayedProduces.push({
          name: entry.name,
          description: entry.description,
          count: entry.count,
          delayMs: entry.delayMs,
        })
        const handle = setTimeout(() => {
          this.pendingTimers.delete(handle)
          this.worldState.addCurrentWorldItem({
            name: entry.name,
            description: entry.description,
            x: petX,
            y: petY + 1,
            count: entry.count,
            state: null,
          })
        }, entry.delayMs)
        this.pendingTimers.add(handle)
      }
    }

    // 6. 累加货币产出（P1-T7）+ 设桌宠状态
    if (plan.currencyProduce > 0) {
      const currentCurrency = this.worldState.getState().pet.currency
      this.worldState.updatePet({ currency: currentCurrency + plan.currencyProduce })
    }
    this.worldState.updatePet({ activity: plan.action })

    // 7. 记日志
    const detail = buildDetail(plan)
    const result = buildResult(plan)
    this.worldState.addLog({
      time: new Date().toISOString(),
      world: state.currentWorld,
      action: plan.action,
      detail,
      result,
    })

    // 8. 持久化
    await this.worldState.persist()

    // 9. 注册活动结束定时器——durationMs 到期后让桌宠恢复空闲
    this.activityTimer = setTimeout(() => {
      this.activityTimer = undefined
      this.finishActivity()
    }, plan.durationMs)

    // 10. 返回
    return {
      success: true,
      message: `${detail}，${result}`,
      delayedProduces,
    }
  }

  /**
   * 活动结束（durationMs 到期后调用）。
   *
   * 桌宠恢复空闲，不影响已注册的延时产出。
   */
  finishActivity(): void {
    if (this.activityTimer) {
      clearTimeout(this.activityTimer)
      this.activityTimer = undefined
    }
    this.worldState.updatePet({ activity: null })
    // fire-and-forget：返回类型为 void，persist 异步执行，catch 防止未处理 rejection
    void this.worldState.persist().catch(() => {})
  }

  /**
   * 启动一个原生小动作（P3-T5）。
   *
   * 主 AI 决策为 idle 时，桌宠在用户世界执行一个无消耗产出的原生小动作
   * （观察/摆弄某物品、发呆等），避免在用户世界显得过空。
   * 与 applyPlan 不同，本方法不消耗、不产出、不改货币、不改地形，
   * 只设置活动状态、可选的桌宠移动、记日志，并复用活动定时器驱动活动结束。
   *
   * @param action 小动作描述，如「观察小盆栽」
   * @param targetItemId 可选，目标物品 id（存在则桌宠移动到其旁边）
   * @param durationMs 小动作时长（毫秒），默认 5 秒
   */
  async startNativeActivity(action: string, targetItemId?: string, durationMs = 5000): Promise<void> {
    const state = this.worldState.getCurrentWorldState()

    // 移动桌宠到目标物品旁边（P1-T16 同款逻辑）
    if (targetItemId) {
      const target = state.items.find(it => it.id === targetItemId)
      if (target) {
        this.worldState.updatePet({ x: target.x - 1, y: target.y, facing: 'right' })
      }
    }

    // 设置活动状态
    this.worldState.updatePet({ activity: action })

    // 记日志
    this.worldState.addLog({
      time: new Date().toISOString(),
      world: state.currentWorld,
      action,
      detail: '原生小动作',
      result: '完成',
    })

    // 持久化
    await this.worldState.persist()

    // 注册活动结束定时器——复用 finishActivity 恢复空闲
    this.activityTimer = setTimeout(() => {
      this.activityTimer = undefined
      this.finishActivity()
    }, durationMs)
  }

  /**
   * 中断当前活动（用户说话时调用）。
   *
   * 取消所有未触发的延时产出，桌宠恢复空闲，记中断日志。
   */
  interruptActivity(): void {
    // 0. 取消活动结束定时器
    if (this.activityTimer) {
      clearTimeout(this.activityTimer)
      this.activityTimer = undefined
    }

    // 1. 取消所有未触发的 setTimeout
    for (const handle of this.pendingTimers) {
      clearTimeout(handle)
    }
    this.pendingTimers.clear()

    // 2. 桌宠恢复空闲
    this.worldState.updatePet({ activity: null })

    // 3. 记日志
    this.worldState.addLog({
      time: new Date().toISOString(),
      world: this.worldState.getState().currentWorld,
      action: '中断',
      detail: '用户打断',
      result: '延时产出已取消',
    })

    // 4. 持久化
    void this.worldState.persist().catch(() => {})
  }
}

// ─── 日志格式构建 ───────────────────────────────────────────────────

/**
 * 构建日志 detail 字段：消耗摘要。
 *
 * 示例：「消耗种子x1」或「消耗种子x1, 水x2」，无消耗时「无消耗」。
 */
function buildDetail(plan: ExecutionPlan): string {
  if (plan.consume.length === 0) {
    return '无消耗'
  }
  return `消耗${plan.consume.map(c => `${c.name}x${c.count}`).join(', ')}`
}

/**
 * 构建日志 result 字段：产出 + 地形变化摘要。
 *
 * 示例：「产出作物x1（延时5s）, 农田→生长中」
 * 立即产出不标注延时；延时产出标注「（延时Ns）」。
 */
function buildResult(plan: ExecutionPlan): string {
  const parts: string[] = []

  for (const p of plan.produce) {
    const delaySuffix = p.delayMs && p.delayMs > 0 ? `（延时${p.delayMs / 1000}s）` : ''
    parts.push(`产出${p.name}x${p.count}${delaySuffix}`)
  }

  for (const t of plan.terrainChanges) {
    parts.push(`${t.name}→${t.newState}`)
  }

  if (plan.currencyProduce > 0) {
    parts.push(`货币+${plan.currencyProduce}`)
  }

  if (parts.length === 0) {
    return '无变化'
  }
  return parts.join(', ')
}
