// ============================================
// Background Service Worker - 后台服务
// ============================================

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
    chrome.tabs.sendMessage(message.tabId, message.contentMessage)
      .then((response) => {
        sendResponse({ success: true, response })
      })
      .catch((error) => {
        console.error('[Input Highlighter] 发送消息到content script失败:', error)
        // 检查是否是content script未注入的错误
        if (error.message && error.message.includes('Could not establish connection')) {
          sendResponse({
            success: false,
            error: '内容脚本未加载，请刷新页面后重试'
          })
        } else {
          sendResponse({
            success: false,
            error: error.message || '发送消息失败'
          })
        }
      })
    return true // 保持消息通道开放以支持异步响应
  }

  // 默认响应
  sendResponse({ received: true })
  return false // 同步响应，不需要保持通道开放
})

console.log('[Input Highlighter] Background service worker 已启动')
