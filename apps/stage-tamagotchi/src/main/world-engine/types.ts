// 世界引擎数据模型定义
//
// 依据 MASTER-PLAN §2.6 / §2.2 双 AI 分层架构：
// 世界引擎拿到执行 AI 返回的 ExecutionPlan 后，应用计划 → 改数据 → 记日志 → 处理延时产出。
// 世界引擎不能做计划以外的事。

/** 延时产出条目——applyPlan 返回给调用方，便于上层展示「待产出」列表 */
export interface DelayedProduce {
  /** 产出物品名字 */
  name: string
  /** 产出物品描述 */
  description: string
  /** 产出数量 */
  count: number
  /** 延时（毫秒） */
  delayMs: number
}

/** applyPlan 的返回结果 */
export interface ApplyResult {
  /** 是否执行成功（条件不足时为 false） */
  success: boolean
  /** 日志摘要，如「消耗种子x1，产出作物x1（延时5s），农田→生长中」 */
  message: string
  /** 待产出的延时物品列表（立即产出的不在此列表） */
  delayedProduces: DelayedProduce[]
}
