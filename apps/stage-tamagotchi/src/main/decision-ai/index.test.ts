import type { FetchFn, LlmConfig } from '../execution-ai/index'

import { describe, expect, it, vi } from 'vitest'

import { DecisionAI } from './index'
import { buildDecisionMessages } from './prompt'

// ─── prompt 构建测试 ───────────────────────────────────────────────

describe('buildDecisionMessages', () => {
  it('包含 system + user 两条消息', () => {
    const messages = buildDecisionMessages('当前世界: user\n物品列表: 空')
    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe('system')
    expect(messages[1].role).toBe('user')
  })

  it('system 消息包含决策规则', () => {
    const messages = buildDecisionMessages('测试摘要')
    expect(messages[0].content).toContain('决策大脑')
    expect(messages[0].content).toContain('指令词')
  })

  it('user 消息包含世界状态摘要', () => {
    const summary = '当前世界: user\n桌宠位置: (10, 15)\n物品列表: 农田 x1, 种子 x5'
    const messages = buildDecisionMessages(summary)
    expect(messages[1].content).toContain(summary)
    expect(messages[1].content).toContain('请决定下一步')
  })

  it('支持自定义 systemPrompt', () => {
    const messages = buildDecisionMessages('摘要', '自定义提示词')
    expect(messages[0].content).toBe('自定义提示词')
  })
})

// ─── parseResponse 测试 ────────────────────────────────────────────

describe('DecisionAI.parseResponse', () => {
  const config: LlmConfig = { baseURL: 'http://localhost', apiKey: 'test', model: 'test' }
  const ai = new DecisionAI({ config, fetchFn: vi.fn() as unknown as FetchFn })

  it('纯指令词直接返回', () => {
    expect(ai.parseResponse('种地')).toBe('种地')
    expect(ai.parseResponse('钓鱼')).toBe('钓鱼')
    expect(ai.parseResponse('发呆')).toBe('发呆')
  })

  it('去除首尾空白', () => {
    expect(ai.parseResponse('  种地  ')).toBe('种地')
    expect(ai.parseResponse('\n\n钓鱼\n\n')).toBe('钓鱼')
  })

  it('取第一行（LLM 输出多余解释时）', () => {
    expect(ai.parseResponse('种地\n因为有农田和种子')).toBe('种地')
    expect(ai.parseResponse('钓鱼\n鱼塘里有鱼')).toBe('钓鱼')
  })

  it('去除引号和标点', () => {
    expect(ai.parseResponse('"种地"')).toBe('种地')
    expect(ai.parseResponse('「种地」')).toBe('种地')
    expect(ai.parseResponse('种地。')).toBe('种地')
    expect(ai.parseResponse('种地！')).toBe('种地')
  })

  it('空文本返回 idle', () => {
    expect(ai.parseResponse('')).toBe('idle')
    expect(ai.parseResponse('   ')).toBe('idle')
    expect(ai.parseResponse('\n\n')).toBe('idle')
  })

  it('前导换行被 trim 去除后返回内容', () => {
    expect(ai.parseResponse('\n种地')).toBe('种地')
  })
})

// ─── decide 集成测试（mock fetch） ─────────────────────────────────

describe('DecisionAI.decide', () => {
  const config: LlmConfig = { baseURL: 'http://localhost/v1', apiKey: 'test-key', model: 'gpt-4o-mini' }

  function mockFetch(content: string): FetchFn {
    return vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        choices: [{ message: { content } }],
      }),
    }) as unknown as FetchFn
  }

  it('正常返回指令词', async () => {
    const fetchFn = mockFetch('种地')
    const ai = new DecisionAI({ config, fetchFn })
    const result = await ai.decide('当前世界: user\n物品列表: 农田x1, 种子x5')
    expect(result).toBe('种地')
  })

  it('去除多余文字', async () => {
    const fetchFn = mockFetch('  钓鱼\n因为鱼塘里有鱼  ')
    const ai = new DecisionAI({ config, fetchFn })
    const result = await ai.decide('当前世界: user\n物品列表: 鱼塘x1, 鱼竿x1')
    expect(result).toBe('钓鱼')
  })

  it('空摘要返回 idle（不调 LLM）', async () => {
    const fetchFn = mockFetch('种地')
    const ai = new DecisionAI({ config, fetchFn })
    const result = await ai.decide('   ')
    expect(result).toBe('idle')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('LLM 调用失败返回 idle', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error('网络错误'))
    const ai = new DecisionAI({ config, fetchFn })
    const result = await ai.decide('当前世界: user')
    expect(result).toBe('idle')
  })

  it('LLM 返回空内容返回 idle', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ choices: [{ message: { content: '' } }] }),
    })
    const ai = new DecisionAI({ config, fetchFn })
    const result = await ai.decide('当前世界: user')
    expect(result).toBe('idle')
  })

  it('HTTP 错误返回 idle', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('Internal Server Error'),
    })
    const ai = new DecisionAI({ config, fetchFn })
    const result = await ai.decide('当前世界: user')
    expect(result).toBe('idle')
  })

  it('请求 body 包含正确的 model 和 messages', async () => {
    const fetchFn = mockFetch('发呆')
    const ai = new DecisionAI({ config, fetchFn })
    await ai.decide('当前世界: user')

    const call = (fetchFn as any).mock.calls[0]
    const body = JSON.parse(call[1].body)
    expect(body.model).toBe('gpt-4o-mini')
    expect(body.messages).toHaveLength(2)
    expect(body.messages[0].role).toBe('system')
    expect(body.messages[1].role).toBe('user')
    expect(body.stream).toBe(false)
    expect(body.max_tokens).toBe(500)
  })

  it('请求 header 包含 Authorization', async () => {
    const fetchFn = mockFetch('发呆')
    const ai = new DecisionAI({ config, fetchFn })
    await ai.decide('当前世界: user')

    const call = (fetchFn as any).mock.calls[0]
    expect(call[1].headers.Authorization).toBe('Bearer test-key')
  })
})
