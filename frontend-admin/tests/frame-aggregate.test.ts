import { describe, it, expect } from 'vitest'
import { aggregateFrameOutcomes, type FrameOutcome } from '../src/scripts/frame-aggregate'

describe('多 frame 结果聚合', () => {
  it('全部成功：数量累加、元素合并、顶层元素不带 frameUrl', () => {
    const outcomes: FrameOutcome[] = [
      {
        frameId: 0,
        url: 'https://a.com',
        ok: true,
        response: {
          success: true,
          count: 2,
          elements: [
            { tagName: 'input', type: 'text' },
            { tagName: 'textarea' }
          ]
        }
      },
      {
        frameId: 3,
        url: 'https://a.com/frame',
        ok: true,
        response: {
          success: true,
          count: 1,
          elements: [{ tagName: 'input', type: 'text' }]
        }
      }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.success).toBe(true)
    expect(result.count).toBe(3)
    expect(result.frameCount).toBe(2)
    expect(result.elements).toHaveLength(3)
    // 顶层 frame 元素不标记 frameUrl，iframe 元素标记来源
    expect(result.elements![0].frameUrl).toBeUndefined()
    expect(result.elements![2].frameUrl).toBe('https://a.com/frame')
    expect(result.skippedFrames).toBeUndefined()
  })

  it('部分 frame 失败：整体成功并给出跳过原因', () => {
    const outcomes: FrameOutcome[] = [
      {
        frameId: 0,
        url: 'https://a.com',
        ok: true,
        response: { success: true, count: 5, elements: [] }
      },
      {
        frameId: 2,
        url: 'https://cross-origin.com/ad',
        ok: false,
        reason: '扩展没有访问该 iframe 的权限（跨域受限），已跳过'
      }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.success).toBe(true)
    expect(result.count).toBe(5)
    expect(result.frameCount).toBe(1)
    expect(result.skippedFrames).toHaveLength(1)
    expect(result.skippedFrames![0]).toMatchObject({
      frameId: 2,
      url: 'https://cross-origin.com/ad',
      reason: '扩展没有访问该 iframe 的权限（跨域受限），已跳过'
    })
  })

  it('content script 返回失败的 frame 也计入 skippedFrames', () => {
    const outcomes: FrameOutcome[] = [
      {
        frameId: 0,
        url: 'https://a.com',
        ok: true,
        response: { success: true, count: 1 }
      },
      {
        frameId: 4,
        url: 'https://a.com/inner',
        ok: true,
        response: { success: false, error: '未知错误' }
      }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.success).toBe(true)
    expect(result.skippedFrames).toHaveLength(1)
    expect(result.skippedFrames![0].reason).toBe('未知错误')
  })

  it('全部失败：整体失败并返回首个原因', () => {
    const outcomes: FrameOutcome[] = [
      { frameId: 0, url: 'https://a.com', ok: false, reason: '注入失败' },
      { frameId: 1, url: 'https://b.com', ok: false, reason: '无权限' }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.success).toBe(false)
    expect(result.error).toBe('注入失败')
    expect(result.skippedFrames).toHaveLength(2)
  })

  it('getStatus 聚合：任一 frame 高亮即为高亮，数量累加', () => {
    const outcomes: FrameOutcome[] = [
      {
        frameId: 0,
        url: 'https://a.com',
        ok: true,
        response: { success: true, isHighlighted: true, count: 3 }
      },
      {
        frameId: 1,
        url: 'https://a.com/f',
        ok: true,
        response: { success: true, isHighlighted: false, count: 0 }
      }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.success).toBe(true)
    expect(result.isHighlighted).toBe(true)
    expect(result.count).toBe(3)
  })

  it('clear 聚合：各 frame 清除数量累加', () => {
    const outcomes: FrameOutcome[] = [
      { frameId: 0, url: 'https://a.com', ok: true, response: { success: true, count: 4 } },
      { frameId: 1, url: 'https://a.com/f', ok: true, response: { success: true, count: 2 } }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.count).toBe(6)
  })

  it('frame 正在导航导致失败：给出明确原因并入列', () => {
    const outcomes: FrameOutcome[] = [
      { frameId: 0, url: 'https://a.com', ok: true, response: { success: true, count: 1 } },
      { frameId: 7, url: '', ok: false, reason: 'iframe 已关闭或正在导航，已跳过' }
    ]

    const result = aggregateFrameOutcomes(outcomes)
    expect(result.success).toBe(true)
    expect(result.skippedFrames![0].reason).toContain('导航')
  })
})
