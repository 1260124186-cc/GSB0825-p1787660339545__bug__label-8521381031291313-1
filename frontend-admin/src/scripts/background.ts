// ============================================
// Background Service Worker - 后台服务
// ============================================

import { aggregateFrameOutcomes, type FrameOutcome } from './frame-aggregate'
import { isRestrictedUrl, truncateUrl } from './url-filter'

// 扩展安装时初始化
chrome.runtime.onInstalled.addListener((details) => {
  console.log('[Input Highlighter] 扩展已安装', details.reason)

  // 设置侧边栏行为
  if (chrome.sidePanel) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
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
  if (tab.id && chrome.sidePanel) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id })
      console.log('[Input Highlighter] 侧边栏已打开')
    } catch (error) {
      console.error('[Input Highlighter] 打开侧边栏失败:', error)
    }
  }
})

// 监听标签页更新，用于在页面刷新时重置状态
chrome.tabs.onUpdated.addListener((tabId, changeInfo, _tab) => {
  if (changeInfo.status === 'complete') {
    console.log(`[Input Highlighter] 标签页 ${tabId} 加载完成`)
  }
})

interface ForwardResult {
  success: boolean
  response?: unknown
  error?: string
}

/**
 * 向单个 frame 下发消息。
 * about:blank / about:srcdoc 继承父页面源，正常下发；
 * 受限/无权限/已导航的 frame 返回失败原因，由聚合层统一收集。
 */
async function sendToFrame(tabId: number, frameId: number, url: string, message: unknown): Promise<FrameOutcome> {
  if (isRestrictedUrl(url)) {
    return { frameId, url: truncateUrl(url), ok: false, reason: '受限页面（浏览器内置页或 data: URL），无法注入脚本' }
  }

  // 第一次尝试：content script 已由 manifest 正常注入
  try {
    const response = await chrome.tabs.sendMessage(tabId, message, { frameId })
    return { frameId, url, ok: true, response }
  } catch {
    // 连接失败，进入补注入流程
  }

  // 动态补注入（content.js 内有防重复注入保护）
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['scripts/content.js']
    })
    const response = await chrome.tabs.sendMessage(tabId, message, { frameId })
    return { frameId, url, ok: true, response }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : ''
    console.warn(`[Input Highlighter] frame ${frameId} (${truncateUrl(url, 60)}) 下发失败:`, errorMessage)

    let reason = 'frame 无法访问，已跳过'
    if (/cannot access|permission|not allowed|cannot be scripted|opaque origin/i.test(errorMessage)) {
      reason = '扩展没有访问该 iframe 的权限（跨域受限），已跳过'
    } else if (/no frame with id|frame was removed|frame.*detached/i.test(errorMessage)) {
      reason = 'iframe 已关闭或正在导航，已跳过'
    }
    return { frameId, url: truncateUrl(url), ok: false, reason }
  }
}

/**
 * 枚举标签页内全部 frame，逐 frame 下发消息并聚合结果。
 * 覆盖同源/跨域 iframe；无法访问的 frame 跳过并在响应中给出明确提示。
 */
async function forwardToContentScript(tabId: number, contentMessage: unknown): Promise<ForwardResult> {
  // 校验标签页与顶层页面是否可用
  let tab: chrome.tabs.Tab
  try {
    tab = await chrome.tabs.get(tabId)
  } catch {
    return { success: false, error: '目标标签页不存在或已关闭' }
  }
  if (tab.url && isRestrictedUrl(tab.url)) {
    return { success: false, error: '当前页面是浏览器内置页面，无法使用高亮功能' }
  }

  // 枚举所有 frame（需要 webNavigation 权限）；失败时退化为只处理顶层 frame
  let frames: Array<{ frameId: number; url: string }> = []
  try {
    if (chrome.webNavigation?.getAllFrames) {
      const allFrames = await chrome.webNavigation.getAllFrames({ tabId })
      frames = (allFrames || []).map(f => ({ frameId: f.frameId, url: f.url || '' }))
    }
  } catch (error) {
    console.warn('[Input Highlighter] 枚举 frame 失败，仅处理顶层 frame:', error)
  }
  if (frames.length === 0) {
    frames = [{ frameId: 0, url: tab.url || '' }]
  }

  // 逐 frame 并行下发
  const outcomes = await Promise.all(
    frames.map(f => sendToFrame(tabId, f.frameId, f.url, contentMessage))
  )

  const aggregated = aggregateFrameOutcomes(outcomes)
  if (aggregated.skippedFrames?.length) {
    console.warn('[Input Highlighter] 已跳过的 frame:', aggregated.skippedFrames)
  }

  if (!aggregated.success) {
    return { success: false, error: aggregated.error || '所有 frame 均无法访问' }
  }
  return { success: true, response: aggregated }
}

// 监听来自content script或sidebar的消息
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[Input Highlighter] Background收到消息:', message, '来自:', sender)

  // 处理获取当前活动标签页的请求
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
    return true // 保持消息通道开放以支持异步响应
  }

  // 处理转发消息到content script的请求
  if (message.action === 'sendToContentScript' && message.tabId) {
    forwardToContentScript(message.tabId, message.contentMessage)
      .then(sendResponse)
    return true // 保持消息通道开放以支持异步响应
  }

  // 默认响应
  sendResponse({ received: true })
  return false // 同步响应，不需要保持通道开放
})

console.log('[Input Highlighter] Background service worker 已启动')
