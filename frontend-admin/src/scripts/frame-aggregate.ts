// ============================================
// 多 frame 结果聚合（纯函数，便于单元测试）
// background 逐 frame 下发消息后，用此处逻辑汇总：
// - 数量累加、元素合并（iframe 元素标记 frameUrl）
// - 失败/受限的 frame 收集为 skippedFrames 并给出原因
// - 所有 frame 都失败时整体返回失败
// ============================================

import type { HighlightResponse, InputElementInfo, SkippedFrame } from '../types'

/** 单个 frame 的下发结果 */
export interface FrameOutcome {
  frameId: number
  url: string
  ok: boolean
  /** content script 在该 frame 的响应 */
  response?: HighlightResponse
  /** 失败原因（注入失败 / 无权限 / frame 已导航等） */
  reason?: string
}

/**
 * 聚合所有 frame 的结果。
 * 只要有一个 frame 成功即整体成功，失败的 frame 列入 skippedFrames。
 */
export function aggregateFrameOutcomes(outcomes: FrameOutcome[]): HighlightResponse {
  const succeeded = outcomes.filter(o => o.ok && o.response?.success)
  const skippedFrames: SkippedFrame[] = outcomes
    .filter(o => !o.ok || !o.response?.success)
    .map(o => ({
      frameId: o.frameId,
      url: o.url,
      reason: o.reason || o.response?.error || '未知错误'
    }))

  if (succeeded.length === 0) {
    return {
      success: false,
      error: skippedFrames[0]?.reason || '没有可访问的 frame',
      skippedFrames
    }
  }

  let count = 0
  let isHighlighted = false
  const elements: InputElementInfo[] = []

  for (const outcome of succeeded) {
    const response = outcome.response!
    count += response.count ?? 0
    isHighlighted = isHighlighted || !!response.isHighlighted
    if (response.elements) {
      for (const el of response.elements) {
        // 顶层 frame（frameId 0）不标记；iframe 元素附带来源 URL 便于区分
        elements.push(outcome.frameId === 0 ? el : { ...el, frameUrl: outcome.url })
      }
    }
  }

  return {
    success: true,
    count,
    isHighlighted,
    elements,
    frameCount: succeeded.length,
    skippedFrames: skippedFrames.length > 0 ? skippedFrames : undefined
  }
}
