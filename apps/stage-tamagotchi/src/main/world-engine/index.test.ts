import type { ExecutionPlan } from '../execution-ai/types'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Mock electron：WorldStateService 顶层 import { app } from 'electron'，需要 mock 掉
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/airi-test-userdata' },
}))

// Mock @guiiai/logg：测试环境未初始化全局日志配置，mock 成空操作避免噪声
vi.mock('@guiiai/logg', () => ({
  useLogg: () => ({
    useGlobalConfig: () => ({
      log: () => {},
      warn: () => {},
      error: () => {},
      withError: () => ({ error: () => {}, warn: () => {} }),
      withFields: () => ({ log: () => {}, warn: () => {} }),
    }),
  }),
}))

const { WorldStateService } = await import('../world-state/index')
const { WorldEngine } = await import('./index')

// ─── 测试夹具 ───────────────────────────────────────────────────────

/** 构造一个合法的执行计划 */
function makePlan(overrides: Partial<ExecutionPlan> = {}): ExecutionPlan {
  return {
    status: 'ok',
    action: '种地',
    consume: [{ itemId: 'item_002', name: '种子', count: 1 }],
    produce: [{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }],
    terrainChanges: [{ itemId: 'item_001', name: '农田', newState: '生长中' }],
    durationMs: 3000,
    currencyProduce: 0,
    ...overrides,
  }
}

/** 创建带农田+种子的世界状态服务 */
function createServiceWithFarm() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'world-engine-'))
  const service = new WorldStateService({ resolveFilePath: () => join(tmpDir, 'state.json'), resolvePrivateWorldPath: () => join(tmpDir, 'private-world.json') })
  service.addItem({ name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: null })
  service.addItem({ name: '种子', description: '种在农田里能长出作物', x: 6, y: 8, count: 5, state: null })
  return { service, tmpDir }
}

// ─── applyPlan 正常执行 ─────────────────────────────────────────────

describe('WorldEngine.applyPlan 正常执行', () => {
  let tmpDirs: string[]

  beforeEach(() => {
    tmpDirs = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('消耗+立即产出+地形变化+日志+设桌宠活动', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    // 立即产出（无 delayMs），农田变生长中，消耗种子x1
    const plan = makePlan({
      produce: [{ name: '作物', description: '长成的作物', count: 1 }],
    })

    const result = await engine.applyPlan(plan)

    // 返回成功
    expect(result.success).toBe(true)
    expect(result.delayedProduces).toEqual([])

    const state = service.getState()

    // 种子从 5 减到 4
    const seed = state.items.find(it => it.name === '种子')!
    expect(seed.count).toBe(4)

    // 农田状态变生长中
    const farm = state.items.find(it => it.name === '农田')!
    expect(farm.state).toBe('生长中')

    // 作物已产出，放在桌宠下方（默认桌宠 x:10, y:15 → 下方 y:16）
    const crop = state.items.find(it => it.name === '作物')!
    expect(crop).toBeDefined()
    expect(crop.count).toBe(1)
    expect(crop.x).toBe(4)
    expect(crop.y).toBe(9)
    expect(crop.state).toBeNull()

    // 桌宠进入活动状态
    expect(state.pet.activity).toBe('种地')

    // 日志已记录
    expect(state.log).toHaveLength(1)
    const log = state.log[0]!
    expect(log.action).toBe('种地')
    expect(log.world).toBe('user')
    expect(log.detail).toContain('种子')
    expect(log.detail).toContain('x1')
    expect(log.result).toContain('作物')
    expect(log.result).toContain('农田')
    expect(log.result).toContain('生长中')
  })

  it('空活动（无消耗无产出无地形变化）也合法', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'world-engine-'))
    tmpDirs.push(tmpDir)
    const service = new WorldStateService({ resolveFilePath: () => join(tmpDir, 'state.json'), resolvePrivateWorldPath: () => join(tmpDir, 'private-world.json') })
    const engine = new WorldEngine(service)

    const plan = makePlan({
      action: '发呆',
      consume: [],
      produce: [],
      terrainChanges: [],
      durationMs: 2000,
    })

    const result = await engine.applyPlan(plan)

    expect(result.success).toBe(true)
    expect(service.getState().pet.activity).toBe('发呆')
    expect(service.getState().items).toHaveLength(0)
    expect(service.getState().log).toHaveLength(1)
  })

  it('currencyProduce 累加到桌宠货币余额', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    // 初始货币为 0
    expect(service.getState().pet.currency).toBe(0)

    const plan = makePlan({
      action: '钓鱼',
      consume: [],
      produce: [{ name: '鱼', description: '钓上来的鱼', count: 1 }],
      terrainChanges: [],
      durationMs: 2000,
      currencyProduce: 7,
    })

    const result = await engine.applyPlan(plan)
    expect(result.success).toBe(true)

    // 货币累加
    const state = service.getState()
    expect(state.pet.currency).toBe(7)

    // 日志 result 包含货币产出
    expect(state.log[0]!.result).toContain('货币+7')
  })

  it('currencyProduce 为 0 时不改货币余额', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    // 先手动设一个非零余额
    service.updatePet({ currency: 100 })

    const plan = makePlan({
      action: '发呆',
      consume: [],
      produce: [],
      terrainChanges: [],
      durationMs: 1000,
      currencyProduce: 0,
    })

    const result = await engine.applyPlan(plan)
    expect(result.success).toBe(true)
    expect(service.getState().pet.currency).toBe(100)
  })
})

// ─── applyPlan 条件不足 ─────────────────────────────────────────────

describe('WorldEngine.applyPlan 条件不足', () => {
  let tmpDirs: string[]

  beforeEach(() => {
    tmpDirs = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('消耗的物品不存在时返回失败，不改任何状态', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      consume: [{ itemId: 'item_999', name: '不存在的物品', count: 1 }],
    })

    const result = await engine.applyPlan(plan)

    expect(result.success).toBe(false)
    expect(result.message).toContain('不存在')

    // 状态未被改动
    const state = service.getState()
    expect(state.items).toHaveLength(2)
    expect(state.pet.activity).toBeNull()
    expect(state.log).toHaveLength(0)
  })

  it('消耗数量超过实际拥有时返回失败', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      consume: [{ itemId: 'item_002', name: '种子', count: 999 }],
    })

    const result = await engine.applyPlan(plan)

    expect(result.success).toBe(false)
    expect(result.message).toContain('数量不足')

    // 种子数量未被扣减
    const state = service.getState()
    const seed = state.items.find(it => it.name === '种子')!
    expect(seed.count).toBe(5)
  })
})

// ─── count 减到 0 自动删除 ──────────────────────────────────────────

describe('WorldEngine count 减到 0 自动删除物品', () => {
  let tmpDirs: string[]

  beforeEach(() => {
    tmpDirs = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('消耗后 count 归 0 的物品自动从世界移除', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'world-engine-'))
    tmpDirs.push(tmpDir)
    const service = new WorldStateService({ resolveFilePath: () => join(tmpDir, 'state.json'), resolvePrivateWorldPath: () => join(tmpDir, 'private-world.json') })
    // 只放 1 颗种子
    service.addItem({ name: '种子', description: '种在农田里能长出作物', x: 6, y: 8, count: 1, state: null })
    const engine = new WorldEngine(service)

    const plan = makePlan({
      action: '播种',
      consume: [{ itemId: 'item_001', name: '种子', count: 1 }],
      produce: [{ name: '作物', description: '长成的作物', count: 1 }],
      terrainChanges: [],
    })

    const result = await engine.applyPlan(plan)

    expect(result.success).toBe(true)

    const state = service.getState()
    // 种子已被移除
    expect(state.items.find(it => it.name === '种子')).toBeUndefined()
    // 作物已产出
    expect(state.items.find(it => it.name === '作物')).toBeDefined()
  })
})

// ─── 延时产出 ───────────────────────────────────────────────────────

describe('WorldEngine 延时产出', () => {
  let tmpDirs: string[]

  beforeEach(() => {
    tmpDirs = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('延时产出在 setTimeout 到期后才出现在世界中', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      produce: [{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }],
    })

    const result = await engine.applyPlan(plan)

    expect(result.success).toBe(true)
    // delayedProduces 列表包含待产出项
    expect(result.delayedProduces).toHaveLength(1)
    expect(result.delayedProduces[0]!.name).toBe('作物')
    expect(result.delayedProduces[0]!.delayMs).toBe(5000)

    // 立即检查：作物尚未产出
    expect(service.getState().items.find(it => it.name === '作物')).toBeUndefined()

    // 推进 5000ms 后作物出现
    vi.advanceTimersByTime(5000)

    const crop = service.getState().items.find(it => it.name === '作物')!
    expect(crop).toBeDefined()
    expect(crop.count).toBe(1)
  })

  it('立即产出（delayMs 缺省）不进入 delayedProduces', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      produce: [{ name: '矿石', description: '挖出的矿石', count: 2 }],
    })

    const result = await engine.applyPlan(plan)

    expect(result.success).toBe(true)
    expect(result.delayedProduces).toEqual([])
    // 矿石立即出现
    const ore = service.getState().items.find(it => it.name === '矿石')!
    expect(ore.count).toBe(2)
  })

  it('延时产出的日志标注延时秒数', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      produce: [{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }],
    })

    await engine.applyPlan(plan)

    const log = service.getState().log[0]!
    expect(log.result).toContain('延时5s')
  })
})

// ─── 中断活动 ───────────────────────────────────────────────────────

describe('WorldEngine.interruptActivity', () => {
  let tmpDirs: string[]

  beforeEach(() => {
    tmpDirs = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('中断后取消所有未触发的延时产出', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      produce: [{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }],
    })

    await engine.applyPlan(plan)

    // 中断前作物还没产出
    expect(service.getState().items.find(it => it.name === '作物')).toBeUndefined()

    // 用户打断
    engine.interruptActivity()

    // 推进时间后作物仍然没有产出（延时被取消）
    vi.advanceTimersByTime(10000)
    expect(service.getState().items.find(it => it.name === '作物')).toBeUndefined()

    // 桌宠恢复空闲
    expect(service.getState().pet.activity).toBeNull()

    // 日志记录了中断
    const logs = service.getState().log
    const interruptLog = logs.find(l => l.action === '中断')!
    expect(interruptLog).toBeDefined()
    expect(interruptLog.detail).toContain('用户打断')
    expect(interruptLog.result).toContain('延时产出已取消')
  })

  it('没有进行中的活动时中断也不会出错', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'world-engine-'))
    tmpDirs.push(tmpDir)
    const service = new WorldStateService({ resolveFilePath: () => join(tmpDir, 'state.json'), resolvePrivateWorldPath: () => join(tmpDir, 'private-world.json') })
    const engine = new WorldEngine(service)

    expect(() => engine.interruptActivity()).not.toThrow()
  })
})

// ─── finishActivity ─────────────────────────────────────────────────

describe('WorldEngine.finishActivity', () => {
  let tmpDirs: string[]

  beforeEach(() => {
    tmpDirs = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('活动结束后桌宠恢复空闲', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      produce: [{ name: '作物', description: '长成的作物', count: 1 }],
    })
    await engine.applyPlan(plan)

    // 活动进行中
    expect(service.getState().pet.activity).toBe('种地')

    // 活动结束
    engine.finishActivity()

    expect(service.getState().pet.activity).toBeNull()
  })

  it('finishActivity 不影响已注册的延时产出', async () => {
    const { service, tmpDir } = createServiceWithFarm()
    tmpDirs.push(tmpDir)
    const engine = new WorldEngine(service)

    const plan = makePlan({
      produce: [{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }],
    })
    await engine.applyPlan(plan)

    // 活动结束（durationMs 到期），但延时产出仍在等待
    engine.finishActivity()
    expect(service.getState().pet.activity).toBeNull()

    // 延时产出仍然会触发
    vi.advanceTimersByTime(5000)
    expect(service.getState().items.find(it => it.name === '作物')).toBeDefined()
  })
})
