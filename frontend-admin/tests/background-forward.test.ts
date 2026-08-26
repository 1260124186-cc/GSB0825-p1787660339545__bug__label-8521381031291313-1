// ============================================
// background 多 frame 消息下发链路测试
// 通过 mock chrome API 模拟真实通信流程：
// 枚举 frame → 逐 frame 下发（必要时补注入）→ 聚合结果
// 重点验证 about:srcdoc iframe 不再被误判为受限页面，
// 高亮/清除/状态查询都会下达到该 frame 并计入聚合结果
// ============================================

import { describe, it, expect, afterEach, vi } from 'vitest'

type MessageListener = (
  message: any,
  sender: any,
  sendResponse: (response: any) => void
) => boolean | void

interface MockOptions {
  tabUrl: string
  frames: Array<{ frameId: number; url: string }>
  sendMessageImpl: (tabId: number, message: any, options: { frameId: number }) => Promise<any>
  executeScriptImpl?: (details: any) => Promise<any>
}

function setupChromeMock(options: MockOptions) {
  let messageListener: MessageListener | null = null
  const sendMessage = vi.fn(options.sendMessageImpl)
  const executeScript = vi.fn(options.executeScriptImpl ?? (() => Promise.resolve([])))

  vi.stubGlobal('chrome', {
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn((callback: MessageListener) => {
          messageListener = callback
        })
      }
    },
    action: { onClicked: { addListener: vi.fn() } },
    tabs: {
      onUpdated: { addListener: vi.fn() },
      query: vi.fn(),
      get: vi.fn(() => Promise.resolve({ id: 1, url: options.tabUrl })),
      sendMessage
    },
    scripting: { executeScript },
    webNavigation: {
      getAllFrames: vi.fn(() => Promise.resolve(options.frames))
    }
  })

  return {
    sendMessage,
    executeScript,
    getListener: () => messageListener!
  }
}

async function importBackground(): Promise<void> {
  vi.resetModules()
  await import('../src/scripts/background')
}

/** 触发 sendToContentScript 消息并等待异步响应 */
async function dispatch(listener: MessageListener, action: string): Promise<any> {
  const sendResponse = vi.fn()
  listener({ action: 'sendToContentScript', tabId: 1, contentMessage: { action } }, {}, sendResponse)
  await vi.waitFor(() => {
    expect(sendResponse).toHaveBeenCalled()
  })
  return sendResponse.mock.calls[0][0]
}

/** 模拟各 frame 内 content script 的响应 */
function fakeContentScript(responses: Record<number, (message: any) => any>) {
  return (_tabId: number, message: any, options: { frameId: number }) => {
    const handler = responses[options.frameId]
    if (!handler) {
      return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'))
    }
    return Promise.resolve(handler(message))
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('background 逐 frame 下发', () => {
  it('about:srcdoc iframe 不再被跳过：消息直达、计数并入聚合结果', async () => {
    const frames = [
      { frameId: 0, url: 'https://site.test/page' },
      { frameId: 2, url: 'about:srcdoc' },
      { frameId: 3, url: 'data:text/html,<input>' }
    ]
    const mock = setupChromeMock({
      tabUrl: 'https://site.test/page',
      frames,
      sendMessageImpl: fakeContentScript({
        0: () => ({ success: true, count: 11, elements: [{ tagName: 'input' }] }),
        2: () => ({ success: true, count: 1, elements: [{ tagName: 'input', placeholder: 'iframe input' }] })
        // frameId 3 是 data: URL，应被预检跳过，永远不会收到消息
      })
    })
    await importBackground()

    const result = await dispatch(mock.getListener(), 'highlight')

    // srcdoc frame 收到了定向消息
    expect(mock.sendMessage).toHaveBeenCalledWith(1, { action: 'highlight' }, { frameId: 2 })
    // 计数 = 顶层 11 + srcdoc 1
    expect(result.success).toBe(true)
    expect(result.response.success).toBe(true)
    expect(result.response.count).toBe(12)
    expect(result.response.frameCount).toBe(2)
    // srcdoc frame 的元素带 frameUrl 标记
    const iframeElement = result.response.elements.find((el: any) => el.frameUrl)
    expect(iframeElement).toBeDefined()
    expect(iframeElement.frameUrl).toBe('about:srcdoc')
    // 已注入的 frame 不需要补注入
    expect(mock.executeScript).not.toHaveBeenCalled()
    // data: frame 被跳过且给出原因，sendMessage 未对其调用
    expect(result.response.skippedFrames).toHaveLength(1)
    expect(result.response.skippedFrames[0].frameId).toBe(3)
    expect(result.response.skippedFrames[0].reason).toContain('受限')
    expect(mock.sendMessage).not.toHaveBeenCalledWith(1, expect.anything(), { frameId: 3 })
  })

  it('srcdoc frame 未注入时自动补注入后重试成功', async () => {
    let frame2Calls = 0
    const mock = setupChromeMock({
      tabUrl: 'https://site.test/page',
      frames: [
        { frameId: 0, url: 'https://site.test/page' },
        { frameId: 2, url: 'about:srcdoc' }
      ],
      sendMessageImpl: (_tabId, _message, options) => {
        if (options.frameId === 0) {
          return Promise.resolve({ success: true, count: 3, elements: [] })
        }
        // 第一次连接失败（未注入），补注入后成功
        frame2Calls++
        if (frame2Calls === 1) {
          return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'))
        }
        return Promise.resolve({ success: true, count: 1, elements: [] })
      }
    })
    await importBackground()

    const result = await dispatch(mock.getListener(), 'highlight')

    expect(mock.executeScript).toHaveBeenCalledWith({
      target: { tabId: 1, frameIds: [2] },
      files: ['scripts/content.js']
    })
    expect(frame2Calls).toBe(2)
    expect(result.response.count).toBe(4)
    expect(result.response.skippedFrames).toBeUndefined()
  })

  it('clear 下达到 srcdoc frame：各 frame 清除数量累加', async () => {
    const cleared: number[] = []
    const mock = setupChromeMock({
      tabUrl: 'https://site.test/page',
      frames: [
        { frameId: 0, url: 'https://site.test/page' },
        { frameId: 2, url: 'about:srcdoc' }
      ],
      sendMessageImpl: (_tabId, message, options) => {
        expect(message.action).toBe('clear')
        cleared.push(options.frameId)
        return Promise.resolve({ success: true, count: options.frameId === 0 ? 11 : 1 })
      }
    })
    await importBackground()

    const result = await dispatch(mock.getListener(), 'clear')

    // 顶层与 srcdoc frame 都收到了 clear
    expect(cleared).toContain(0)
    expect(cleared).toContain(2)
    expect(result.response.success).toBe(true)
    expect(result.response.count).toBe(12)
  })

  it('getStatus 聚合：srcdoc frame 的高亮状态并入总数', async () => {
    const mock = setupChromeMock({
      tabUrl: 'https://site.test/page',
      frames: [
        { frameId: 0, url: 'https://site.test/page' },
        { frameId: 2, url: 'about:srcdoc' }
      ],
      sendMessageImpl: fakeContentScript({
        0: () => ({ success: true, isHighlighted: true, count: 5, elements: [] }),
        2: () => ({ success: true, isHighlighted: true, count: 1, elements: [] })
      })
    })
    await importBackground()

    const result = await dispatch(mock.getListener(), 'getStatus')

    expect(result.response.isHighlighted).toBe(true)
    expect(result.response.count).toBe(6)
  })

  it('srcdoc frame 补注入也失败：跳过并给出明确原因，不影响其它 frame', async () => {
    const mock = setupChromeMock({
      tabUrl: 'https://site.test/page',
      frames: [
        { frameId: 0, url: 'https://site.test/page' },
        { frameId: 2, url: 'about:srcdoc' }
      ],
      sendMessageImpl: fakeContentScript({
        0: () => ({ success: true, count: 3, elements: [] })
      }),
      executeScriptImpl: () => Promise.reject(new Error('Cannot access contents of the page'))
    })
    await importBackground()

    const result = await dispatch(mock.getListener(), 'highlight')

    expect(result.response.success).toBe(true)
    expect(result.response.count).toBe(3)
    expect(result.response.skippedFrames).toHaveLength(1)
    expect(result.response.skippedFrames[0].frameId).toBe(2)
    expect(result.response.skippedFrames[0].reason).toContain('权限')
  })

  it('顶层为受限页面：整体失败并提示，不下发任何消息', async () => {
    const mock = setupChromeMock({
      tabUrl: 'edge://settings/',
      frames: [],
      sendMessageImpl: vi.fn() as any
    })
    await importBackground()

    const result = await dispatch(mock.getListener(), 'highlight')

    expect(result.success).toBe(false)
    expect(result.error).toContain('内置页面')
    expect(mock.sendMessage).not.toHaveBeenCalled()
  })
})
