// ============================================
// Chrome API 辅助工具
// ============================================

import type { HighlightResponse, CurrentTabResponse } from '@/types'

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
 * 带超时的 Promise 包装
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message))
    }, timeoutMs)

    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * 安全地发送消息到 background script
 */
export async function sendMessageToBackground<T = any>(message: any): Promise<T> {
  if (!isChromeAPIAvailable()) {
    throw new Error('Chrome扩展API不可用，请确保在扩展环境中运行')
  }

  return withTimeout(
    new Promise<T>((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message))
            return
          }

          if (response === undefined || response === null) {
            reject(new Error('未收到响应'))
            return
          }

          resolve(response as T)
        })
      } catch (error) {
        reject(error)
      }
    }),
    8000,
    '请求超时，请重试'
  )
}

/**
 * 获取当前活动标签页
 */
export async function getCurrentTab(): Promise<chrome.tabs.Tab> {
  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.query) {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
      if (tabs && tabs.length > 0 && tabs[0].id) {
        return tabs[0]
      }
    } catch {
      // 回退到 background 转发
    }
  }

  const response = await sendMessageToBackground<CurrentTabResponse>({
    action: 'getCurrentTab'
  })

  if (!response.success || !response.tab) {
    throw new Error(response.error || '无法获取当前标签页')
  }

  return response.tab
}

/**
 * 向 content script 发送消息（通过 background 广播聚合，含注入兜底）
 */
export async function sendMessageToContentScript(
  tabId: number,
  action: 'highlight' | 'clear' | 'getStatus'
): Promise<HighlightResponse> {
  const outer = await sendMessageToBackground<{
    success: boolean
    response?: HighlightResponse
    error?: string
  }>({
    action: 'sendToContentScript',
    tabId,
    contentMessage: { action }
  })

  // background 整体通信失败（无 response 字段）
  if (!outer.response) {
    throw new Error(outer.error || '未收到内容脚本响应')
  }

  const result = outer.response

  // content script 聚合结果全部失败
  if (!result.success) {
    const errMsg = result.error || (result.errors && result.errors.join('; ')) || '操作失败'
    const err = new Error(errMsg) as Error & { partial?: HighlightResponse }
    err.partial = result
    throw err
  }

  return result
}

/**
 * 查询标签页高亮激活状态（轻量，只查 background 持久化状态）
 */
export async function getTabActiveState(tabId: number): Promise<boolean> {
  try {
    const response = await sendMessageToBackground<{ success: boolean; active: boolean }>({
      action: 'getTabActiveState',
      tabId
    })
    return response.success ? !!response.active : false
  } catch {
    return false
  }
}

/**
 * 查询 content script 实际状态（跨 frame 聚合）
 */
export async function getContentScriptStatus(
  tabId: number
): Promise<{ isHighlighted: boolean; count: number }> {
  try {
    const result = await sendMessageToContentScript(tabId, 'getStatus')
    return {
      isHighlighted: !!result.isHighlighted,
      count: result.count || 0
    }
  } catch {
    return { isHighlighted: false, count: 0 }
  }
}
