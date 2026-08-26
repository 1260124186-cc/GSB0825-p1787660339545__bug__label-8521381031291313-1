import { describe, it, expect } from 'vitest'
import {
  aggregateFrameReports,
  isInjectableUrl,
  isCountableFrameUrl,
  formatInjectionError,
  type FrameReport
} from '../aggregation'

// ============================================
// aggregateFrameReports - 多 frame 聚合
// ============================================
describe('aggregateFrameReports', () => {
  it('单 frame 正常响应', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 5, isTopFrame: true, elements: [] }
    ]
    const result = aggregateFrameReports(reports, 1)

    expect(result.success).toBe(true)
    expect(result.isHighlighted).toBe(true)
    expect(result.count).toBe(5)
    expect(result.reportedFrames).toBe(1)
    expect(result.totalFrames).toBe(1)
    expect(result.errors).toEqual([])
  })

  it('多个 frame（含跨域 iframe）计数正确汇总', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 3, isTopFrame: true, elements: [] },
      { success: true, isActive: true, count: 2, isTopFrame: false },
      { success: true, isActive: true, count: 4, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 3)

    expect(result.success).toBe(true)
    expect(result.count).toBe(9) // 3 + 2 + 4
    expect(result.reportedFrames).toBe(3)
  })

  it('仅使用顶层 frame 的 elements 列表', () => {
    const topElements = [{ tagName: 'input', type: 'text' }]
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 1, isTopFrame: true, elements: topElements as any },
      {
        success: true,
        isActive: true,
        count: 1,
        isTopFrame: false,
        elements: [{ tagName: 'textarea' }] as any
      }
    ]
    const result = aggregateFrameReports(reports, 2)

    expect(result.elements).toHaveLength(1)
    expect(result.elements[0].tagName).toBe('input')
  })

  it('部分 frame 失败时整体仍成功（降级），但保留错误信息', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 3, isTopFrame: true, elements: [] },
      { success: false, error: '跨域 frame 超时', isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2)

    expect(result.success).toBe(true)
    expect(result.count).toBe(3)
    expect(result.errors).toContain('跨域 frame 超时')
    expect(result.reportedFrames).toBe(2)
  })

  it('所有 frame 都失败时整体失败', () => {
    const reports: FrameReport[] = [
      { success: false, error: 'frame 0 失败', isTopFrame: true },
      { success: false, error: 'frame 1 失败', isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2)

    expect(result.success).toBe(false)
    expect(result.count).toBe(0)
    expect(result.errors).toEqual(['frame 0 失败', 'frame 1 失败'])
  })

  it('clear 操作后 isHighlighted 为 false', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: false, count: 0, isTopFrame: true },
      { success: true, isActive: false, count: 0, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2)

    expect(result.success).toBe(true)
    expect(result.isHighlighted).toBe(false)
    expect(result.count).toBe(0)
  })

  it('getStatus 混合状态：任一 frame 激活则整体激活', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: false, count: 0, isTopFrame: true },
      { success: true, isActive: true, count: 2, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2)

    expect(result.isHighlighted).toBe(true)
    expect(result.count).toBe(2)
  })

  it('空报告列表返回失败', () => {
    const result = aggregateFrameReports([], 0)
    expect(result.success).toBe(false)
    expect(result.count).toBe(0)
  })

  it('count 为 undefined 的 frame 不影响总数', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 5, isTopFrame: true },
      { success: true, isActive: true, isTopFrame: false } // count undefined
    ]
    const result = aggregateFrameReports(reports, 2)
    expect(result.count).toBe(5)
  })

  it('区分成功/失败/超时 frame 数', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 3, isTopFrame: true, elements: [] },
      { success: false, error: 'frame 1 失败', isTopFrame: false }
    ]
    // 总共 4 个 frame，只收到 2 个报告 -> 2 个超时
    const result = aggregateFrameReports(reports, 4)

    expect(result.reportedFrames).toBe(2)
    expect(result.successFrames).toBe(1)
    expect(result.failedFrames).toBe(1)
    expect(result.timeoutFrames).toBe(2)
    expect(result.totalFrames).toBe(4)
    expect(result.fullySettled).toBe(false)
    // highlight 语义：部分成功即 success
    expect(result.success).toBe(true)
  })

  it('fullySettled 仅在所有 frame 成功时为 true', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 1, isTopFrame: true, elements: [] },
      { success: true, isActive: true, count: 1, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2)
    expect(result.successFrames).toBe(2)
    expect(result.failedFrames).toBe(0)
    expect(result.timeoutFrames).toBe(0)
    expect(result.fullySettled).toBe(true)
  })

  it('totalFrames 小于 reportedFrames 时取 reportedFrames（防退化）', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: true, count: 1, isTopFrame: true },
      { success: true, isActive: true, count: 1, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 0)
    expect(result.totalFrames).toBe(2)
    expect(result.timeoutFrames).toBe(0)
  })

  it('clear：所有 frame 成功关闭才算 success', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: false, count: 0, isTopFrame: true },
      { success: true, isActive: false, count: 0, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2, 'clear')
    expect(result.success).toBe(true)
    expect(result.isHighlighted).toBe(false)
    expect(result.fullySettled).toBe(true)
  })

  it('clear：部分 frame 失败时 success=false 且 isHighlighted 可能为 false（保留状态以防残留）', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: false, count: 0, isTopFrame: true },
      { success: false, error: 'frame 清除失败', isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2, 'clear')
    expect(result.success).toBe(false)
    expect(result.fullySettled).toBe(false)
    expect(result.failedFrames).toBe(1)
  })

  it('clear：存在超时 frame 时 success=false（可能残留高亮）', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: false, count: 0, isTopFrame: true }
    ]
    const result = aggregateFrameReports(reports, 2, 'clear')
    expect(result.success).toBe(false)
    expect(result.timeoutFrames).toBe(1)
    expect(result.fullySettled).toBe(false)
  })

  it('getStatus 语义：至少一个 frame 成功即 success', () => {
    const reports: FrameReport[] = [
      { success: true, isActive: false, count: 0, isTopFrame: true },
      { success: false, isTopFrame: false }
    ]
    const result = aggregateFrameReports(reports, 2, 'getStatus')
    expect(result.success).toBe(true)
    expect(result.fullySettled).toBe(false)
  })
})

// ============================================
// isCountableFrameUrl
// ============================================
describe('isCountableFrameUrl', () => {
  it('http/https/file/ftp 计入', () => {
    expect(isCountableFrameUrl('https://example.com')).toBe(true)
    expect(isCountableFrameUrl('http://example.com/form')).toBe(true)
    expect(isCountableFrameUrl('file:///tmp/a.html')).toBe(true)
  })

  it('about:blank / about:srcdoc / data: / blob: 计入（同源或可注入）', () => {
    expect(isCountableFrameUrl('about:blank')).toBe(true)
    expect(isCountableFrameUrl('about:srcdoc')).toBe(true)
    expect(isCountableFrameUrl('data:text/html,<input>')).toBe(true)
    expect(isCountableFrameUrl('blob:https://example.com/uuid')).toBe(true)
  })

  it('浏览器内部页面不计入', () => {
    expect(isCountableFrameUrl('edge://settings')).toBe(false)
    expect(isCountableFrameUrl('chrome://extensions')).toBe(false)
    expect(isCountableFrameUrl('about:config')).toBe(false)
  })

  it('空值不计入', () => {
    expect(isCountableFrameUrl(undefined)).toBe(false)
    expect(isCountableFrameUrl(null)).toBe(false)
    expect(isCountableFrameUrl('')).toBe(false)
  })
})

// ============================================
// isInjectableUrl
// ============================================
describe('isInjectableUrl', () => {
  it('允许 http/https/file/ftp', () => {
    expect(isInjectableUrl('http://example.com')).toBe(true)
    expect(isInjectableUrl('https://example.com/form')).toBe(true)
    expect(isInjectableUrl('file:///C:/test.html')).toBe(true)
    expect(isInjectableUrl('ftp://files.example.com')).toBe(true)
  })

  it('拒绝浏览器内部页面', () => {
    expect(isInjectableUrl('edge://settings')).toBe(false)
    expect(isInjectableUrl('chrome://extensions')).toBe(false)
    expect(isInjectableUrl('about:blank')).toBe(false)
    expect(isInjectableUrl('https://chromewebstore.google.com/')).toBe(true) // 普通 https 仍可尝试
  })

  it('拒绝空值', () => {
    expect(isInjectableUrl(undefined)).toBe(false)
    expect(isInjectableUrl(null)).toBe(false)
    expect(isInjectableUrl('')).toBe(false)
  })
})

// ============================================
// formatInjectionError
// ============================================
describe('formatInjectionError', () => {
  it('连接错误提示刷新页面', () => {
    const msg = formatInjectionError(new Error('Could not establish connection. Receiving end does not exist.'))
    expect(msg).toContain('刷新页面')
  })

  it('扩展上下文错误提示刷新页面', () => {
    const msg = formatInjectionError(new Error('Cannot access content script, extension context invalidated'))
    expect(msg).toContain('刷新页面')
  })

  it('普通错误直接透传消息', () => {
    const msg = formatInjectionError(new Error('自定义错误信息'))
    expect(msg).toBe('自定义错误信息')
  })

  it('非 Error 对象转为字符串', () => {
    const msg = formatInjectionError('字符串错误')
    expect(msg).toBe('字符串错误')
  })
})
