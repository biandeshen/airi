// 主 AI 决策器（decision-ai）
//
// 设计要点（依据 MASTER-PLAN §2.2 双 AI 分层架构）：
// - 主 AI 读世界状态摘要 → 决定「干什么」→ 输出简短指令词
// - 主 AI 不能直接碰世界，指令交给执行 AI 推断「怎么干」
// - 用 LLM 推断：构建 prompt（世界状态摘要）→ 调 LLM → 提取指令词
// - LLM 失败或解析失败 → 返回 "idle"（不阻塞自主循环）
//
// LLM 调用方式（与 ExecutionAI 一致）：
// 用简单的 fetch 调 OpenAI 兼容 /chat/completions 接口，
// 配置（baseURL/apiKey/model）通过构造参数注入，P1-T5 从环境变量读取。
//
// 纯逻辑设计（与 WorldStateService / ExecutionAI / WorldEngine 一致）：
// - DecisionAI 不依赖 Electron，便于单测
// - fetch 通过构造参数注入，测试时传 mock

import type { FetchFn, LlmConfig } from '../execution-ai/index'

import { useLogg } from '@guiiai/logg'

import { DECISION_AI_SYSTEM_PROMPT, buildDecisionMessages } from './prompt'

/** DecisionAI 构造选项 */
export interface DecisionAIOptions {
  /** LLM 连接配置 */
  config: LlmConfig
  /** 自定义 fetch（测试用），默认用全局 fetch */
  fetchFn?: FetchFn
  /** 自定义系统提示词，默认用 DECISION_AI_SYSTEM_PROMPT */
  systemPrompt?: string
  /** 请求超时（毫秒），默认 15 秒（决策比执行推断简单，超时短一些） */
  timeoutMs?: number
}

/**
 * 主 AI 决策器——根据世界状态摘要决定下一步干什么。
 *
 * 用法：传入 LLM 配置构造，调用 decide(世界状态摘要) 返回指令词。
 * 返回的指令词交给执行 AI 推断执行计划。
 * 出错时返回 "idle"，不阻塞自主循环。
 */
export class DecisionAI {
  private config: LlmConfig
  private readonly fetchFn: FetchFn
  private readonly systemPrompt: string
  private readonly timeoutMs: number
  private readonly log = useLogg('main/decision-ai').useGlobalConfig()

  constructor(options: DecisionAIOptions) {
    this.config = options.config
    this.fetchFn = options.fetchFn ?? fetch
    this.systemPrompt = options.systemPrompt ?? DECISION_AI_SYSTEM_PROMPT
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  /** 运行时更新 LLM 配置（onboarding 配置变更后热更新，无需重启） */
  updateConfig(config: LlmConfig): void {
    this.config = config
    this.log.log('LLM config updated')
  }

  /**
   * 决策——根据世界状态摘要返回指令词。
   *
   * @param worldSummary 世界状态摘要文本（来自 WorldStateService.getWorldSummary）
   * @returns 指令词（如「种地」「钓鱼」「发呆」），出错返回 "idle"
   */
  async decide(worldSummary: string): Promise<string> {
    const trimmed = worldSummary.trim()
    if (!trimmed) {
      return 'idle'
    }

    const messages = buildDecisionMessages(trimmed, this.systemPrompt)

    let raw: string
    try {
      raw = await this.callLlm(messages)
    }
    catch (error) {
      this.log.withError(error).warn('LLM 调用失败，返回 idle')
      return 'idle'
    }

    return this.parseResponse(raw)
  }

  /**
   * 调 OpenAI 兼容 /chat/completions 接口（非流式），返回 assistant 文本。
   */
  private async callLlm(messages: ReturnType<typeof buildDecisionMessages>): Promise<string> {
    const url = `${this.config.baseURL.replace(/\/+$/, '')}/chat/completions`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.config.model,
          messages,
          stream: false,
          // 适中随机性，决策需要一定多样性但不能太随机
          temperature: 0.7,
          // 推理模型（GLM/DeepSeek/MiMo 等）先输出 reasoning_content 再输出 content
          // max_tokens 太小会导致推理未完成就截断，content 为空
          max_tokens: 2000,
        }),
        signal: controller.signal,
      })

      if (!res.ok) {
        const body = await res.text().catch(() => '')
        throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`)
      }

      const data = await res.json() as OpenAIChatResponse
      const content = data.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('LLM 返回内容为空')
      }
      return content
    }
    finally {
      clearTimeout(timer)
    }
  }

  /**
   * 解析 LLM 返回文本为指令词。
   *
   * 主 AI 应该只输出一个简短指令词，但 LLM 可能输出多余文字。
   * 解析策略：
   * 1. 去首尾空白
   * 2. 取第一行（LLM 可能输出多行解释）
   * 3. 去除引号、句号等标点
   * 4. 为空则返回 "idle"
   */
  parseResponse(raw: string): string {
    const trimmed = raw.trim()
    if (!trimmed) {
      return 'idle'
    }

    // 取第一行
    const firstLine = trimmed.split('\n')[0].trim()
    if (!firstLine) {
      return 'idle'
    }

    // 去除常见标点符号
    const cleaned = firstLine.replace(/["""''「」。！!？?，,]/g, '').trim()
    return cleaned || 'idle'
  }
}

// ─── OpenAI 兼容响应类型（只取用到的字段） ───────────────────────────

interface OpenAIChatResponse {
  choices?: Array<{
    message?: { content?: string }
  }>
}

