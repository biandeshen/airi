import type { WorldState } from '../world-state/types'
import type { ExecutionPlan, ExecutionResult } from '../execution-ai/types'
import type { ApplyResult } from '../world-engine/types'

import { describe, expect, it, vi } from 'vitest'

import { AutonomousScheduler } from './index'

// ─── Mock 工厂 ─────────────────────────────────────────────────────

function createMockWorldState(overrides?: Partial<WorldState>) {
  const state: WorldState = {
    currentWorld: 'user',
    pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 0, mood: 'content', energy: 80, timeInWorld: 0 },
    items: [],
    privateWorld: { items: [], initialResources: true, unlockedBlueprints: [] },
    log: [],
    userInitialResources: true,
    ...overrides,
  }
  return {
    getState: vi.fn(() => state),
    getCurrentWorldState: vi.fn(() => state),
    getWorldSummary: vi.fn(() => '当前世界: user\n物品列表: 空'),
    switchWorld: vi.fn(() => false),
    getUnlockableBlueprints: vi.fn(() => [] as any[]),
    updatePet: vi.fn(),
    addLog: vi.fn(),
    persist: vi.fn(() => Promise.resolve()),
    ensureUserWorldContent: vi.fn(() => false),
    carryItemToUserWorld: vi.fn(() => false),
    // 内部 state 可被测试修改
    _setState: (s: Partial<WorldState>) => { Object.assign(state, s) },
  }
}

function createMockDecisionAI() {
  return {
    decide: vi.fn(() => Promise.resolve('idle')),
  }
}

function createMockExecutionAI() {
  return {
    execute: vi.fn((): Promise<ExecutionResult> => Promise.resolve({ status: 'rejected', reason: 'mock' })),
  }
}

function createMockWorldEngine() {
  return {
    applyPlan: vi.fn(() => Promise.resolve({ success: true, message: 'ok', delayedProduces: [] } as ApplyResult)),
    finishActivity: vi.fn(),
    interruptActivity: vi.fn(),
    startNativeActivity: vi.fn(() => Promise.resolve()),
  }
}

function createPlan(action: string): ExecutionPlan {
  return {
    status: 'ok',
    action,
    consume: [],
    produce: [],
    terrainChanges: [],
    durationMs: 3000,
    currencyProduce: 0,
  }
}

function createScheduler(overrides?: {
  worldState?: ReturnType<typeof createMockWorldState>
  decisionAI?: ReturnType<typeof createMockDecisionAI>
  executionAI?: ReturnType<typeof createMockExecutionAI>
  worldEngine?: ReturnType<typeof createMockWorldEngine>
  chatSending?: boolean
  tickIntervalMs?: number
}) {
  const worldState = overrides?.worldState ?? createMockWorldState()
  const decisionAI = overrides?.decisionAI ?? createMockDecisionAI()
  const executionAI = overrides?.executionAI ?? createMockExecutionAI()
  const worldEngine = overrides?.worldEngine ?? createMockWorldEngine()
  const chatSending = overrides?.chatSending ?? false

  return {
    worldState,
    decisionAI,
    executionAI,
    worldEngine,
    scheduler: new AutonomousScheduler({
      worldState: worldState as any,
      worldEngine: worldEngine as any,
      executionAI: executionAI as any,
      decisionAI: decisionAI as any,
      chatSendingProvider: () => chatSending,
      tickIntervalMs: overrides?.tickIntervalMs ?? 100,
    }),
  }
}

// ─── P3-T5 用户世界原生小动作 ─────────────────────────────────────

describe('AutonomousScheduler tick - 原生小动作（P3-T5）', () => {
  it('idle 且在用户世界时，对随机原生物品执行原生小动作', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({
      currentWorld: 'user',
      items: [{ id: 'u_native_001', name: '小盆栽', description: '绿植', x: 4, y: 6, count: 1, state: null }],
    })
    const { scheduler, worldEngine } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldEngine.startNativeActivity).toHaveBeenCalledTimes(1)
    expect(worldEngine.startNativeActivity).toHaveBeenCalledWith('观察小盆栽', 'u_native_001')
  })

  it('idle 且在用户世界但无原生物品时，退化为发呆', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({
      currentWorld: 'user',
      items: [{ id: 'x_001', name: '书本', description: '一本闲书', x: 2, y: 3, count: 1, state: null }],
    })
    const { scheduler, worldEngine } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldEngine.startNativeActivity).toHaveBeenCalledTimes(1)
    expect(worldEngine.startNativeActivity).toHaveBeenCalledWith('发呆')
  })

  it('idle 但在私有世界时不触发原生小动作', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({ currentWorld: 'private', items: [] })
    const { scheduler, worldEngine } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldEngine.startNativeActivity).not.toHaveBeenCalled()
  })

  it('idle 且在用户世界但世界为空时，先调用 ensureUserWorldContent 补充原生物品', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({ currentWorld: 'user', items: [] })
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.ensureUserWorldContent).toHaveBeenCalledTimes(1)
  })
})

// ─── 暂停条件测试 ──────────────────────────────────────────────────

describe('AutonomousScheduler tick - 暂停条件', () => {
  it('paused 时跳过', async () => {
    const { scheduler, decisionAI } = createScheduler()
    scheduler.pause()
    await scheduler.tick()
    expect(decisionAI.decide).not.toHaveBeenCalled()
  })

  it('chatSending=true 时跳过', async () => {
    const { scheduler, decisionAI } = createScheduler({ chatSending: true })
    await scheduler.tick()
    expect(decisionAI.decide).not.toHaveBeenCalled()
  })

  it('pet.activity 不为 null 时跳过', async () => {
    const worldState = createMockWorldState({
      pet: { x: 10, y: 15, facing: 'down', activity: '种地', currency: 0, mood: 'content', energy: 80, timeInWorld: 0 },
    })
    const { scheduler, decisionAI } = createScheduler({ worldState })
    await scheduler.tick()
    expect(decisionAI.decide).not.toHaveBeenCalled()
  })
})

// ─── 决策流程测试 ──────────────────────────────────────────────────

describe('AutonomousScheduler tick - 决策流程', () => {
  it('decide 返回 idle 时跳过执行', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const { scheduler, executionAI } = createScheduler({ decisionAI })
    await scheduler.tick()
    expect(executionAI.execute).not.toHaveBeenCalled()
  })

  it('正常流程：决策 → 执行 → 应用计划', async () => {
    const plan = createPlan('种地')
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('种地')
    const executionAI = createMockExecutionAI()
    executionAI.execute.mockResolvedValue(plan)
    const { scheduler, worldEngine, worldState } = createScheduler({ decisionAI, executionAI })

    await scheduler.tick()

    expect(decisionAI.decide).toHaveBeenCalledWith('当前世界: user\n物品列表: 空')
    expect(executionAI.execute).toHaveBeenCalledWith('种地', expect.anything())
    expect(worldEngine.applyPlan).toHaveBeenCalledWith(plan)
    expect(worldState.addLog).not.toHaveBeenCalled()
  })

  it('执行 AI 拒绝时记日志并持久化', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('钓鱼')
    const executionAI = createMockExecutionAI()
    executionAI.execute.mockResolvedValue({ status: 'rejected', reason: '没有鱼塘' })
    const { scheduler, worldState, worldEngine } = createScheduler({ decisionAI, executionAI })

    await scheduler.tick()

    expect(worldEngine.applyPlan).not.toHaveBeenCalled()
    expect(worldState.addLog).toHaveBeenCalledWith(expect.objectContaining({
      action: '决策被拒',
      detail: '指令: 钓鱼',
      result: '没有鱼塘',
    }))
    expect(worldState.persist).toHaveBeenCalled()
  })

  it('applyPlan 失败时不抛错', async () => {
    const plan = createPlan('种地')
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('种地')
    const executionAI = createMockExecutionAI()
    executionAI.execute.mockResolvedValue(plan)
    const worldEngine = createMockWorldEngine()
    worldEngine.applyPlan.mockResolvedValue({ success: false, message: '物品不存在', delayedProduces: [] })
    const { scheduler } = createScheduler({ decisionAI, executionAI, worldEngine })

    await expect(scheduler.tick()).resolves.not.toThrow()
  })
})

// ─── 异常处理测试 ──────────────────────────────────────────────────

describe('AutonomousScheduler tick - 异常处理', () => {
  it('decide 抛错时 tick 不抛错', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockRejectedValue(new Error('LLM 炸了'))
    const { scheduler } = createScheduler({ decisionAI })
    await expect(scheduler.tick()).resolves.not.toThrow()
  })

  it('execute 抛错时 tick 不抛错', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('种地')
    const executionAI = createMockExecutionAI()
    executionAI.execute.mockRejectedValue(new Error('LLM 炸了'))
    const { scheduler } = createScheduler({ decisionAI, executionAI })
    await expect(scheduler.tick()).resolves.not.toThrow()
  })

  it('applyPlan 抛错时 tick 不抛错', async () => {
    const plan = createPlan('种地')
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('种地')
    const executionAI = createMockExecutionAI()
    executionAI.execute.mockResolvedValue(plan)
    const worldEngine = createMockWorldEngine()
    worldEngine.applyPlan.mockRejectedValue(new Error('世界引擎炸了'))
    const { scheduler } = createScheduler({ decisionAI, executionAI, worldEngine })
    await expect(scheduler.tick()).resolves.not.toThrow()
  })
})

// ─── 防并发测试 ────────────────────────────────────────────────────

describe('AutonomousScheduler tick - 防并发', () => {
  it('上一个 tick 未完成时跳过新 tick', async () => {
    const decisionAI = createMockDecisionAI()
    // 用一个未完成的 Promise 模拟耗时 LLM 调用
    let resolveDecide: (val: string) => void
    decisionAI.decide.mockReturnValue(new Promise<string>((resolve) => {
      resolveDecide = resolve
    }))
    const { scheduler, executionAI } = createScheduler({ decisionAI })

    // 启动第一个 tick（未完成）
    const tick1 = scheduler.tick()
    // 启动第二个 tick（应被跳过）
    await scheduler.tick()
    expect(executionAI.execute).not.toHaveBeenCalled()

    // 完成第一个 tick
    resolveDecide!('idle')
    await tick1
  })
})

// ─── start/stop 测试 ──────────────────────────────────────────────

describe('AutonomousScheduler start/stop', () => {
  it('start 后 stop 能正常停止', () => {
    const { scheduler } = createScheduler({ tickIntervalMs: 1000 })
    scheduler.start()
    scheduler.stop()
    // 不报错即可
  })

  it('重复 start 不会创建多个定时器', () => {
    const { scheduler } = createScheduler({ tickIntervalMs: 1000 })
    scheduler.start()
    scheduler.start()
    scheduler.stop()
  })

  it('resume 后能恢复 tick', async () => {
    const { scheduler, decisionAI } = createScheduler()
    scheduler.pause()
    await scheduler.tick()
    expect(decisionAI.decide).not.toHaveBeenCalled()

    scheduler.resume()
    await scheduler.tick()
    expect(decisionAI.decide).toHaveBeenCalled()
  })
})

// ─── P3-T1 世界切换（意图驱动）测试 ─────────────────────────────────

describe('AutonomousScheduler 世界切换（P3-T1 意图驱动）', () => {
  const blueprint = { id: 'b_house', name: '小屋', description: '一座小木屋', cost: 15 }

  it('用户世界 + 有可解锁蓝图 + 精力充足 → 想回家建设（切到 private）', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({ currentWorld: 'user', items: [] })
    worldState.getUnlockableBlueprints.mockReturnValue([blueprint])
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.switchWorld).toHaveBeenCalledWith('private')
  })

  it('用户世界 + 无蓝图但私有世界有内容 + 待太久(timeInWorld>=8) → 想回家园看看', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({
      currentWorld: 'user',
      items: [],
      privateWorld: { items: [{ id: 'p_001', name: '树木', description: '一棵树', x: 1, y: 1, count: 2, state: null }], initialResources: false, unlockedBlueprints: [] },
      pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 5, mood: 'content', energy: 80, timeInWorld: 8 },
    })
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.switchWorld).toHaveBeenCalledWith('private')
  })

  it('私有世界 + 精力低(<=30) → 想回桌面休息（切到 user）', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({
      currentWorld: 'private',
      items: [
        { id: 'p_t1', name: '树木', description: '一棵大树', x: 1, y: 1, count: 2, state: null },
        { id: 'p_t2', name: '树木', description: '一棵大树', x: 3, y: 1, count: 2, state: null },
      ],
    })
    worldState.getCurrentWorldState.mockReturnValue({
      ...worldState.getState(),
      currentWorld: 'private',
      pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 5, mood: 'tired', energy: 20, timeInWorld: 3 },
    })
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.switchWorld).toHaveBeenCalledWith('user')
  })

  it('私有世界 + 精力充足但忙太久(timeInWorld>=12) → 想出去透气（切到 user）', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({
      currentWorld: 'private',
      items: [
        { id: 'p_t1', name: '树木', description: '一棵大树', x: 1, y: 1, count: 2, state: null },
        { id: 'p_t2', name: '树木', description: '一棵大树', x: 3, y: 1, count: 2, state: null },
      ],
    })
    worldState.getCurrentWorldState.mockReturnValue({
      ...worldState.getState(),
      currentWorld: 'private',
      pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 5, mood: 'content', energy: 80, timeInWorld: 12 },
    })
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.switchWorld).toHaveBeenCalledWith('user')
  })

  it('无任何切换动机 → 不切换世界', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({ currentWorld: 'user', items: [] })
    // 无蓝图、私有世界无内容、timeInWorld 不足
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.switchWorld).not.toHaveBeenCalled()
  })

  it('私有世界 + 精力低(<=30) 切回 user 成功后，携带一件产出回用户世界', async () => {
    const decisionAI = createMockDecisionAI()
    decisionAI.decide.mockResolvedValue('idle')
    const worldState = createMockWorldState({
      currentWorld: 'private',
      items: [
        { id: 'p_t1', name: '树木', description: '一棵大树', x: 1, y: 1, count: 2, state: null },
        { id: 'p_t2', name: '树木', description: '一棵大树', x: 3, y: 1, count: 2, state: null },
      ],
    })
    worldState.getCurrentWorldState.mockReturnValue({
      ...worldState.getState(),
      currentWorld: 'private',
      pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 5, mood: 'tired', energy: 20, timeInWorld: 3 },
    })
    // switchWorld 默认返回 false，需设为 true 才能进入 if (switched) 分支
    worldState.switchWorld.mockReturnValue(true)
    const { scheduler } = createScheduler({ decisionAI, worldState })
    await scheduler.tick()
    expect(worldState.switchWorld).toHaveBeenCalledWith('user')
    expect(worldState.carryItemToUserWorld).toHaveBeenCalled()
  })
})