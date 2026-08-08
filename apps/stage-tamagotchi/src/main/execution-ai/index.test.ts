import type { WorldState, WorldItem } from '../world-state/types'

import { describe, expect, it, vi } from 'vitest'

// Mock @guiiai/logg：测试环境未初始化全局日志配置，mock 成空操作避免噪声
vi.mock('@guiiai/logg', () => ({
  useLogg: () => ({
    useGlobalConfig: () => ({
      log: () => {},
      warn: () => {},
      error: () => {},
      withError: () => ({ warn: () => {}, error: () => {} }),
      withFields: () => ({ log: () => {}, warn: () => {} }),
    }),
  }),
}))

const { ExecutionAI, extractJson, validateResult } = await import('./index')
const { buildWorldSummary, buildMessages, EXECUTION_AI_SYSTEM_PROMPT } = await import('./prompt')
const { reject } = await import('./types')

// ─── 测试夹具 ───────────────────────────────────────────────────────

/** 构造一个带物品的世界状态 */
function makeWorldState(items: WorldItem[]): WorldState {
  return {
    currentWorld: 'user',
    pet: { x: 10, y: 15, facing: 'down', activity: null, currency: 0, mood: 'content', energy: 80, timeInWorld: 0 },
    items,
    privateWorld: { items: [], initialResources: true, unlockedBlueprints: [] },
    log: [],
    userInitialResources: true,
  }
}

/** 农田 + 种子 的世界状态（种地场景） */
function farmWorld(): WorldState {
  return makeWorldState([
    { id: 'item_001', name: '农田', description: '可以种东西的地', x: 5, y: 8, count: 1, state: null },
    { id: 'item_002', name: '种子', description: '种在农田里能长出作物', x: 6, y: 8, count: 5, state: null },
  ])
}

/** 水塘 + 鱼竿 + 0 鱼的世界状态（钓鱼但没鱼场景） */
function emptyPondWorld(): WorldState {
  return makeWorldState([
    { id: 'item_001', name: '水塘', description: '可以钓鱼的水域', x: 5, y: 8, count: 1, state: null },
    { id: 'item_002', name: '鱼竿', description: '用来钓鱼的工具', x: 6, y: 8, count: 1, state: null },
  ])
}

/** 矿镐 + 矿山的世界状态（挖矿场景） */
function mineWorld(): WorldState {
  return makeWorldState([
    { id: 'item_001', name: '矿镐', description: '用来挖矿的工具', x: 5, y: 8, count: 1, state: null },
    { id: 'item_002', name: '矿山', description: '可以挖出矿石', x: 6, y: 8, count: 1, state: null },
  ])
}

/** 构造一个 mock fetch，对给定 LLM 文本返回成功响应 */
function mockFetchOk(llmText: string) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: llmText } }],
    }),
    text: async () => '',
  }) as unknown as typeof fetch
}

/** 构造一个 mock fetch，抛错模拟网络故障 */
function mockFetchThrow(error: Error) {
  return vi.fn().mockRejectedValue(error) as unknown as typeof fetch
}

/** 构造一个 mock fetch，返回 HTTP 错误 */
function mockFetchHttpError(status: number, body: string) {
  return vi.fn().mockResolvedValue({
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body,
  }) as unknown as typeof fetch
}

const LLM_CONFIG = { baseURL: 'https://example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' }

// ─── ExecutionAI.execute 端到端（mock LLM） ─────────────────────────

describe('ExecutionAI.execute', () => {
  it('正常种地：返回消耗种子+产出作物+农田变生长中的执行计划', async () => {
    const llmText = JSON.stringify({
      status: 'ok',
      action: '种地',
      consume: [{ itemId: 'item_002', name: '种子', count: 1 }],
      produce: [{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }],
      terrainChanges: [{ itemId: 'item_001', name: '农田', newState: '生长中' }],
      durationMs: 3000,
      currencyProduce: 0,
    })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('ok')
    if (result.status !== 'ok')
      return
    expect(result.action).toBe('种地')
    expect(result.consume).toEqual([{ itemId: 'item_002', name: '种子', count: 1 }])
    expect(result.produce).toEqual([{ name: '作物', description: '长成的作物', count: 1, delayMs: 5000 }])
    expect(result.terrainChanges).toEqual([{ itemId: 'item_001', name: '农田', newState: '生长中' }])
    expect(result.durationMs).toBe(3000)
  })

  it('条件不满足：水塘没鱼，返回拒绝', async () => {
    const llmText = JSON.stringify({ status: 'rejected', reason: '水塘没鱼了' })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('钓鱼', emptyPondWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toBe('水塘没鱼了')
  })

  it('幻觉拦截：种子种鱼塘，LLM 返回拒绝', async () => {
    const llmText = JSON.stringify({ status: 'rejected', reason: '种子不能种到鱼塘' })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('把种子种到鱼塘里', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toBe('种子不能种到鱼塘')
  })

  it('新活动零代码：挖矿，返回消耗矿镐耐久+产出矿石的计划', async () => {
    const llmText = JSON.stringify({
      status: 'ok',
      action: '挖矿',
      consume: [{ itemId: 'item_001', name: '矿镐', count: 1 }],
      produce: [{ name: '矿石', description: '从矿山挖出的矿石', count: 1 }],
      terrainChanges: [{ itemId: 'item_002', name: '矿山', newState: '矿石-1' }],
      durationMs: 5000,
      currencyProduce: 0,
    })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('挖矿', mineWorld())

    expect(result.status).toBe('ok')
    if (result.status !== 'ok')
      return
    expect(result.action).toBe('挖矿')
    expect(result.produce[0]!.name).toBe('矿石')
  })

  it('LLM 返回带 ```json 代码块时能正确解析', async () => {
    const plan = {
      status: 'ok',
      action: '种地',
      consume: [{ itemId: 'item_002', name: '种子', count: 1 }],
      produce: [{ name: '作物', description: '作物', count: 1, delayMs: 5000 }],
      terrainChanges: [{ itemId: 'item_001', name: '农田', newState: '生长中' }],
      durationMs: 3000,
      currencyProduce: 0,
    }
    // LLM 常把 JSON 包在代码块里，前后还带解释文字
    const llmText = `好的，我来推断执行计划：\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\`\n以上就是计划。`
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('ok')
  })

  it('LLM 返回无法提取 JSON 时返回拒绝', async () => {
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk('这不是 JSON，没有花括号') })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('提取 JSON')
  })

  it('LLM 返回非法 JSON 时返回拒绝', async () => {
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk('{ not valid json }') })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('JSON 解析失败')
  })

  it('LLM 返回 status 非法时返回拒绝', async () => {
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(JSON.stringify({ status: 'unknown' })) })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('status 非法')
  })

  it('执行计划缺少 action 时返回拒绝', async () => {
    const ai = new ExecutionAI({
      config: LLM_CONFIG,
      fetchFn: mockFetchOk(JSON.stringify({ status: 'ok', durationMs: 1000, consume: [], produce: [], terrainChanges: [] })),
    })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('action')
  })

  it('防幻觉：consume 的 itemId 不在世界状态中时返回拒绝', async () => {
    const llmText = JSON.stringify({
      status: 'ok',
      action: '种地',
      consume: [{ itemId: 'item_999', name: '不存在的东西', count: 1 }],
      produce: [],
      terrainChanges: [],
      durationMs: 1000,
      currencyProduce: 0,
    })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('不存在')
  })

  it('防幻觉：consume 数量超过实际拥有时返回拒绝', async () => {
    const llmText = JSON.stringify({
      status: 'ok',
      action: '种地',
      consume: [{ itemId: 'item_002', name: '种子', count: 999 }],
      produce: [],
      terrainChanges: [],
      durationMs: 1000,
      currencyProduce: 0,
    })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('数量不足')
  })

  it('空指令直接返回拒绝，不调 LLM', async () => {
    const fetchFn = mockFetchOk('{}')
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn })

    const result = await ai.execute('   ', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('指令为空')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('LLM 网络故障时返回拒绝而非抛错', async () => {
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchThrow(new Error('network down')) })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('LLM 调用失败')
    expect(result.reason).toContain('network down')
  })

  it('LLM 返回 HTTP 错误时返回拒绝', async () => {
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchHttpError(401, 'unauthorized') })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('401')
  })

  it('LLM 返回空内容时返回拒绝', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '' } }] }),
      text: async () => '',
    }) as unknown as typeof fetch
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn })

    const result = await ai.execute('种地', farmWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('LLM 调用失败')
  })

  it('rejected 但缺少 reason 时填默认原因', async () => {
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(JSON.stringify({ status: 'rejected' })) })

    const result = await ai.execute('钓鱼', emptyPondWorld())

    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected')
      return
    expect(result.reason).toContain('未说明原因')
  })

  it('空 consume/produce/terrainChanges 的活动也合法（如发呆）', async () => {
    const llmText = JSON.stringify({
      status: 'ok',
      action: '发呆',
      consume: [],
      produce: [],
      terrainChanges: [],
      durationMs: 2000,
      currencyProduce: 0,
    })
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn: mockFetchOk(llmText) })

    const result = await ai.execute('发呆', farmWorld())

    expect(result.status).toBe('ok')
    if (result.status !== 'ok')
      return
    expect(result.consume).toEqual([])
    expect(result.produce).toEqual([])
  })

  it('调用 LLM 时使用正确的 URL、headers 和 body', async () => {
    const fetchFn = mockFetchOk(JSON.stringify({ status: 'rejected', reason: 'x' }))
    const ai = new ExecutionAI({ config: LLM_CONFIG, fetchFn })

    await ai.execute('种地', farmWorld())

    expect(fetchFn).toHaveBeenCalledTimes(1)
    const call = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(call[0]).toBe('https://example.com/v1/chat/completions')
    const init = call[1] as RequestInit
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer sk-test')
    expect(headers['Content-Type']).toBe('application/json')
    const body = JSON.parse(init.body as string) as { model: string, stream: boolean, temperature: number, messages: unknown[] }
    expect(body.model).toBe('gpt-4o-mini')
    expect(body.stream).toBe(false)
    expect(body.temperature).toBe(0.2)
    expect(body.messages).toHaveLength(2)
  })

  it('baseURL 末尾带斜杠时也能正确拼接 URL', async () => {
    const fetchFn = mockFetchOk(JSON.stringify({ status: 'rejected', reason: 'x' }))
    const ai = new ExecutionAI({ config: { ...LLM_CONFIG, baseURL: 'https://example.com/v1/' }, fetchFn })

    await ai.execute('种地', farmWorld())

    const call = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(call[0]).toBe('https://example.com/v1/chat/completions')
  })
})

// ─── extractJson 工具函数 ──────────────────────────────────────────

describe('extractJson', () => {
  it('纯 JSON 直接返回', () => {
    expect(extractJson('{"a":1}')).toBe('{"a":1}')
  })

  it('```json 代码块提取', () => {
    const raw = '解释\n```json\n{"a":1}\n```\n尾注'
    expect(extractJson(raw)).toBe('{"a":1}')
  })

  it('``` 代码块（无 json 标记）提取', () => {
    const raw = '```\n{"a":1}\n```'
    expect(extractJson(raw)).toBe('{"a":1}')
  })

  it('前后带文字时用花括号边界提取', () => {
    const raw = '结果是 {"a":1} 这样'
    expect(extractJson(raw)).toBe('{"a":1}')
  })

  it('完全没有花括号返回 null', () => {
    expect(extractJson('没有任何 json')).toBeNull()
  })

  it('空字符串返回 null', () => {
    expect(extractJson('')).toBeNull()
  })
})

// ─── validateResult 工具函数 ───────────────────────────────────────

describe('validateResult', () => {
  const world = farmWorld()

  it('合法 ok 计划通过校验', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [{ itemId: 'item_002', name: '种子', count: 1 }],
      produce: [{ name: '作物', description: '作物', count: 1, delayMs: 5000 }],
      terrainChanges: [{ itemId: 'item_001', name: '农田', newState: '生长中' }],
      durationMs: 3000,
      currencyProduce: 0,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
  })

  it('非对象输入返回拒绝', () => {
    expect(validateResult('string', world).status).toBe('rejected')
    expect(validateResult(null, world).status).toBe('rejected')
    expect(validateResult(42, world).status).toBe('rejected')
  })

  it('produce 缺少 description 返回拒绝', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [{ name: '作物', count: 1 }],
      terrainChanges: [],
      durationMs: 1000,
      currencyProduce: 0,
    }
    expect(validateResult(parsed, world).status).toBe('rejected')
  })

  it('durationMs 为负数返回拒绝', () => {
    const parsed = { status: 'ok', action: '种地', consume: [], produce: [], terrainChanges: [], durationMs: -1 }
    expect(validateResult(parsed, world).status).toBe('rejected')
  })

  it('durationMs 为小数返回拒绝', () => {
    const parsed = { status: 'ok', action: '种地', consume: [], produce: [], terrainChanges: [], durationMs: 1.5 }
    expect(validateResult(parsed, world).status).toBe('rejected')
  })

  it('count 为字符串数字时能被归一化', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [{ itemId: 'item_002', name: '种子', count: '1' }],
      produce: [],
      terrainChanges: [],
      durationMs: '3000',
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status !== 'ok')
      return
    expect(result.consume[0]!.count).toBe(1)
    expect(result.durationMs).toBe(3000)
  })

  it('delayMs 为 0 时被保留', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [{ name: '作物', description: '作物', count: 1, delayMs: 0 }],
      terrainChanges: [],
      durationMs: 1000,
      currencyProduce: 0,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status !== 'ok')
      return
    expect(result.produce[0]!.delayMs).toBe(0)
  })

  it('delayMs 缺省时不出现在结果中', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [{ name: '作物', description: '作物', count: 1 }],
      terrainChanges: [],
      durationMs: 1000,
      currencyProduce: 0,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status !== 'ok')
      return
    expect(result.produce[0]!.delayMs).toBeUndefined()
  })

  it('terrainChanges 的 itemId 不存在时返回拒绝', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [],
      terrainChanges: [{ itemId: 'item_999', name: '不存在', newState: 'x' }],
      durationMs: 1000,
      currencyProduce: 0,
    }
    expect(validateResult(parsed, world).status).toBe('rejected')
  })

  it('currencyProduce 为正整数时正常返回', () => {
    const parsed = {
      status: 'ok',
      action: '钓鱼',
      consume: [],
      produce: [{ name: '鱼', description: '钓上来的鱼', count: 1 }],
      terrainChanges: [],
      durationMs: 5000,
      currencyProduce: 8,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status === 'ok') {
      expect(result.currencyProduce).toBe(8)
    }
  })

  it('currencyProduce 缺省时归 0', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [],
      terrainChanges: [],
      durationMs: 3000,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status === 'ok') {
      expect(result.currencyProduce).toBe(0)
    }
  })

  it('currencyProduce 为负数时归 0（容错不拒绝）', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [],
      terrainChanges: [],
      durationMs: 3000,
      currencyProduce: -5,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status === 'ok') {
      expect(result.currencyProduce).toBe(0)
    }
  })

  it('currencyProduce 为小数时归 0（容错不拒绝）', () => {
    const parsed = {
      status: 'ok',
      action: '种地',
      consume: [],
      produce: [],
      terrainChanges: [],
      durationMs: 3000,
      currencyProduce: 3.7,
    }
    const result = validateResult(parsed, world)
    expect(result.status).toBe('ok')
    if (result.status === 'ok') {
      expect(result.currencyProduce).toBe(0)
    }
  })
})

// ─── prompt 构建 ───────────────────────────────────────────────────

describe('prompt', () => {
  it('buildWorldSummary 包含物品 id、名字、描述、数量、状态', () => {
    const summary = buildWorldSummary(farmWorld())
    expect(summary).toContain('item_001')
    expect(summary).toContain('农田')
    expect(summary).toContain('可以种东西的地')
    expect(summary).toContain('种子')
    expect(summary).toContain('5')
  })

  it('buildWorldSummary 空物品列表显示「物品列表: 空」', () => {
    const summary = buildWorldSummary(makeWorldState([]))
    expect(summary).toContain('物品列表: 空')
  })

  it('buildMessages 返回 system + user 两条消息', () => {
    const messages = buildMessages('种地', farmWorld())
    expect(messages).toHaveLength(2)
    expect(messages[0]!.role).toBe('system')
    expect(messages[0]!.content).toBe(EXECUTION_AI_SYSTEM_PROMPT)
    expect(messages[1]!.role).toBe('user')
    expect(messages[1]!.content).toContain('种地')
    expect(messages[1]!.content).toContain('农田')
  })

  it('buildMessages 支持自定义 systemPrompt', () => {
    const messages = buildMessages('种地', farmWorld(), '自定义系统提示')
    expect(messages[0]!.content).toBe('自定义系统提示')
  })

  it('系统提示词包含执行 AI 的核心规则', () => {
    expect(EXECUTION_AI_SYSTEM_PROMPT).toContain('执行 AI')
    expect(EXECUTION_AI_SYSTEM_PROMPT).toContain('只执行指令')
    expect(EXECUTION_AI_SYSTEM_PROMPT).toContain('rejected')
    expect(EXECUTION_AI_SYSTEM_PROMPT).toContain('consume')
    expect(EXECUTION_AI_SYSTEM_PROMPT).toContain('produce')
    expect(EXECUTION_AI_SYSTEM_PROMPT).toContain('terrainChanges')
  })
})

// ─── types ─────────────────────────────────────────────────────────

describe('types', () => {
  it('reject 构造拒绝结果', () => {
    const r = reject('原因')
    expect(r.status).toBe('rejected')
    expect(r.reason).toBe('原因')
  })
})
