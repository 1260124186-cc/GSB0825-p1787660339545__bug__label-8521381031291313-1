// ============================================
// Background Service Worker - 后台服务
// ============================================
//
// 职责：
// 1. 管理侧边栏打开行为；
// 2. 为侧边栏查询当前活动标签页；
// 3. 把高亮消息分发到标签页的「所有 frame」（含跨域 iframe），
//    并聚合各 frame 的结果；
// 4. content script 未注入时（页面刷新后未加载完成、脚本丢失等）
//    自动通过 chrome.scripting 注入并重试；
// 5. 浏览器内置页 / 商店页等受限页面返回友好错误。

interface FrameResult {
  frameId: number
  ok: boolean
  response?: any
  error?: string
  injected?: boolean
}

// 扩展安装时初始化
chrome.runtime.onInstalled.addListener((details) => {
  console.log('[Input Highlighter] 扩展已安装', details.reason)

  // 设置侧边栏行为
  if (chrome.sidePanel) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .then(() => {
        console.log('[Input Highlighter] 侧边栏行为设置成功')
      })
      .catch((error) => {
        console.error('[Input Highlighter] 侧边栏行为设置失败:', error)
      })
  }
})

// 点击扩展图标时打开侧边栏
chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id !== undefined && chrome.sidePanel) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id })
      console.log('[Input Highlighter] 侧边栏已打开')
    } catch (error) {
      console.error('[Input Highlighter] 打开侧边栏失败:', error)
    }
  }
})

// 监听标签页更新（页面刷新 / 跳转后 content script 会重新注入，状态自然重置）
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    console.log(`[Input Highlighter] 标签页 ${tabId} 加载完成`)
  }
})

/**
 * 判断 URL 是否为扩展无法运行的受限页面
 * （浏览器内置页、商店页、扩展页等；file:// 在用户授权后可注入，交由注入结果判断）
 */
function isRestrictedUrl(url?: string): boolean {
  if (!url) return false
  // 浏览器内置页 / 扩展页 / 调试页 / 本地特殊协议页均无法注入 content script
  if (
    /^(chrome|chrome-untrusted|edge|about|view-source|data|blob|devtools|chrome-extension|extension):/i.test(
      url
    )
  ) {
    return true
  }
  if (
    /^https:\/\/chrome\.google\.com\/webstore/i.test(url) ||
    /^https:\/\/chromewebstore\.google\.com/i.test(url) ||
    /^https:\/\/microsoftedge\.microsoft\.com\/(addons|webstore)/i.test(url) ||
    /^https:\/\/addons\.mozilla\.org/i.test(url)
  ) {
    return true
  }
  return false
}

/**
 * 获取标签页内所有 frameId（需要 webNavigation 权限），失败时退化为顶层 frame
 */
async function getAllFrameIds(tabId: number): Promise<number[]> {
  try {
    if (chrome.webNavigation && typeof chrome.webNavigation.getAllFrames === 'function') {
      const frames = await chrome.webNavigation.getAllFrames({ tabId })
      if (frames && frames.length > 0) {
        return frames.map((f) => f.frameId)
      }
    }
  } catch (error) {
    console.warn('[Input Highlighter] 获取 frame 列表失败，退化为顶层 frame:', error)
  }
  return [0]
}

/**
 * 向单个 frame 发送消息；失败时尝试注入 content script 后重试一次。
 * 仅主动操作（highlight / clear）允许注入重试；getStatus / ping 为被动
 * 状态查询，不应触发脚本注入，失败直接返回由上层静默处理。
 */
async function sendToFrame(
  tabId: number,
  frameId: number,
  message: any,
  allowInject: boolean
): Promise<FrameResult> {
  const trySend = async (): Promise<any> => {
    // MV3：chrome.tabs.sendMessage 支持 options.frameId，可精确定位 frame
    return chrome.tabs.sendMessage(tabId, message, { frameId })
  }

  try {
    const response = await trySend()
    return { frameId, ok: true, response }
  } catch (firstError) {
    const firstMsg = firstError instanceof Error ? firstError.message : String(firstError)

    // 仅在「接收端不存在」时尝试注入（页面未加载完 / 脚本未注入）
    const notInjected =
      firstMsg.includes('Could not establish connection') ||
      firstMsg.includes('Receiving end does not exist') ||
      firstMsg.includes('no receiver')

    if (!notInjected || !chrome.scripting || !allowInject) {
      return { frameId, ok: false, error: firstMsg }
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        files: ['scripts/content.js']
      })
    } catch (injectError) {
      const injectMsg =
        injectError instanceof Error ? injectError.message : String(injectError)
      console.warn(
        `[Input Highlighter] frame ${frameId} 注入 content script 失败:`,
        injectMsg
      )
      return { frameId, ok: false, error: injectMsg }
    }

    // 注入完成后重试一次
    try {
      const response = await trySend()
      return { frameId, ok: true, response, injected: true }
    } catch (retryError) {
      return {
        frameId,
        ok: false,
        error: retryError instanceof Error ? retryError.message : String(retryError)
      }
    }
  }
}

/**
 * 向标签页所有 frame 分发消息并聚合结果。
 * 仅 highlight / clear 主动操作允许注入重试并向用户上报部分失败警告；
 * getStatus / ping 等被动查询静默处理失败 frame。
 */
async function broadcastToTab(tabId: number, contentMessage: any): Promise<any> {
  const actionName: string | undefined =
    contentMessage && typeof contentMessage.action === 'string'
      ? contentMessage.action
      : undefined
  const isActiveOperation = actionName === 'highlight' || actionName === 'clear'

  const frameIds = await getAllFrameIds(tabId)

  const results = await Promise.all(
    frameIds.map((frameId) => sendToFrame(tabId, frameId, contentMessage, isActiveOperation))
  )

  const succeeded = results.filter((r) => r.ok && r.response && r.response.success)
  const failed = results.filter((r) => !(r.ok && r.response && r.response.success))
  const failedCount = failed.length
  const injectedCount = results.filter((r) => r.injected).length

  if (succeeded.length === 0) {
    const firstError = failed[0]?.error
    return {
      success: false,
      error: '内容脚本未加载或当前页面不支持扩展运行，请刷新页面后在普通网页上重试',
      detail: firstError,
      framesTotal: results.length,
      framesFailed: failedCount
    }
  }

  // 聚合各 frame 的结果
  const aggregated: any = {
    success: true,
    count: 0,
    elements: [] as any[],
    isHighlighted: false,
    framesResponded: succeeded.length,
    framesFailed: failedCount,
    framesTotal: results.length,
    injectedFrames: injectedCount
  }

  succeeded.forEach((r) => {
    const resp = r.response
    if (typeof resp.count === 'number') aggregated.count += resp.count
    if (Array.isArray(resp.elements)) aggregated.elements.push(...resp.elements)
    if (resp.isHighlighted) aggregated.isHighlighted = true
    if (resp.ready !== undefined) aggregated.ready = resp.ready
  })

  // 部分 frame 失败（跨域 iframe / 无权限 / 注入失败）：整体仍算成功，
  // 但主动操作必须明确告知用户结果不完整，并可重试；被动查询静默处理
  if (isActiveOperation && failedCount > 0) {
    const verb = actionName === 'clear' ? '清除标识' : '扫描'
    aggregated.warning =
      `有 ${failedCount} 个框架（iframe）未能${verb}（可能为跨域页面或无访问权限），` +
      `当前结果可能不完整。可点击「重试」再次尝试。`
    aggregated.failedFrameIds = failed.map((r) => r.frameId)
    console.warn(
      '[Input Highlighter] 部分 frame 处理失败:',
      failed.map((r) => ({ frameId: r.frameId, error: r.error }))
    )
  }

  return aggregated
}

// 监听来自 content script 或 sidebar 的消息
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.action !== 'string') {
    sendResponse({ success: false, error: '无效的消息' })
    return false
  }

  // 处理获取当前活动标签页的请求
  if (message.action === 'getCurrentTab') {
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
        console.error('[Input Highlighter] 获取当前标签页失败:', error)
        sendResponse({ success: false, error: error.message || '获取标签页失败' })
      })
    return true // 异步响应
  }

  // 处理转发消息到 content script 的请求（分发到所有 frame 并聚合）
  if (message.action === 'sendToContentScript' && typeof message.tabId === 'number') {
    const tabId = message.tabId as number

    // 先检查当前页面是否为受限页面
    chrome.tabs
      .get(tabId)
      .then(async (tab) => {
        if (isRestrictedUrl(tab.url)) {
          sendResponse({
            success: false,
            error:
              '当前页面为浏览器内置页或扩展商店页，扩展无法在此运行，请切换到普通网页（http/https）后重试'
          })
          return
        }

        try {
          const aggregated = await broadcastToTab(tabId, message.contentMessage)
          sendResponse({ success: aggregated.success, response: aggregated, error: aggregated.error })
        } catch (error) {
          console.error('[Input Highlighter] 分发消息失败:', error)
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : '发送消息失败'
          })
        }
      })
      .catch((error) => {
        console.error('[Input Highlighter] 获取标签页信息失败:', error)
        sendResponse({
          success: false,
          error: error.message || '无法获取标签页信息，请刷新页面后重试'
        })
      })

    return true // 异步响应
  }

  // 默认响应
  sendResponse({ received: true })
  return false
})

console.log('[Input Highlighter] Background service worker 已启动')
