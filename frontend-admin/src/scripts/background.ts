// ============================================
// Background Service Worker - 后台服务
//
// 职责：
// 1. 持久化每个标签页的高亮激活状态（chrome.storage.session，SW 重启不丢失）
// 2. 向所有 frame 广播消息并聚合各 frame 上报（含跨域 iframe）
// 3. 通过 chrome.webNavigation 获取真实 frame 总数，区分成功/失败/超时
// 4. content script 未注入时通过 chrome.scripting 兜底注入
// 5. 仅当 content script 成功响应时才更新激活状态；
//    clear 必须所有 frame 都确认关闭才删除状态，避免残留与状态不一致
// ============================================

import {
  aggregateFrameReports,
  isInjectableUrl,
  isCountableFrameUrl,
  formatInjectionError,
  type FrameReport,
  type AggregateAction
} from './aggregation'
import type { HighlightResponse, FrameReportPayload, HighlightAction } from '@/types'

const STORAGE_KEY = 'edge_input_highlighter_active_tabs'
const REPORT_TIMEOUT_MS = 500
const INJECTION_SETTLE_MS = 120

// ------------------------------------------------------------
// 激活状态持久化（chrome.storage.session，SW 被回收后仍可恢复）
// ------------------------------------------------------------
class ActiveTabsStore {
  private cache: Set<number> | null = null
  private loading: Promise<Set<number>> | null = null

  private async load(): Promise<Set<number>> {
    if (this.cache) return this.cache
    if (this.loading) return this.loading
    this.loading = (async () => {
      try {
        const result = await chrome.storage.session.get(STORAGE_KEY)
        this.cache = new Set<number>((result[STORAGE_KEY] as number[]) || [])
      } catch {
        // storage.session 不可用时回退到内存（重启后丢失，但不影响功能）
        this.cache = new Set<number>()
      }
      this.loading = null
      return this.cache
    })()
    return this.loading
  }

  async has(tabId: number): Promise<boolean> {
    const set = await this.load()
    return set.has(tabId)
  }

  async add(tabId: number): Promise<void> {
    const set = await this.load()
    if (!set.has(tabId)) {
      set.add(tabId)
      await this.persist()
    }
  }

  async delete(tabId: number): Promise<void> {
    const set = await this.load()
    if (set.has(tabId)) {
      set.delete(tabId)
      await this.persist()
    }
  }

  /** 测试/重置用：清空内存与持久化存储 */
  async clear(): Promise<void> {
    this.cache = new Set<number>()
    try {
      await chrome.storage.session.remove(STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }

  private async persist(): Promise<void> {
    if (!this.cache) return
    const arr = [...this.cache]
    try {
      await chrome.storage.session.set({ [STORAGE_KEY]: arr })
    } catch {
      // storage.session 写入失败时静默降级（内存状态仍然有效）
    }
  }
}

const activeTabs = new ActiveTabsStore()

// ------------------------------------------------------------
// 多 frame 报告聚合
// ------------------------------------------------------------
interface PendingRequest {
  tabId: number
  action: AggregateAction
  totalFrames: number
  reports: Map<number, FrameReportPayload>
  timer: ReturnType<typeof setTimeout>
  resolve: (result: HighlightResponse) => void
}

const pendingRequests = new Map<string, PendingRequest>()

function generateRequestId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function isConnectionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error)
  return (
    msg.includes('Could not establish connection') ||
    msg.includes('Receiving end does not exist') ||
    msg.includes('message port closed') ||
    msg.includes('No receiver')
  )
}

/**
 * 获取标签页中预期会运行 content script 的 frame 总数。
 * 使用 chrome.webNavigation.getAllFrames；不可用时返回 0（退化为按已上报数统计）。
 */
async function getExpectedFrameCount(tabId: number): Promise<number> {
  try {
    if (!chrome.webNavigation || typeof chrome.webNavigation.getAllFrames !== 'function') {
      return 0
    }
    const frames = await chrome.webNavigation.getAllFrames({ tabId })
    if (!frames || frames.length === 0) return 0
    return frames.filter((f) => isCountableFrameUrl(f.url)).length
  } catch {
    return 0
  }
}

/**
 * 开始收集指定 requestId 的 frame 上报，超时后自动聚合。
 */
function collectReports(
  requestId: string,
  tabId: number,
  action: AggregateAction,
  totalFrames: number,
  timeout: number
): Promise<HighlightResponse> {
  return new Promise<HighlightResponse>((resolve) => {
    const timer = setTimeout(() => {
      finalizeRequest(requestId)
    }, timeout)

    pendingRequests.set(requestId, {
      tabId,
      action,
      totalFrames,
      reports: new Map(),
      timer,
      resolve
    })
  })
}

function finalizeRequest(requestId: string): void {
  const req = pendingRequests.get(requestId)
  if (!req) return
  pendingRequests.delete(requestId)
  clearTimeout(req.timer)

  const reports: FrameReport[] = []
  for (const report of req.reports.values()) {
    reports.push(report)
  }

  const aggregated = aggregateFrameReports(reports, req.totalFrames, req.action)

  req.resolve({
    success: aggregated.success,
    isHighlighted: aggregated.isHighlighted,
    count: aggregated.count,
    elements: aggregated.elements,
    errors: aggregated.errors.length > 0 ? aggregated.errors : undefined,
    reportedFrames: aggregated.reportedFrames,
    successFrames: aggregated.successFrames,
    failedFrames: aggregated.failedFrames,
    timeoutFrames: aggregated.timeoutFrames,
    totalFrames: aggregated.totalFrames,
    fullySettled: aggregated.fullySettled
  })
}

function cancelRequest(requestId: string, error: Error): void {
  const req = pendingRequests.get(requestId)
  if (!req) return
  pendingRequests.delete(requestId)
  clearTimeout(req.timer)
  req.resolve({
    success: false,
    error: error.message
  })
}

// ------------------------------------------------------------
// content script 注入兜底
// ------------------------------------------------------------
async function injectContentScript(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (!tab || !tab.url || !isInjectableUrl(tab.url)) {
    throw new Error('当前页面不支持输入框高亮（浏览器内部页面或扩展商店页面受限制）')
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['scripts/content.js']
    })
  } catch (err) {
    throw new Error(formatInjectionError(err))
  }

  // 等待脚本完成初始化（注册 guard 与监听器）
  await new Promise((r) => setTimeout(r, INJECTION_SETTLE_MS))
}

// ------------------------------------------------------------
// 广播 + 聚合（核心通信方法）
// ------------------------------------------------------------
async function broadcastAndAggregate(
  tabId: number,
  action: HighlightAction
): Promise<HighlightResponse> {
  const requestId = generateRequestId()
  // 在广播前获取真实 frame 总数，以便识别未响应（超时）的跨域 iframe
  const totalFrames = await getExpectedFrameCount(tabId)
  const reportPromise = collectReports(
    requestId,
    tabId,
    action as AggregateAction,
    totalFrames,
    REPORT_TIMEOUT_MS
  )

  let injected = false
  try {
    await chrome.tabs.sendMessage(tabId, { action, requestId })
  } catch (err) {
    if (!isConnectionError(err)) {
      cancelRequest(requestId, new Error(formatInjectionError(err)))
      return reportPromise
    }
    // 无 content script 接收 -> 注入后重试
    try {
      await injectContentScript(tabId)
      injected = true
      // 注入后 frame 总数可能变化，重新获取一次
      const refreshedTotal = await getExpectedFrameCount(tabId)
      const req = pendingRequests.get(requestId)
      if (req) req.totalFrames = refreshedTotal
      await chrome.tabs.sendMessage(tabId, { action, requestId })
    } catch (injectErr) {
      cancelRequest(
        requestId,
        injectErr instanceof Error ? injectErr : new Error(formatInjectionError(injectErr))
      )
    }
  }

  const result = await reportPromise

  // 注入后仍无任何 frame 响应 -> 给出明确提示
  if (injected && result.reportedFrames === 0) {
    return {
      success: false,
      error: '脚本已注入但未收到页面响应，请刷新页面后重试'
    }
  }

  return result
}

// ------------------------------------------------------------
// 事件：标签页导航 / 关闭
// 注意：不能在 status==='loading' 时删除持久化状态，否则刷新页面后
// content script 查询 queryInitialState 会得到 false，无法自动恢复高亮。
// 仅在导航到不可注入的 URL（如 edge://settings）或标签页关闭时清理。
// ------------------------------------------------------------
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !isInjectableUrl(changeInfo.url)) {
    activeTabs.delete(tabId)
  }
})

chrome.tabs.onRemoved.addListener((tabId) => {
  activeTabs.delete(tabId)
})

// ------------------------------------------------------------
// 扩展安装
// ------------------------------------------------------------
chrome.runtime.onInstalled.addListener((details) => {
  console.log('[Input Highlighter] 扩展已安装', details.reason)
  if (chrome.sidePanel) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error) => console.error('[Input Highlighter] 侧边栏设置失败:', error))
  }
})

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id && chrome.sidePanel) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id })
    } catch (error) {
      console.error('[Input Highlighter] 打开侧边栏失败:', error)
    }
  }
})

// ------------------------------------------------------------
// 统一消息监听
// ------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // ---------- content script 单 frame 上报 ----------
  if (message && message.action === '_frameReport' && message.requestId) {
    const req = pendingRequests.get(message.requestId)
    if (req) {
      const frameId = sender.frameId ?? 0
      req.reports.set(frameId, message.report as FrameReportPayload)
    }
    sendResponse({ received: true })
    return false
  }

  // ---------- content script 查询初始状态 ----------
  if (message && message.action === 'queryInitialState') {
    const tabId = sender.tab?.id
    if (tabId != null) {
      activeTabs.has(tabId).then((active) => {
        sendResponse({ success: true, active })
      })
      return true // async
    }
    sendResponse({ success: true, active: false })
    return false
  }

  // ---------- 获取当前标签页 ----------
  if (message && message.action === 'getCurrentTab') {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => {
        if (tabs && tabs.length > 0) {
          sendResponse({ success: true, tab: tabs[0] })
        } else {
          sendResponse({ success: false, error: '未找到活动标签页' })
        }
      })
      .catch((error) => {
        sendResponse({ success: false, error: error?.message || '获取标签页失败' })
      })
    return true
  }

  // ---------- 侧边栏：高亮 / 清除 / 查询状态 ----------
  if (message && message.action === 'sendToContentScript' && message.tabId != null) {
    const tabId = message.tabId as number
    const contentAction = message.contentMessage?.action as HighlightAction

    if (!contentAction) {
      sendResponse({ success: false, error: '无效的操作' })
      return false
    }

    broadcastAndAggregate(tabId, contentAction)
      .then(async (result) => {
        // 状态更新严格以 content script 聚合结果为准
        if (contentAction === 'highlight') {
          if (result.success) {
            await activeTabs.add(tabId)
          } else {
            // 高亮失败，确保不残留激活状态
            await activeTabs.delete(tabId)
          }
        } else if (contentAction === 'clear') {
          // 只有所有 frame 都成功确认关闭（success 对 clear 语义即 fullySettled）
          // 才删除激活态；部分失败/超时时保留状态，避免"状态已清但实际残留"
          if (result.success) {
            await activeTabs.delete(tabId)
          }
        }
        // getStatus 不改变持久化状态
        sendResponse({ success: result.success, response: result })
      })
      .catch(async (error) => {
        if (contentAction === 'highlight') {
          await activeTabs.delete(tabId)
        }
        // clear 通信异常时不删除状态，等待用户重试
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : '操作失败'
        })
      })
    return true
  }

  // ---------- 侧边栏：轻量查询激活状态 ----------
  if (message && message.action === 'getTabActiveState' && message.tabId != null) {
    activeTabs
      .has(message.tabId as number)
      .then((active) => sendResponse({ success: true, active }))
      .catch(() => sendResponse({ success: true, active: false }))
    return true
  }

  // 默认
  sendResponse({ received: true })
  return false
})

console.log('[Input Highlighter] Background service worker 已启动')
