// 对话状态 eventa 契约
//
// 用于渲染进程通知主进程「用户正在对话/对话结束」，
// 主进程的自主行为调度器据此暂停/恢复自主循环。
//
// 通道名是跨进程契约，渲染进程侧（stage-ui）用相同通道名定义同一 invoke eventa，
// 不跨包导入本文件（与 world-state 的 widgets 契约模式一致）。

import { defineInvokeEventa } from '@moeru/eventa'

/**
 * 渲染进程通知主进程：对话状态变更。
 *
 * - sending=true：用户开始对话（语音/文字输入），主进程暂停自主循环
 * - sending=false：对话结束，主进程恢复自主循环
 *
 * ResponseType 为 void：通知型 invoke，主进程不需要返回数据。
 */
export const chatSetSending = defineInvokeEventa<void, { sending: boolean }>('eventa:invoke:chat:sending:set')
