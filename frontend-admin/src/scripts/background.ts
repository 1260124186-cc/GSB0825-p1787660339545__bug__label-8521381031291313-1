// ============================================
// Background Service Worker - 后台服务
// ============================================

// 无法注入内容脚本的受限页面前缀（浏览器内部页 / 扩展商店等）
const RESTRICTED_URL_PATTERNS = [
  /^chrome:\/\//i,
  /^edge:\/\//i,
  /^about:/i,
  /^chrome-extension:\/\//i,
  /^edge-extension:\/\//i,
  /^devtools:\/\//i,
  /^view-source:/i,
  /^https:\/\/chrome\.google\.com\/webstore/i,
  /^https:\/\/microsoftedge\.microsoft\.com\/addons/i
]

function isRestrictedUrl(url?: string): boolean {
  if (!url) return true
  return RESTRICTED_URL_PATTERNS.some(re => re.test(url))
}

// 扩展安装时初始化
chrome.runtime.onInstalled.addListener((details) => {
  console.log('[Input Highlighter] 扩展已安装', details.reason)

  if (chrome.sidePanel) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
      .then(() => console.log('[Input Highlighter] 侧边栏行为设置成功'))
      .catch((error) => console.error('[Input Highlighter] 侧边栏行为设置失败:', error))
  }
})

// 点击扩展图标时打开侧边栏
chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id && chrome.sidePanel) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id })
      console.log('[Input Highlighter] 侧边栏已打开')
    } catch (error) {
      console.error('[Input Highlighter] 打开侧边栏失败:', error)
    }
  }
})

// ---------- 跨执行世界的 SPA 路由通知 ----------
// content script 运行在 isolated world，直接改写页面的 history.pushState/replaceState
// 无法可靠捕获页面自身（main world）发起的路由切换。改由 background 监听
// chrome.webNavigation 的 history 事件（这些事件对 SPA 的 pushState/replaceState、
// hash 变化均生效），再定向通知对应 tab/frame 的 content script 重扫。
function notifyRouteChanged(tabId: number, frameId: number): void {
  chrome.tabs
    .sendMessage(tabId, { action: 'routeChanged' }, { frameId })
    .catch(() => {
      /* content script 未激活/未注入时忽略 */
    })
}

if (chrome.webNavigation) {
  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    notifyRouteChanged(details.tabId, details.frameId)
  })
  chrome.webNavigation.onReferenceFragmentUpdated.addListener((details) => {
    notifyRouteChanged(details.tabId, details.frameId)
  })
}

/**
 * 探测目标标签页某个 frame 的 content script 是否已注入（通过 ping）。
 */
async function isContentScriptReady(tabId: number, frameId: number): Promise<boolean> {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { action: 'ping' }, { frameId })
    return !!(res && res.success)
  } catch {
    return false
  }
}

/**
 * 列出标签页内所有 frame（主框架 + 各层 iframe，含跨域 iframe）。
 * 失败时退化为仅主框架，保证功能可用。
 */
async function listFrameIds(tabId: number): Promise<number[]> {
  try {
    if (chrome.webNavigation?.getAllFrames) {
      const frames = await chrome.webNavigation.getAllFrames({ tabId })
      if (frames && frames.length > 0) {
        return frames
          // 过滤掉无法注入脚本的受限 frame（about:blank 之外的浏览器内部页等）
          .filter(f => !isRestrictedUrl(f.url) || f.url === 'about:blank')
          .map(f => f.frameId)
      }
    }
  } catch {
    /* 忽略，退化为主框架 */
  }
  return [0]
}

/**
 * 兜底注入 content script 到指定 frame（脚本尚未注入时）。
 */
async function ensureContentScript(tabId: number, frameId: number): Promise<boolean> {
  if (await isContentScriptReady(tabId, frameId)) return true

  if (!chrome.scripting) return false

  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['scripts/content.js']
    })
  } catch {
    // 跨域/受限 frame 可能拒绝注入，容错跳过
    return false
  }

  for (let i = 0; i < 5; i++) {
    if (await isContentScriptReady(tabId, frameId)) return true
    await new Promise(r => setTimeout(r, 100))
  }
  return false
}

/**
 * 向标签页内所有 frame 广播消息并聚合结果。
 * 单个 frame 失败（跨域受限、脚本拒绝注入等）不影响其它 frame，
 * 只要有任一 frame 成功即视为整体成功。
 */
async function broadcastToFrames(
  tabId: number,
  contentMessage: { action: string }
): Promise<{ success: boolean; count: number; elements: unknown[]; isHighlighted: boolean; error?: string }> {
  const frameIds = await listFrameIds(tabId)

  const results = await Promise.all(
    frameIds.map(async (frameId) => {
      try {
        const ready = await ensureContentScript(tabId, frameId)
        if (!ready) return null
        const res = await chrome.tabs.sendMessage(tabId, contentMessage, { frameId })
        return res && res.success ? res : null
      } catch {
        return null
      }
    })
  )

  const ok = results.filter((r): r is NonNullable<typeof r> => r !== null)
  const count = ok.reduce((sum, r) => sum + (r.count || 0), 0)
  // 各 frame 的输入框信息合并展示（仅主框架通常有内容，iframe 也一并计入）
  const elements = ok.flatMap(r => (Array.isArray(r.elements) ? r.elements : []))
  const isHighlighted = ok.some(r => r.isHighlighted)

  if (ok.length === 0) {
    return {
      success: false,
      count: 0,
      elements: [],
      isHighlighted: false,
      error: '内容脚本未加载，请刷新页面后重试'
    }
  }

  return { success: true, count, elements, isHighlighted }
}

/**
 * 将错误信息转换为面向用户的友好文案。
 */
function toFriendlyError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error || '')
  if (msg.includes('Could not establish connection') ||
      msg.includes('Receiving end does not exist')) {
    return '内容脚本未加载，请刷新页面后重试'
  }
  if (msg.includes('Cannot access') ||
      msg.includes('cannot be scripted') ||
      msg.includes('extensions gallery') ||
      msg.includes('showing error page')) {
    return '当前页面不支持高亮（浏览器内部页或受保护页面），请在普通网页上使用'
  }
  return msg || '操作失败'
}

// 监听来自 content script 或 sidebar 的消息
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[Input Highlighter] Background收到消息:', message?.action, '来自:', sender?.id)

  // 获取当前活动标签页
  if (message.action === 'getCurrentTab') {
    chrome.tabs.query({ active: true, currentWindow: true })
      .then((tabs) => {
        if (tabs && tabs.length > 0) {
          sendResponse({ success: true, tab: tabs[0] })
        } else {
          sendResponse({ success: false, error: '未找到活动标签页' })
        }
      })
      .catch((error) => {
        console.error('[Input Highlighter] 获取当前标签页失败:', error)
        sendResponse({ success: false, error: error.message || '获取标签页失败' })
      })
    return true
  }

  // 转发消息到 content script（按 frame 广播、带注入兜底与受限页面判断）
  if (message.action === 'sendToContentScript' && message.tabId) {
    const tabId = message.tabId as number

    ;(async () => {
      try {
        // 先判断主页面是否可注入
        const tab = await chrome.tabs.get(tabId)
        if (isRestrictedUrl(tab.url)) {
          sendResponse({
            success: false,
            error: '当前页面不支持高亮（浏览器内部页或受保护页面），请在普通网页上使用'
          })
          return
        }

        // 向所有 frame（含跨域 iframe）广播并聚合结果
        const aggregated = await broadcastToFrames(tabId, message.contentMessage)

        if (!aggregated.success) {
          sendResponse({ success: false, error: aggregated.error || '操作失败' })
          return
        }

        // response 字段与单 frame 时保持一致，供侧边栏直接读取
        sendResponse({
          success: true,
          response: {
            success: true,
            count: aggregated.count,
            elements: aggregated.elements,
            isHighlighted: aggregated.isHighlighted
          }
        })
      } catch (error) {
        console.error('[Input Highlighter] 发送消息到content script失败:', error)
        sendResponse({ success: false, error: toFriendlyError(error) })
      }
    })()

    return true
  }

  sendResponse({ received: true })
  return false
})

console.log('[Input Highlighter] Background service worker 已启动')
