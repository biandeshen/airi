// 世界状态的 eventa 事件契约
// - defineEventa: 主进程 → 渲染进程的推送事件（状态变更）
// - defineInvokeEventa: 渲染进程 → 主进程的请求/响应调用
//
// 命名沿用 airi 既有约定：eventa:event:* 为推送，eventa:invoke:* 为调用。
// 单独放在本模块文件中，不修改 shared/eventa/index.ts，保持只新增文件。

import type { WorldItem, WorldState, PetState } from './types'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

import type { AddItemInput } from './types'

/**
 * 世界状态变更事件。
 * 主进程在世界状态发生变化后通过 eventa context.emit 推送给渲染进程，
 * 渲染进程只读消费，不直接改数据。
 */
export const worldStateChanged = defineEventa<WorldState>('eventa:event:world:state-changed')

/** 渲染进程请求获取完整世界状态快照 */
export const worldStateGet = defineInvokeEventa<WorldState>('eventa:invoke:world:state:get')

/** 渲染进程请求添加物品，返回创建好的物品（含生成的 id） */
export const worldStateAddItem = defineInvokeEventa<WorldItem, AddItemInput>('eventa:invoke:world:item:add')

/** 渲染进程请求删除物品，返回是否删除成功 */
export const worldStateRemoveItem = defineInvokeEventa<boolean, { id: string }>('eventa:invoke:world:item:remove')

/** 渲染进程请求更新物品，返回更新后的物品（不存在则返回 null） */
export const worldStateUpdateItem = defineInvokeEventa<WorldItem | null, { id: string, changes: Partial<WorldItem> }>('eventa:invoke:world:item:update')

/** 渲染进程请求更新桌宠状态，返回更新后的桌宠状态 */
export const worldStateUpdatePet = defineInvokeEventa<PetState, Partial<PetState>>('eventa:invoke:world:pet:update')
