// 执行 AI 数据模型定义
//
// 依据 MASTER-PLAN §2.2 双 AI 分层架构：
// 执行 AI 收到主 AI 的指令 → 读物品描述 → 推断怎么干 → 返回执行计划或拒绝。
// 执行 AI 不能自己决定干什么，只负责「怎么干」。
//
// 输出两种结果：
// - ExecutionPlan（status: 'ok'）：消耗 / 产出 / 地形变化 / 持续时长
// - ExecutionRejection（status: 'rejected'）：拒绝原因
//   触发条件：缺少必要物品、指令不合理（幻觉拦截）、LLM 返回格式无法解析

/** 执行计划中消耗的物品条目 */
export interface ConsumeEntry {
  /** 被消耗物品的 id（对应世界状态中的 item_xxx） */
  itemId: string
  /** 物品名字，用于日志展示 */
  name: string
  /** 消耗数量，必须为正整数 */
  count: number
}

/** 执行计划中产出的物品条目 */
export interface ProduceEntry {
  /** 产出物品名字，例如「作物」 */
  name: string
  /** 产出物品描述，便于后续被执行 AI 再次利用 */
  description: string
  /** 产出数量，必须为正整数 */
  count: number
  /** 延时产出（毫秒），如作物需要时间生长；缺省表示立即产出 */
  delayMs?: number
}

/** 执行计划中的地形变化条目 */
export interface TerrainChangeEntry {
  /** 被改变状态的物品 id（通常是农田、矿山等地形物） */
  itemId: string
  /** 物品名字，用于日志展示 */
  name: string
  /** 变更后的新状态，例如「生长中」「空」 */
  newState: string
}

/**
 * 执行计划（成功）。
 *
 * 世界引擎拿到本计划后：
 * - 按 consume 扣减物品数量
 * - 按 produce 增加物品（有 delayMs 的注册延时产出）
 * - 按 terrainChanges 更新对应物品的 state
 * - 按 durationMs 驱动桌宠活动时长
 */
export interface ExecutionPlan {
  status: 'ok'
  /** 动作描述，如「种地」「钓鱼」「挖矿」，用于日志和状态面板 */
  action: string
  /** 消耗的物品列表，可为空（如「发呆」类活动不消耗物品） */
  consume: ConsumeEntry[]
  /** 产出的物品列表，可为空 */
  produce: ProduceEntry[]
  /** 地形变化列表，可为空 */
  terrainChanges: TerrainChangeEntry[]
  /** 活动持续时间（毫秒），世界引擎据此驱动桌宠动作时长 */
  durationMs: number
  /** 活动产出的货币数量（P1-T7），非负整数，0 表示无货币产出（如发呆） */
  currencyProduce: number
}

/**
 * 执行拒绝。
 *
 * 主 AI 收到拒绝后应重新决策；世界状态不会被改动。
 */
export interface ExecutionRejection {
  status: 'rejected'
  /** 拒绝原因，会回传给主 AI 作为重决策的上下文 */
  reason: string
}

/** 执行 AI 的统一返回类型 */
export type ExecutionResult = ExecutionPlan | ExecutionRejection

/** 用于构造 ExecutionRejection 的便捷函数 */
export function reject(reason: string): ExecutionRejection {
  return { status: 'rejected', reason }
}
