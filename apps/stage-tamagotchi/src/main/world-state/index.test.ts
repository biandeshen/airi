import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Mock electron：WorldStateService 本身不依赖 electron，但 index.ts 顶层
// import { app } from 'electron'（setupWorldStateService 用），需要 mock 掉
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

const { WorldStateService, createDefaultWorldState } = await import('./index')

describe('WorldStateService', () => {
  let tmpDir: string
  let statePath: string
  let privatePath: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'world-state-'))
    statePath = join(tmpDir, 'state.json')
    privatePath = join(tmpDir, 'private-world.json')
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('初始状态为默认世界状态', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    const state = service.getState()
    expect(state.currentWorld).toBe('user')
    expect(state.items).toEqual([])
    expect(state.pet.currency).toBe(0)
    expect(state.pet.facing).toBe('down')
  })

  it('addItem 添加物品并自动生成递增 id，同时通知订阅者', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    const listener = vi.fn()
    service.subscribe(listener)

    const item = service.addItem({ name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: null })

    expect(item.id).toBe('item_001')
    expect(service.getState().items).toHaveLength(1)
    expect(service.getState().items[0]!.name).toBe('农田')
    expect(listener).toHaveBeenCalledTimes(1)
    // 广播的是快照
    expect(listener.mock.calls[0]![0].items).toHaveLength(1)
  })

  it('连续添加物品 id 递增', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    const a = service.addItem({ name: 'a', description: '', x: 0, y: 0, count: 1, state: null })
    const b = service.addItem({ name: 'b', description: '', x: 0, y: 0, count: 1, state: null })
    const c = service.addItem({ name: 'c', description: '', x: 0, y: 0, count: 1, state: null })

    expect(a.id).toBe('item_001')
    expect(b.id).toBe('item_002')
    expect(c.id).toBe('item_003')
  })

  it('removeItem 删除已存在物品返回 true，删除不存在返回 false', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    service.addItem({ name: '种子', description: '种在农田里能长出作物', x: 1, y: 1, count: 5, state: null })

    expect(service.removeItem('item_001')).toBe(true)
    expect(service.getState().items).toHaveLength(0)
    expect(service.removeItem('item_001')).toBe(false)
  })

  it('updateItem 更新字段并保留 id，不存在返回 null', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    service.addItem({ name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: null })

    const updated = service.updateItem('item_001', { state: '生长中', count: 2 })
    expect(updated).not.toBeNull()
    expect(updated!.state).toBe('生长中')
    expect(updated!.count).toBe(2)
    expect(updated!.id).toBe('item_001') // id 不可被覆盖
    expect(updated!.name).toBe('农田') // 未改字段保留

    expect(service.updateItem('missing', { count: 9 })).toBeNull()
  })

  it('updatePet 合并变更，未改字段保留', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    const pet = service.updatePet({ x: 20, activity: '种地' })

    expect(pet.x).toBe(20)
    expect(pet.activity).toBe('种地')
    expect(pet.y).toBe(15) // 默认值未改
    expect(pet.currency).toBe(0)
  })

  it('getWorldSummary 生成给 AI 用的可读摘要', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    service.addItem({ name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: null })
    service.addItem({ name: '种子', description: '种在农田里能长出作物', x: 6, y: 8, count: 5, state: null })

    const summary = service.getWorldSummary()
    expect(summary).toContain('农田')
    expect(summary).toContain('可以种东西的地')
    expect(summary).toContain('种子')
    expect(summary).toContain('x5')
    expect(summary).toContain('货币')
  })

  it('persist 持久化后 load 能恢复完整状态', async () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    service.addItem({ name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: null })
    service.updatePet({ currency: 10 })
    await service.persist()

    expect(existsSync(statePath)).toBe(true)

    // 用新服务实例从同一文件加载
    const service2 = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    await service2.load()

    expect(service2.getState().items).toHaveLength(1)
    expect(service2.getState().items[0]!.name).toBe('农田')
    expect(service2.getState().pet.currency).toBe(10)
    // 加载后 id 继续递增
    const next = service2.addItem({ name: '种子', description: '', x: 0, y: 0, count: 1, state: null })
    expect(next.id).toBe('item_002')
  })

  it('load 文件不存在时回退到默认状态', async () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    await service.load()
    const state = service.getState()
    // 用户世界回退到默认状态
    expect(state.currentWorld).toBe('user')
    // P3-T5：首次加载自动生成用户世界原生物品，避免过空
    expect(state.items).toHaveLength(3)
    expect(state.items[0]!.id).toBe('u_native_001')
    expect(state.pet).toEqual(createDefaultWorldState().pet)
    expect(state.log).toEqual([])
    // 私有世界首次进入生成初始资源（P2-T1）
    expect(state.privateWorld.initialResources).toBe(false)
    expect(state.privateWorld.items.length).toBeGreaterThan(0)
    expect(state.privateWorld.unlockedBlueprints).toEqual([])
  })

  it('load 文件损坏时回退到默认状态并备份原文件', async () => {
    writeFileSync(statePath, '{ not valid json', 'utf-8')
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    await service.load()

    // P3-T5：首次加载回退默认状态时同样生成原生物品
    expect(service.getState().items).toHaveLength(3)
    expect(service.getState().items[0]!.id).toBe('u_native_001')
    // 坏文件被备份
    expect(existsSync(`${statePath}.bak`)).toBe(true)
  })

  it('getState 返回深拷贝，外部修改不影响内部状态', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    service.addItem({ name: '农田', description: '...', x: 1, y: 1, count: 1, state: null })

    const state = service.getState()
    state.items[0]!.name = 'TAMPERED'
    state.items.push({ id: 'hack', name: 'x', description: 'x', x: 0, y: 0, count: 1, state: null })

    expect(service.getState().items[0]!.name).toBe('农田')
    expect(service.getState().items).toHaveLength(1)
  })

  it('subscribe 返回的取消订阅函数能停止接收变更', () => {
    const service = new WorldStateService({ resolveFilePath: () => statePath, resolvePrivateWorldPath: () => privatePath })
    const listener = vi.fn()
    const unsubscribe = service.subscribe(listener)

    service.addItem({ name: 'a', description: '', x: 0, y: 0, count: 1, state: null })
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    service.addItem({ name: 'b', description: '', x: 0, y: 0, count: 1, state: null })
    expect(listener).toHaveBeenCalledTimes(1) // 取消后不再收到
  })
})
