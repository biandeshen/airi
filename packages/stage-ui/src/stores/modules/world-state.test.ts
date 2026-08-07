import type { WorldState } from './world-state'

import { describe, expect, it } from 'vitest'

import { buildWorldSummary } from './world-state'

describe('buildWorldSummary', () => {
  it('空物品列表标注为空，活动为 null 时显示无', () => {
    const state: WorldState = {
      currentWorld: 'user',
      pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 0 },
      items: [],
      privateWorld: { items: [], initialResources: true },
      log: [],
    }
    const summary = buildWorldSummary(state)
    expect(summary).toContain('当前世界: user')
    expect(summary).toContain('当前活动: 无')
    expect(summary).toContain('货币: 0')
    expect(summary).toContain('物品列表: 空')
  })

  it('有物品时列出每个物品的 id/名字/位置/数量/状态/描述', () => {
    const state: WorldState = {
      currentWorld: 'user',
      pet: { x: 10, y: 15, facing: 'down', activity: '种地', currency: 5 },
      items: [
        { id: 'item_001', name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: '生长中' },
        { id: 'item_002', name: '种子', description: '种在农田里能长出作物', x: 6, y: 8, count: 5, state: null },
      ],
      privateWorld: { items: [], initialResources: true },
      log: [],
    }
    const summary = buildWorldSummary(state)
    expect(summary).toContain('当前活动: 种地')
    expect(summary).toContain('货币: 5')
    expect(summary).toContain('item_001')
    expect(summary).toContain('农田')
    expect(summary).toContain('生长中')
    expect(summary).toContain('item_002')
    expect(summary).toContain('种子')
    expect(summary).toContain('数量: 5')
    expect(summary).toContain('种在农田里能长出作物')
    // state 为 null 的物品状态显示为「无」
    expect(summary).toContain('状态: 无')
  })
})
