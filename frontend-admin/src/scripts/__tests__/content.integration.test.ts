import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { MARK_ATTR } from '../highlighter-core'

// ============================================
// Content Script 真实消息链路集成测试
// 在 happy-dom 中加载 content.ts，mock chrome.runtime，验证：
// - 接收 highlight/clear/getStatus 广播 -> 独立 _frameReport 上报
// - 加载时 queryInitialState 自动恢复高亮（刷新场景）
// - 重复开关不重复标记
// - 动态节点 MutationObserver 刷新
// - SPA 路由 pushState 刷新
// - Shadow DOM 输入框识别
// - 非顶层 frame 不上报 elements
// - 清除后完整恢复原始内联样式（含 priority）
// - 禁用/只读/隐藏元素被排除
// ============================================

const GUARD_KEY = '__edgeInputHighlighterInitialized__'

let contentListener: ((message: any, sender: any, sendResponse: any) => any) | null
let runtimeMessages: any[]
let initialStateActive: boolean

function makeVisible(el: HTMLElement, w = 100, h = 20) {
  el.getBoundingClientRect = () =>
    ({
      width: w,
      height: h,
      top: 0,
      left: 0,
      bottom: h,
      right: w,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect
  Object.defineProperty(el, 'offsetWidth', { value: w, configurable: true })
  Object.defineProperty(el, 'offsetHeight', { value: h, configurable: true })
  return el
}

function setupChromeMock(initialActive = false) {
  contentListener = null
  runtimeMessages = []
  initialStateActive = initialActive

  globalThis.chrome = {
    runtime: {
      onMessage: {
        addListener: (fn: any) => {
          contentListener = fn
        }
      },
      sendMessage: vi.fn((message: any, cb?: (resp: any) => void) => {
        runtimeMessages.push(message)
        if (message && message.action === 'queryInitialState') {
          cb?.({ success: true, active: initialStateActive })
        } else if (message && message.action === '_frameReport') {
          cb?.({ received: true })
        }
        return Promise.resolve({})
      }),
      lastError: undefined
    }
  } as any
}

async function loadContent(
  options: { topFrame?: boolean; initialActive?: boolean } = {}
) {
  vi.resetModules()
  setupChromeMock(options.initialActive)
  // 清理 guard
  delete (window as any)[GUARD_KEY]
  // 恢复 history 原型链（删除 content 可能设置的 own 属性）
  delete (window.history as any).pushState
  delete (window.history as any).replaceState

  if (options.topFrame === false) {
    Object.defineProperty(window, 'top', {
      value: {},
      configurable: true
    })
  } else {
    Object.defineProperty(window, 'top', {
      value: window,
      configurable: true
    })
    Object.defineProperty(window, 'self', {
      value: window,
      configurable: true
    })
  }

  await import('../content')
  return {
    broadcast(action: 'highlight' | 'clear' | 'getStatus', requestId = 'req-1') {
      contentListener!({ action, requestId }, {}, () => {})
    },
    getFrameReport(requestId = 'req-1') {
      return runtimeMessages.find(
        (m) => m && m.action === '_frameReport' && m.requestId === requestId
      )
    },
    getReports() {
      return runtimeMessages.filter((m) => m && m.action === '_frameReport')
    },
    setInitialActive(v: boolean) {
      initialStateActive = v
    },
    getRuntimeMessages: () => runtimeMessages
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  vi.useFakeTimers()
})

afterEach(() => {
  delete (window.history as any).pushState
  delete (window.history as any).replaceState
  delete (window as any)[GUARD_KEY]
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Content script 消息链路', () => {
  it('接收 highlight 广播：标记可见输入框并上报 count/elements（顶层 frame）', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    makeVisible(document.body.appendChild(document.createElement('textarea')))
    const ctx = await loadContent()

    ctx.broadcast('highlight')
    const report = ctx.getFrameReport()

    expect(report).toBeTruthy()
    expect(report.report.success).toBe(true)
    expect(report.report.isActive).toBe(true)
    expect(report.report.isTopFrame).toBe(true)
    expect(report.report.count).toBe(2)
    expect(report.report.elements).toHaveLength(2)
    expect(report.report.elements![0].tagName.toUpperCase()).toBe('INPUT')
    // DOM 确实被标记
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(2)
  })

  it('clear 广播：取消标记并上报 isActive=false', async () => {
    const input = makeVisible(document.body.appendChild(document.createElement('input')))
    input.setAttribute('type', 'text')
    const ctx = await loadContent()

    ctx.broadcast('highlight', 'r1')
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)

    ctx.broadcast('clear', 'r2')
    const report = ctx.getFrameReport('r2')
    expect(report.report.isActive).toBe(false)
    expect(report.report.count).toBe(1) // 清理了 1 个
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(0)
  })

  it('getStatus：未激活时上报 isActive=false/count=0', async () => {
    const input = makeVisible(document.body.appendChild(document.createElement('input')))
    input.setAttribute('type', 'text')
    const ctx = await loadContent()

    ctx.broadcast('getStatus')
    const report = ctx.getFrameReport()
    expect(report.report.success).toBe(true)
    expect(report.report.isActive).toBe(false)
    expect(report.report.count).toBe(0)
  })

  it('getStatus：激活后上报当前有效输入数', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    const ctx = await loadContent()
    ctx.broadcast('highlight', 'r1')

    ctx.broadcast('getStatus', 'r2')
    const report = ctx.getFrameReport('r2')
    expect(report.report.isActive).toBe(true)
    expect(report.report.count).toBe(1)
  })

  it('加载时 queryInitialState 返回 active=true -> 自动恢复高亮（刷新恢复）', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    // 模拟 background 持久化状态为 active，content 加载后应自动恢复高亮
    const ctx = await loadContent({ initialActive: true })

    // 加载后应自动发送 queryInitialState 并自动标记
    const query = ctx
      .getRuntimeMessages()
      .find((m) => m && m.action === 'queryInitialState')
    expect(query).toBeTruthy()
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)
  })

  it('重复 highlight 幂等：不重复标记，count 稳定', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    const ctx = await loadContent()

    ctx.broadcast('highlight', 'r1')
    ctx.broadcast('highlight', 'r2')
    ctx.broadcast('highlight', 'r3')

    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)
    const r3 = ctx.getFrameReport('r3')
    expect(r3.report.count).toBe(1)
  })

  it('非顶层 frame 不上报 elements（避免重复与跨域数据泄露）', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    const ctx = await loadContent({ topFrame: false })

    ctx.broadcast('highlight')
    const report = ctx.getFrameReport()
    expect(report.report.isTopFrame).toBe(false)
    expect(report.report.elements).toBeUndefined()
    expect(report.report.count).toBe(1)
  })

  it('动态新增输入框：MutationObserver 自动刷新并标记', async () => {
    const ctx = await loadContent()
    ctx.broadcast('highlight')
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(0)

    // 动态新增一个可见输入框
    const newInput = makeVisible(document.body.appendChild(document.createElement('input')))
    newInput.setAttribute('type', 'email')

    // 等待 MutationObserver 回调 + 80ms debounce
    await vi.advanceTimersByTimeAsync(120)

    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)
  })

  it('Shadow DOM 内的输入框被识别并标记', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const input = makeVisible(shadow.appendChild(document.createElement('input')))
    input.setAttribute('type', 'text')

    const ctx = await loadContent()
    ctx.broadcast('highlight')

    const report = ctx.getFrameReport()
    expect(report.report.count).toBe(1)
    expect(shadow.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)
  })

  it('SPA 路由 pushState 触发刷新且不抛错', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    const ctx = await loadContent()
    ctx.broadcast('highlight')
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)

    // 模拟 SPA 路由切换
    expect(() => window.history.pushState({}, '', '/another-route')).not.toThrow()
    await vi.advanceTimersByTimeAsync(150)

    // 输入框仍被标记，无残留异常
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)
  })

  it('clear 完整恢复原始内联样式（含 important priority）', async () => {
    const input = document.createElement('input')
    input.setAttribute('type', 'text')
    makeVisible(input)
    // 页面原有内联样式（含 important）
    input.style.setProperty('outline-width', '2px')
    input.style.setProperty('outline-style', 'dashed')
    input.style.setProperty('outline-color', 'rgb(0, 0, 255)')
    input.style.setProperty('box-shadow', '1px 1px 2px gray', 'important')
    document.body.appendChild(input)

    const originalOutlineWidth = input.style.getPropertyValue('outline-width')
    const originalBoxShadow = input.style.getPropertyValue('box-shadow')
    const originalBoxShadowPriority = input.style.getPropertyPriority('box-shadow')

    const ctx = await loadContent()
    ctx.broadcast('highlight', 'r1')
    // 高亮期间样式被覆盖
    expect(input.style.getPropertyValue('outline-style')).toContain('solid')
    expect(input.style.getPropertyValue('box-shadow')).toContain('rgba(255')

    ctx.broadcast('clear', 'r2')
    // 原样恢复
    expect(input.style.getPropertyValue('outline-width')).toBe(originalOutlineWidth)
    expect(input.style.getPropertyValue('outline-style')).toBe('dashed')
    expect(input.style.getPropertyValue('outline-color')).toBe('rgb(0, 0, 255)')
    expect(input.style.getPropertyValue('box-shadow')).toBe(originalBoxShadow)
    expect(input.style.getPropertyPriority('box-shadow')).toBe(originalBoxShadowPriority)
    expect(input.hasAttribute(MARK_ATTR)).toBe(false)
  })

  it('禁用/只读/隐藏输入框不被标记', async () => {
    const disabled = makeVisible(document.body.appendChild(document.createElement('input')))
    disabled.setAttribute('type', 'text')
    disabled.setAttribute('disabled', '')

    const readonly = makeVisible(document.body.appendChild(document.createElement('input')))
    readonly.setAttribute('type', 'text')
    readonly.setAttribute('readonly', '')

    const hidden = document.body.appendChild(document.createElement('input'))
    hidden.setAttribute('type', 'text')
    hidden.style.display = 'none'
    makeVisible(hidden, 0, 0)

    const valid = makeVisible(document.body.appendChild(document.createElement('input')))
    valid.setAttribute('type', 'text')

    const ctx = await loadContent()
    ctx.broadcast('highlight')

    const report = ctx.getFrameReport()
    expect(report.report.count).toBe(1)
    expect(document.querySelectorAll(`[${MARK_ATTR}]`).length).toBe(1)
    expect(valid.hasAttribute(MARK_ATTR)).toBe(true)
    expect(disabled.hasAttribute(MARK_ATTR)).toBe(false)
    expect(readonly.hasAttribute(MARK_ATTR)).toBe(false)
    expect(hidden.hasAttribute(MARK_ATTR)).toBe(false)
  })

  it('未激活时 clear 仍成功上报（count=0）', async () => {
    const ctx = await loadContent()
    ctx.broadcast('clear')
    const report = ctx.getFrameReport()
    expect(report.report.success).toBe(true)
    expect(report.report.isActive).toBe(false)
    expect(report.report.count).toBe(0)
  })

  it('GUARD 防止重复注入：重复 import 不重复注册监听器', async () => {
    makeVisible(document.body.appendChild(document.createElement('input'))).setAttribute(
      'type',
      'text'
    )
    await loadContent()
    const firstListener = contentListener

    // 再次导入（模拟重复注入），guard 已存在
    await import('../content')
    // 监听器仍是同一个（没有重复注册）
    expect(contentListener).toBe(firstListener)
  })
})
