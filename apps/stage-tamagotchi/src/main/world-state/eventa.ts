// 世界状态的 eventa 事件契约
// - defineEventa: 主进程 → 渲染进程的推送事件（状态变更）
// - defineInvokeEventa: 渲染进程 → 主进程的请求/响应调用
//
// 命名沿用 airi 既有约定：eventa:event:* 为推送，eventa:invoke:* 为调用。
// 单独放在本模块文件中，不修改 shared/eventa/index.ts，保持只新增文件。

import type { AddItemInput, PetState, PrivateWorldState, WorldItem, WorldState } from './types'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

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

// ─── 私有世界（P2-T1）─────────────────────────────────────────────

/** 私有世界状态变更事件（独立于 worldStateChanged，只推送私有世界部分） */
export const privateWorldStateChanged = defineEventa<PrivateWorldState>('eventa:event:world:private-state-changed')

/** 渲染进程请求获取私有世界状态 */
export const privateWorldGet = defineInvokeEventa<PrivateWorldState>('eventa:invoke:world:private:get')

/** 渲染进程请求添加私有世界物品 */
export const privateWorldAddItem = defineInvokeEventa<WorldItem, AddItemInput>('eventa:invoke:world:private-item:add')

/** 渲染进程请求删除私有世界物品 */
export const privateWorldRemoveItem = defineInvokeEventa<boolean, { id: string }>('eventa:invoke:world:private-item:remove')

/** 渲染进程请求更新私有世界物品 */
export const privateWorldUpdateItem = defineInvokeEventa<WorldItem | null, { id: string, changes: Partial<WorldItem> }>('eventa:invoke:world:private-item:update')

/** 渲染进程请求切换世界（P2-T2 用，P2-T1 先注册契约） */
export const worldSwitch = defineInvokeEventa<boolean, { world: 'user' | 'private' }>('eventa:invoke:world:switch')

/** 渲染进程请求解锁蓝图（P2-T6） */
export const privateWorldUnlockBlueprint = defineInvokeEventa<{ success: boolean, message: string }, { blueprintId: string }>('eventa:invoke:world:private:unlock-blueprint')
