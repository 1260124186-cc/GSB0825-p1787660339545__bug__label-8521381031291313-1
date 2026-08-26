// ============================================
// Chrome API 辅助工具
// ============================================

/**
 * 检查 Chrome API 是否可用
 */
export function isChromeAPIAvailable(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    chrome !== null &&
    typeof chrome.runtime !== 'undefined' &&
    chrome.runtime !== null &&
    typeof chrome.runtime.sendMessage === 'function'
  )
}

/**
 * 安全地发送消息到 background script
 */
export async function sendMessageToBackground<T = any>(
  message: any
): Promise<T> {
  if (!isChromeAPIAvailable()) {
    throw new Error('Chrome扩展API不可用，请确保在扩展环境中运行')
  }

  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        // 检查是否有错误
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message))
          return
        }

        // 检查响应是否有效
        if (response === undefined || response === null) {
          reject(new Error('未收到响应'))
          return
        }

        resolve(response as T)
      })
    } catch (error) {
      reject(error)
    }
  })
}

/**
 * 获取当前活动标签页
 */
export async function getCurrentTab(): Promise<chrome.tabs.Tab> {
  const response = await sendMessageToBackground<{
    success: boolean
    tab?: chrome.tabs.Tab
    error?: string
  }>({ action: 'getCurrentTab' })

  if (!response.success || !response.tab) {
    throw new Error(response.error || '无法获取当前标签页')
  }

  return response.tab
}

/**
 * 向 content script 发送消息
 */
export async function sendMessageToContentScript<T = any>(
  tabId: number,
  message: any
): Promise<T> {
  const response = await sendMessageToBackground<{
    success: boolean
    response?: T
    error?: string
  }>({
    action: 'sendToContentScript',
    tabId,
    contentMessage: message
  })

  if (!response.success) {
    throw new Error(response.error || '发送消息失败')
  }

  if (response.response === undefined) {
    throw new Error('未收到content script的响应')
  }

  return response.response
}
