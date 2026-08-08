// 执行 AI（execution-ai）
//
// 设计要点（依据 MASTER-PLAN §2.2 双 AI 分层架构）：
// - 执行 AI 收到主 AI 的指令 + 世界状态 → 读物品描述 → 推断怎么干 → 返回执行计划或拒绝
// - 执行 AI 不能自己决定干什么，只听主 AI 的指令
// - 用 LLM 推断：构建 prompt（指令 + 世界状态摘要 + 物品描述）→ 调 LLM → 解析 JSON → 校验
// - LLM 返回不规范时做容错（提取 JSON、校验格式），解析失败返回拒绝而非抛错
//
// LLM 调用方式：
// airi 的 LLM 栈（@xsai/stream-text + ChatProvider）深耦合渲染层（Pinia/localStorage/Vue），
// 主进程直接用过于复杂。本模块改用简单的 fetch 调 OpenAI 兼容 /chat/completions 接口，
// 配置（baseURL/apiKey/model）通过构造参数注入，P1-T5 接线时从 airi settings 或环境变量读取。
//
// 纯逻辑设计（与 WorldStateService 一致）：
// - ExecutionAI 不依赖 Electron，便于单测
// - fetch 通过构造参数注入，测试时传 mock

import type { WorldState } from '../world-state/types'
import type { ExecutionPlan, ExecutionResult } from './types'

import { useLogg } from '@guiiai/logg'

import { EXECUTION_AI_SYSTEM_PROMPT, buildMessages } from './prompt'
import { reject } from './types'

/** OpenAI 兼容 LLM 的连接配置 */
export interface LlmConfig {
  /** API 基地址，如 https://api.openai.com/v1，结尾不要带斜杠 */
  baseURL: string
  /** API 密钥 */
  apiKey: string
  /** 模型名，如 gpt-4o-mini */
  model: string
}

/** fetch 函数类型，注入便于测试 */
export type FetchFn = typeof fetch

/** ExecutionAI 构造选项 */
export interface ExecutionAIOptions {
  /** LLM 连接配置 */
  config: LlmConfig
  /** 自定义 fetch（测试用），默认用全局 fetch */
  fetchFn?: FetchFn
  /** 自定义系统提示词，默认用 EXECUTION_AI_SYSTEM_PROMPT */
  systemPrompt?: string
  /** 请求超时（毫秒），默认 30 秒 */
  timeoutMs?: number
}

/**
 * 执行 AI——根据指令和世界状态推断执行计划。
 *
 * 用法：传入 LLM 配置构造，调用 execute(指令, 世界状态) 返回执行计划或拒绝。
 * 返回的 ExecutionResult 交给世界引擎应用，或把拒绝原因回传主 AI 重新决策。
 */
export class ExecutionAI {
  private config: LlmConfig
  private readonly fetchFn: FetchFn
  private readonly systemPrompt: string
  private readonly timeoutMs: number
  private readonly log = useLogg('main/execution-ai').useGlobalConfig()

  constructor(options: ExecutionAIOptions) {
    this.config = options.config
    this.fetchFn = options.fetchFn ?? fetch
    this.systemPrompt = options.systemPrompt ?? EXECUTION_AI_SYSTEM_PROMPT
    this.timeoutMs = options.timeoutMs ?? 90_000
  }

  /** 运行时更新 LLM 配置（onboarding 配置变更后热更新，无需重启） */
  updateConfig(config: LlmConfig): void {
    this.config = config
    this.log.log('LLM config updated')
  }

  /**
   * 执行指令推断。
   *
   * @param command 主 AI 下达的指令，如「种地」「钓鱼」
   * @param worldState 当前世界状态快照
   * @returns 执行计划（ok）或拒绝（rejected），永不抛错——出错也返回拒绝
   */
  async execute(command: string, worldState: WorldState): Promise<ExecutionResult> {
    const trimmed = command.trim()
    if (!trimmed) {
      return reject('指令为空')
    }

    const messages = buildMessages(trimmed, worldState, this.systemPrompt)

    let raw: string
    try {
      raw = await this.callLlm(messages)
    }
    catch (error) {
      this.log.withError(error).warn('LLM 调用失败，返回拒绝')
      return reject(`LLM 调用失败: ${errorMessage(error)}`)
    }

    return this.parseResponse(raw, worldState)
  }

  /**
   * 调 OpenAI 兼容 /chat/completions 接口（非流式），返回 assistant 文本。
   */
  private async callLlm(messages: ReturnType<typeof buildMessages>): Promise<string> {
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
          // 降低随机性，执行推断需要稳定输出
          temperature: 0.2,
          // 推理模型需要足够 token 输出 reasoning + content
          max_tokens: 4000,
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
   * 解析 LLM 返回文本为 ExecutionResult。
   *
   * 容错策略：
   * 1. 优先提取 ```json ... ``` 代码块
   * 2. 回退到第一个 `{` 到最后一个 `}` 的子串
   * 3. JSON.parse 失败 → 返回拒绝
   * 4. 校验形状：status 必须是 'ok'/'rejected'，字段类型要正确
   * 5. 校验失败 → 返回拒绝
   */
  parseResponse(raw: string, worldState: WorldState): ExecutionResult {
    const jsonText = extractJson(raw)
    if (!jsonText) {
      return reject(`无法从 LLM 返回中提取 JSON: ${truncate(raw)}`)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(jsonText)
    }
    catch (error) {
      return reject(`JSON 解析失败: ${errorMessage(error)}; 原文: ${truncate(raw)}`)
    }

    return validateResult(parsed, worldState)
  }
}

// ─── OpenAI 兼容响应类型（只取用到的字段） ───────────────────────────

interface OpenAIChatResponse {
  choices?: Array<{
    message?: { content?: string }
  }>
}

// ─── 内部工具函数 ───────────────────────────────────────────────────

/**
 * 从 LLM 返回文本中提取 JSON 字符串。
 *
 * LLM 常把 JSON 包在 ```json ``` 代码块里，或前后带解释文字。
 * 依次尝试：代码块 → 第一个 { 到最后一个 } 的子串。
 */
export function extractJson(raw: string): string | null {
  const trimmed = raw.trim()

  // 1. ```json ... ``` 或 ``` ... ``` 代码块
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenceMatch?.[1]) {
    const inner = fenceMatch[1].trim()
    if (inner) {
      return inner
    }
  }

  // 2. 第一个 { 到最后一个 } 的子串
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start !== -1 && end !== -1 && end > start) {
    return trimmed.slice(start, end + 1)
  }

  return null
}

/**
 * 校验并归一化解析结果为 ExecutionResult。
 *
 * 校验规则：
 * - 顶层必须是对象，有 status 字段
 * - status='rejected'：取 reason 字符串
 * - status='ok'：校验 action/durationMs，归一化 consume/produce/terrainChanges 数组
 * - consume 中的 itemId 必须在世界状态中存在（防幻觉）
 */
export function validateResult(parsed: unknown, worldState: WorldState): ExecutionResult {
  if (!parsed || typeof parsed !== 'object') {
    return reject(`LLM 返回不是合法对象: ${truncate(JSON.stringify(parsed))}`)
  }

  const obj = parsed as Record<string, unknown>
  const status = obj.status

  if (status === 'rejected') {
    const reason = typeof obj.reason === 'string' && obj.reason.trim()
      ? obj.reason.trim()
      : '未说明原因的拒绝'
    return { status: 'rejected', reason }
  }

  if (status !== 'ok') {
    return reject(`LLM 返回 status 非法: ${String(status)}`)
  }

  // 校验 action
  const action = typeof obj.action === 'string' ? obj.action.trim() : ''
  if (!action) {
    return reject('执行计划缺少 action 字段')
  }

  // 校验 durationMs
  const durationMs = toPositiveInt(obj.durationMs)
  if (durationMs === null) {
    return reject('执行计划缺少有效的 durationMs 字段')
  }

  // 归一化 consume
  const consume = normalizeConsume(obj.consume)
  if (consume === null) {
    return reject('执行计划的 consume 字段格式错误')
  }

  // 归一化 produce
  const produce = normalizeProduce(obj.produce)
  if (produce === null) {
    return reject('执行计划的 produce 字段格式错误')
  }

  // 归一化 terrainChanges
  const terrainChanges = normalizeTerrainChanges(obj.terrainChanges)
  if (terrainChanges === null) {
    return reject('执行计划的 terrainChanges 字段格式错误')
  }

  // 归一化 currencyProduce（P1-T7）：非负整数，缺省归 0
  const currencyProduce = toNonNegativeInt(obj.currencyProduce) ?? 0

  // 防幻觉：consume 中的 itemId 必须在世界状态中真实存在
  const existingIds = new Set(worldState.items.map(item => item.id))
  for (const entry of consume) {
    if (!existingIds.has(entry.itemId)) {
      return reject(`消耗的物品 id 不存在: ${entry.itemId} (${entry.name})`)
    }
    // 校验数量足够
    const item = worldState.items.find(it => it.id === entry.itemId)
    if (item && entry.count > item.count) {
      return reject(`物品数量不足: ${entry.name} 需要 ${entry.count} 个，实际只有 ${item.count} 个`)
    }
  }

  // 防幻觉：terrainChanges 中的 itemId 必须在世界状态中存在
  for (const entry of terrainChanges) {
    if (!existingIds.has(entry.itemId)) {
      return reject(`地形变化的物品 id 不存在: ${entry.itemId} (${entry.name})`)
    }
  }

  const plan: ExecutionPlan = {
    status: 'ok',
    action,
    consume,
    produce,
    terrainChanges,
    durationMs,
    currencyProduce,
  }
  return plan
}

/** 归一化 consume 数组，格式不符返回 null */
function normalizeConsume(value: unknown): ExecutionPlan['consume'] | null {
  if (!Array.isArray(value)) {
    return value === undefined || value === null ? [] : null
  }
  const result: ExecutionPlan['consume'] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      return null
    }
    const e = entry as Record<string, unknown>
    const itemId = typeof e.itemId === 'string' ? e.itemId.trim() : ''
    const name = typeof e.name === 'string' ? e.name.trim() : ''
    const count = toPositiveInt(e.count)
    if (!itemId || !name || count === null) {
      return null
    }
    result.push({ itemId, name, count })
  }
  return result
}

/** 归一化 produce 数组，格式不符返回 null */
function normalizeProduce(value: unknown): ExecutionPlan['produce'] | null {
  if (!Array.isArray(value)) {
    return value === undefined || value === null ? [] : null
  }
  const result: ExecutionPlan['produce'] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      return null
    }
    const e = entry as Record<string, unknown>
    const name = typeof e.name === 'string' ? e.name.trim() : ''
    const description = typeof e.description === 'string' ? e.description.trim() : ''
    const count = toPositiveInt(e.count)
    if (!name || !description || count === null) {
      return null
    }
    const delayMs = toNonNegativeInt(e.delayMs)
    const normalized: ExecutionPlan['produce'][number] = { name, description, count }
    if (delayMs !== null) {
      normalized.delayMs = delayMs
    }
    result.push(normalized)
  }
  return result
}

/** 归一化 terrainChanges 数组，格式不符返回 null */
function normalizeTerrainChanges(value: unknown): ExecutionPlan['terrainChanges'] | null {
  if (!Array.isArray(value)) {
    return value === undefined || value === null ? [] : null
  }
  const result: ExecutionPlan['terrainChanges'] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      return null
    }
    const e = entry as Record<string, unknown>
    const itemId = typeof e.itemId === 'string' ? e.itemId.trim() : ''
    const name = typeof e.name === 'string' ? e.name.trim() : ''
    const newState = typeof e.newState === 'string' ? e.newState.trim() : ''
    if (!itemId || !name || !newState) {
      return null
    }
    result.push({ itemId, name, newState })
  }
  return result
}

/** 转为正整数，非法返回 null */
function toPositiveInt(value: unknown): number | null {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
    return null
  }
  return n
}

/** 转为非负整数，非法返回 null */
function toNonNegativeInt(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null
  }
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    return null
  }
  return n
}

/** 从 unknown 提取错误消息 */
function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

/** 截断长文本用于错误展示 */
function truncate(text: string, max = 200): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}
