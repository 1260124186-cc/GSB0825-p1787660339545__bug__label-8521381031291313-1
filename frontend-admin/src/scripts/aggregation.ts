// ============================================
// Frame 报告聚合逻辑（纯函数，可单元测试）
// ============================================

import type { InputElementInfo } from '@/scripts/highlighter-core'

// 单个 frame 的上报内容
export interface FrameReport {
  success: boolean
  isActive?: boolean
  count?: number
  error?: string
  isTopFrame?: boolean
  frameId?: number
  elements?: InputElementInfo[]
}

// 聚合操作类型（决定 success 的判定语义）
export type AggregateAction = 'highlight' | 'clear' | 'getStatus'

// 聚合后的结果
export interface AggregatedResult {
  // highlight/getStatus：至少一个 frame 成功即为 true（部分成功降级）
  // clear：必须所有 frame 都成功确认关闭才为 true，否则可能残留
  success: boolean
  isHighlighted: boolean
  count: number
  elements: InputElementInfo[]
  errors: string[]
  /** 实际上报的 frame 数（无论成功失败） */
  reportedFrames: number
  /** 上报成功的 frame 数 */
  successFrames: number
  /** 上报失败的 frame 数 */
  failedFrames: number
  /** 预期存在但未上报的 frame 数（超时/未响应） */
  timeoutFrames: number
  /** 实际 frame 总数（来自 webNavigation，不小于 reportedFrames） */
  totalFrames: number
  /** 所有预期 frame 均成功响应 */
  fullySettled: boolean
}

/**
 * 将多个 frame 的上报聚合成单个结果。
 * - count 为所有 frame 之和（跨域 iframe 由此被正确汇总）
 * - isHighlighted 为任意 frame 处于激活态
 * - elements 只取顶层 frame 的元素信息（跨域 frame 无法共享 DOM）
 * - highlight/getStatus：至少一个 frame 成功即视为整体成功（降级）
 * - clear：必须所有 frame 成功确认关闭才视为成功，否则保留激活态以便重试
 */
export function aggregateFrameReports(
  reports: FrameReport[],
  totalFrames: number,
  action: AggregateAction = 'highlight'
): AggregatedResult {
  let count = 0
  let isHighlighted = false
  const errors: string[] = []
  let topElements: InputElementInfo[] = []
  let successCount = 0
  let failedCount = 0

  for (const report of reports) {
    if (report.success) {
      successCount++
      if (typeof report.count === 'number') {
        count += report.count
      }
      if (report.isActive) {
        isHighlighted = true
      }
      if (report.isTopFrame && Array.isArray(report.elements)) {
        topElements = report.elements
      }
    } else {
      failedCount++
      if (report.error) {
        errors.push(report.error)
      }
    }
  }

  const reportedFrames = reports.length
  // totalFrames 可能因 webNavigation 不可用而退化为 reportedFrames；
  // 取两者最大值，保证 totalFrames 不小于已上报数。
  const effectiveTotal = Math.max(totalFrames, reportedFrames)
  const timeoutFrames = Math.max(0, effectiveTotal - reportedFrames)
  const fullySettled =
    effectiveTotal > 0 && successCount === effectiveTotal && failedCount === 0

  // clear 操作要求所有 frame 都确认关闭，否则可能存在残留高亮
  const success =
    action === 'clear'
      ? fullySettled && !isHighlighted
      : successCount > 0

  return {
    success,
    isHighlighted,
    count,
    elements: topElements,
    errors,
    reportedFrames,
    successFrames: successCount,
    failedFrames: failedCount,
    timeoutFrames,
    totalFrames: effectiveTotal,
    fullySettled
  }
}

/**
 * 判断 URL 是否允许注入 content script。
 */
export function isInjectableUrl(url: string | undefined | null): boolean {
  if (!url) return false
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('file://') ||
    url.startsWith('ftp://')
  )
}

/**
 * 判断一个 frame 的 URL 是否可能运行 content script（用于统计预期 frame 总数）。
 * 除 http/https/file/ftp 外，同源 about:blank / about:srcdoc 也会运行 content script。
 */
export function isCountableFrameUrl(url: string | undefined | null): boolean {
  if (!url) return false
  if (isInjectableUrl(url)) return true
  return (
    url.startsWith('about:blank') ||
    url.startsWith('about:srcdoc') ||
    url.startsWith('data:') ||
    url.startsWith('blob:')
  )
}

/**
 * 将注入/通信错误转换为用户可读的中文提示。
 */
export function formatInjectionError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error)
  if (msg.includes('Cannot access') || msg.includes('extension context')) {
    return '无法注入脚本到当前页面，请刷新页面后重试'
  }
  if (msg.includes('Could not establish connection') || msg.includes('Receiving end does not exist')) {
    return '内容脚本未响应，请刷新页面后重试'
  }
  if (msg.includes('message port closed')) {
    return '通信通道已关闭，请刷新页面后重试'
  }
  if (msg.includes('No tab with id') || msg.includes('No frame')) {
    return '标签页或框架不存在，请刷新后重试'
  }
  return msg || '操作失败，请刷新页面后重试'
}
