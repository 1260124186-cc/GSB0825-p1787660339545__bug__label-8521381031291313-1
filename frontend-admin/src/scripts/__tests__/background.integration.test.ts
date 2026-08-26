import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// ============================================
// Background Service Worker 真实消息链路集成测试
// 通过 mock chrome.* API 验证：
// - 广播 -> 多 frame 独立 _frameReport 上报 -> 聚合
// - webNavigation 真实 frame 总数 + 成功/失败/超时区分
// - 部分 clear 失败/超时时保留激活状态（不与实际残留不一致）
// - 刷新时 loading 状态不删除持久化状态
// - storage.session 跨模块重载（模拟 SW 重启）持久化
// - content script 未注入时 scripting 兜底注入
// - 不可注入页面（edge://）拒绝注入
// ============================================

let bgListener: ((message: any, sender: any, sendResponse: (resp?: any) => void) => any) | null
let onUpdatedFns: Array<(tabId: number, changeInfo: any) => void>
let onRemovedFns: Array<(tabId: number) => void>
let storageData: Record<string, any>
let frames: Array<{ frameId: number; url: string }>
let tabUrl: string
let sendMessageCalls: Array<{ tabId: number; message: any }>
let frameSendBehavior: 'respond-all' | 'respond-top-only' | 'reject-connection' | 'reject-other'
let scriptingCalls: any[]
let firstSendRejectsConnection: boolean

function setupChromeMock() {
  bgListener = null
  onUpdatedFns = []
  onRemovedFns = []
  storageData = {}
  frames = [
    { frameId: 0, url: 'https://example.com/form' },
    { frameId: 1, url: 'https://other.example.com/widget' },
    { frameId: 2, url: 'https://third.example.net/' }
  ]
  tabUrl = 'https://example.com/form'
  sendMessageCalls = []
  frameSendBehavior = 'respond-all'
  scriptingCalls = []
  firstSendRejectsConnection = false

  globalThis.chrome = {
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: storageData[key] })),
        set: vi.fn(async (obj: Record<string, any>) => {
          Object.assign(storageData, obj)
        }),
        remove: vi.fn(async (key: string) => {
          delete storageData[key]
        })
      }
    },
    tabs: {
      get: vi.fn(async () => ({ id: 1, url: tabUrl })),
      query: vi.fn(async () => [{ id: 1, url: tabUrl }]),
      sendMessage: vi.fn(async (tabId: number, message: any) => {
        sendMessageCalls.push({ tabId, message })
        if (firstSendRejectsConnection && sendMessageCalls.length === 1) {
          firstSendRejectsConnection = false
          throw new Error('Could not establish connection. Receiving end does not exist.')
        }
        if (frameSendBehavior === 'reject-connection') {
          throw new Error('Could not establish connection. Receiving end does not exist.')
        }
        if (frameSendBehavior === 'reject-other') {
          throw new Error('Some other tabs.sendMessage error')
        }
        // 模拟各 frame 异步上报
        scheduleFrameReports(message)
        return {}
      }),
      onUpdated: {
        addListener: (fn: any) => onUpdatedFns.push(fn)
      },
      onRemoved: {
        addListener: (fn: any) => onRemovedFns.push(fn)
      }
    },
    scripting: {
      executeScript: vi.fn(async (opts: any) => {
        scriptingCalls.push(opts)
        return []
      })
    },
    webNavigation: {
      getAllFrames: vi.fn(async () => frames)
    },
    runtime: {
      onMessage: {
        addListener: (fn: any) => {
          bgListener = fn
        }
      },
      onInstalled: { addListener: vi.fn() },
      sendMessage: vi.fn(),
      lastError: undefined
    },
    action: {
      onClicked: { addListener: vi.fn() }
    },
    sidePanel: {
      setPanelBehavior: vi.fn(async () => {}),
      open: vi.fn(async () => {})
    }
  } as any
}

function scheduleFrameReports(message: { action: string; requestId: string }) {
  if (!message || !message.requestId) return
  const action = message.action
  // 在事件循环中模拟各 frame 独立回传 _frameReport
  for (const frame of frames) {
    const shouldRespond =
      frameSendBehavior === 'respond-all' ||
      (frameSendBehavior === 'respond-top-only' && frame.frameId === 0)
    if (!shouldRespond) continue
    setTimeout(() => {
      if (!bgListener) return
      const count = action === 'clear' ? 0 : 2
      const isActive = action !== 'clear'
      const report =
        action === 'clear'
          ? { success: true, isActive: false, count: 0, isTopFrame: frame.frameId === 0 }
          : {
              success: true,
              isActive,
              count,
              isTopFrame: frame.frameId === 0,
              elements:
                frame.frameId === 0
                  ? [{ tagName: 'INPUT', type: 'text' }]
                  : undefined
            }
      bgListener!(
        { action: '_frameReport', requestId: message.requestId, report },
        { tab: { id: 1 }, frameId: frame.frameId, url: frame.url },
        () => {}
      )
    }, 5 + frame.frameId * 3)
  }
}

async function loadBackground() {
  vi.resetModules()
  setupChromeMock()
  await import('../../scripts/background')
  return {
    sendSidebar(contentAction: 'highlight' | 'clear' | 'getStatus', tabId = 1) {
      return new Promise<any>((resolve) => {
        bgListener!(
          {
            action: 'sendToContentScript',
            tabId,
            contentMessage: { action: contentAction, requestId: 'sidebar' }
          },
          { tab: { id: tabId } },
          (resp: any) => resolve(resp)
        )
      })
    },
    queryInitial(tabId = 1) {
      return new Promise<any>((resolve) => {
        bgListener!(
          { action: 'queryInitialState' },
          { tab: { id: tabId } },
          (resp: any) => resolve(resp)
        )
      })
    },
    fireUpdated(tabId: number, changeInfo: any) {
      onUpdatedFns.forEach((fn) => fn(tabId, changeInfo))
    },
    fireRemoved(tabId: number) {
      onRemovedFns.forEach((fn) => fn(tabId))
    },
    setFrames(f: typeof frames) {
      frames = f
    },
    setTabUrl(url: string) {
      tabUrl = url
    },
    setBehavior(b: typeof frameSendBehavior) {
      frameSendBehavior = b
    },
    setFirstSendRejects(v: boolean) {
      firstSendRejectsConnection = v
    },
    getStorage: () => storageData,
    getScriptingCalls: () => scriptingCalls,
    getSendMessageCalls: () => sendMessageCalls,
    setFramesAndBehavior(f: typeof frames, b: typeof frameSendBehavior) {
      frames = f
      frameSendBehavior = b
    },
    async flush() {
      await vi.advanceTimersByTimeAsync(10)
    }
  }
}

const STORAGE_KEY = 'edge_input_highlighter_active_tabs'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Background 真实消息链路', () => {
  it('高亮：所有 frame 成功上报 -> 聚合计数、frame 统计、状态持久化', async () => {
    const ctx = await loadBackground()
    ctx.setFrames([
      { frameId: 0, url: 'https://example.com/' },
      { frameId: 1, url: 'https://cdn.example/frame.html' },
      { frameId: 2, url: 'about:blank' }
    ])

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.success).toBe(true)
    expect(resp.response.success).toBe(true)
    expect(resp.response.count).toBe(6) // 3 frames * 2
    expect(resp.response.totalFrames).toBe(3)
    expect(resp.response.successFrames).toBe(3)
    expect(resp.response.failedFrames).toBe(0)
    expect(resp.response.timeoutFrames).toBe(0)
    expect(resp.response.fullySettled).toBe(true)
    // 状态已持久化
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)
  })

  it('跨域 iframe 未响应：识别为 timeout，highlight 降级为部分成功', async () => {
    const ctx = await loadBackground()
    ctx.setFramesAndBehavior(
      [
        { frameId: 0, url: 'https://example.com/' },
        { frameId: 1, url: 'https://cross-origin.example.net/' }
      ],
      'respond-top-only'
    )

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.response.success).toBe(true) // 部分成功
    expect(resp.response.count).toBe(2) // 仅顶层
    expect(resp.response.totalFrames).toBe(2)
    expect(resp.response.reportedFrames).toBe(1)
    expect(resp.response.successFrames).toBe(1)
    expect(resp.response.timeoutFrames).toBe(1)
    expect(resp.response.failedFrames).toBe(0)
    expect(resp.response.fullySettled).toBe(false)
    // 部分成功仍持久化为激活
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)
  })

  it('clear：所有 frame 确认关闭才删除激活状态', async () => {
    const ctx = await loadBackground()
    ctx.getStorage()[STORAGE_KEY] = [1]

    const promise = ctx.sendSidebar('clear')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.response.success).toBe(true)
    expect(resp.response.fullySettled).toBe(true)
    expect(resp.response.timeoutFrames).toBe(0)
    expect(ctx.getStorage()[STORAGE_KEY] || []).not.toContain(1)
  })

  it('clear：存在超时 frame 时不删除状态，返回失败避免状态与残留不一致', async () => {
    const ctx = await loadBackground()
    ctx.setFramesAndBehavior(
      [
        { frameId: 0, url: 'https://example.com/' },
        { frameId: 1, url: 'https://cross-origin.example.net/' }
      ],
      'respond-top-only'
    )
    ctx.getStorage()[STORAGE_KEY] = [1]

    const promise = ctx.sendSidebar('clear')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.response.success).toBe(false)
    expect(resp.response.fullySettled).toBe(false)
    expect(resp.response.timeoutFrames).toBe(1)
    // 关键：状态仍然保留，提示用户该 frame 可能残留高亮
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)
  })

  it('clear：某 frame 上报失败时不删除状态', async () => {
    const ctx = await loadBackground()
    ctx.setFrames([
      { frameId: 0, url: 'https://example.com/' },
      { frameId: 1, url: 'https://cross-origin.example.net/' }
    ])
    // 覆盖 scheduleFrameReports 的行为：frame 0 成功 clear，frame 1 失败
    const origChrome = (globalThis as any).chrome
    origChrome.tabs.sendMessage = vi.fn(async (_tabId: number, message: any) => {
      sendMessageCalls.push({ tabId: 1, message })
      setTimeout(() => {
        bgListener!(
          {
            action: '_frameReport',
            requestId: message.requestId,
            report: { success: true, isActive: false, count: 0, isTopFrame: true }
          },
          { tab: { id: 1 }, frameId: 0, url: 'https://example.com/' },
          () => {}
        )
      }, 5)
      setTimeout(() => {
        bgListener!(
          {
            action: '_frameReport',
            requestId: message.requestId,
            report: { success: false, error: 'frame clear failed', isTopFrame: false }
          },
          { tab: { id: 1 }, frameId: 1, url: 'https://cross-origin.example.net/' },
          () => {}
        )
      }, 8)
      return {}
    })

    ctx.getStorage()[STORAGE_KEY] = [1]
    const promise = ctx.sendSidebar('clear')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.response.success).toBe(false)
    expect(resp.response.failedFrames).toBe(1)
    expect(resp.response.timeoutFrames).toBe(0)
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)
  })

  it('刷新：tabs.onUpdated status=loading 不删除持久化状态', async () => {
    const ctx = await loadBackground()
    ctx.getStorage()[STORAGE_KEY] = [1]

    // 模拟刷新过程中多次 loading 事件
    ctx.fireUpdated(1, { status: 'loading' })
    ctx.fireUpdated(1, { status: 'loading' })

    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)

    // content script 重新加载后查询初始状态应为 active
    const initial = await ctx.queryInitial(1)
    expect(initial).toEqual({ success: true, active: true })
  })

  it('导航到不可注入 URL（edge://settings）时清理状态', async () => {
    const ctx = await loadBackground()
    ctx.getStorage()[STORAGE_KEY] = [1]

    ctx.fireUpdated(1, { url: 'edge://settings' })
    await ctx.flush()
    expect(ctx.getStorage()[STORAGE_KEY] || []).not.toContain(1)
  })

  it('同站导航到可注入 URL 不清理状态（SPA 场景）', async () => {
    const ctx = await loadBackground()
    ctx.getStorage()[STORAGE_KEY] = [1]

    ctx.fireUpdated(1, { url: 'https://example.com/other-page' })
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)
  })

  it('标签页关闭时清理状态', async () => {
    const ctx = await loadBackground()
    ctx.getStorage()[STORAGE_KEY] = [1]
    ctx.fireRemoved(1)
    await ctx.flush()
    expect(ctx.getStorage()[STORAGE_KEY] || []).not.toContain(1)
  })

  it('SW 重启（模块重载）后 storage.session 状态仍可恢复', async () => {
    let ctx = await loadBackground()
    ctx.setFrames([{ frameId: 0, url: 'https://example.com/' }])
    const p1 = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(600)
    await p1
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)

    // 模拟 Service Worker 被回收后重新启动：重新导入 background
    // storage mock 保留 storageData，模拟 storage.session 持久化
    const savedStorage = { ...ctx.getStorage() }
    ctx = await loadBackground()
    Object.assign(ctx.getStorage(), savedStorage)

    const initial = await ctx.queryInitial(1)
    expect(initial).toEqual({ success: true, active: true })
  })

  it('content script 未注入时通过 scripting 兜底注入并重试', async () => {
    const ctx = await loadBackground()
    ctx.setFrames([{ frameId: 0, url: 'https://example.com/' }])
    ctx.setFirstSendRejects(true) // 第一次 sendMessage 连接失败 -> 触发注入

    const promise = ctx.sendSidebar('highlight')
    // 推进到注入 settle（120ms）+ frame 上报 + 超时窗口
    await vi.advanceTimersByTimeAsync(700)
    const resp = await promise

    expect(ctx.getScriptingCalls().length).toBe(1)
    expect(ctx.getScriptingCalls()[0].target).toEqual({ tabId: 1, allFrames: true })
    expect(resp.response.success).toBe(true)
    expect(resp.response.count).toBe(2)
  })

  it('注入后仍无 frame 响应 -> 明确提示而非误报成功', async () => {
    const ctx = await loadBackground()
    ctx.setFramesAndBehavior(
      [{ frameId: 0, url: 'https://example.com/' }],
      'respond-top-only'
    )
    // 让 frames 中只有一个 frame，但 sendMessage 第一次失败后注入；
    // 注入后第二次 sendMessage 仍不产生任何报告
    const chromeMock = (globalThis as any).chrome
    let callCount = 0
    chromeMock.tabs.sendMessage = vi.fn(async () => {
      callCount++
      if (callCount === 1) {
        throw new Error('Could not establish connection. Receiving end does not exist.')
      }
      // 第二次：注入完成，但没有 frame 上报
      return {}
    })

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(700)
    const resp = await promise

    expect(resp.success).toBe(false)
    expect(resp.response.error).toContain('未收到页面响应')
    // 高亮失败应清理状态
    expect(ctx.getStorage()[STORAGE_KEY] || []).not.toContain(1)
  })

  it('不可注入页面（edge://）拒绝注入且不持久化状态', async () => {
    const ctx = await loadBackground()
    ctx.setTabUrl('edge://settings')
    ctx.setBehavior('reject-connection')

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(700)
    const resp = await promise

    expect(resp.success).toBe(false)
    expect(resp.response.error).toContain('不支持')
    expect(ctx.getScriptingCalls().length).toBe(0)
    expect(ctx.getStorage()[STORAGE_KEY] || []).not.toContain(1)
  })

  it('非连接类 sendMessage 错误直接失败并取消聚合', async () => {
    const ctx = await loadBackground()
    ctx.setBehavior('reject-other')

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(700)
    const resp = await promise

    expect(resp.success).toBe(false)
    expect(resp.response.error).toBeTruthy()
    expect(ctx.getStorage()[STORAGE_KEY] || []).not.toContain(1)
  })

  it('getStatus 不改变持久化状态', async () => {
    const ctx = await loadBackground()
    ctx.getStorage()[STORAGE_KEY] = [1]

    const promise = ctx.sendSidebar('getStatus')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.success).toBe(true)
    expect(ctx.getStorage()[STORAGE_KEY]).toContain(1)
  })

  it('webNavigation 不可用时退化为按已上报数统计（totalFrames=reportedFrames）', async () => {
    const ctx = await loadBackground()
    ;(globalThis as any).chrome.webNavigation = undefined
    ctx.setFrames([
      { frameId: 0, url: 'https://example.com/' },
      { frameId: 1, url: 'https://cross.example.com/' }
    ])

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.response.success).toBe(true)
    expect(resp.response.reportedFrames).toBe(2)
    // 退化时无法知道真实总数，totalFrames 至少等于已上报数
    expect(resp.response.totalFrames).toBe(2)
    expect(resp.response.timeoutFrames).toBe(0)
  })

  it('非 http(s) 内部 frame 不计入预期总数', async () => {
    const ctx = await loadBackground()
    ctx.setFramesAndBehavior(
      [
        { frameId: 0, url: 'https://example.com/' },
        { frameId: 1, url: 'edge://internal-frame' },
        { frameId: 2, url: 'chrome://something' }
      ],
      'respond-top-only'
    )

    const promise = ctx.sendSidebar('highlight')
    await vi.advanceTimersByTimeAsync(600)
    const resp = await promise

    expect(resp.response.totalFrames).toBe(1)
    expect(resp.response.successFrames).toBe(1)
    expect(resp.response.timeoutFrames).toBe(0)
  })
})
