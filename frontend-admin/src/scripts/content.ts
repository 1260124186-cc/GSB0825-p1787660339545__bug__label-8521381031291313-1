// ============================================
// Content Script - 输入框高亮脚本
// 每个 frame（含同源/跨域 iframe）独立运行。
// background 通过 frameId 定向下发消息，各 frame
// 执行本 frame 内的高亮/清除/查询并独立响应，
// 由 background 汇总结果。
// ============================================

import {
  highlightAllInputs,
  clearAllHighlights,
  getHighlightStatus,
  collectShadowRoots
} from './highlighter-core'
import type { HighlightMessage, HighlightResponse } from '../types'

declare global {
  interface Window {
    __INPUT_HIGHLIGHTER_LOADED__?: boolean
  }
}

// 防止重复注入（manifest 静态注入 + scripting 动态注入可能叠加）
if (!window.__INPUT_HIGHLIGHTER_LOADED__) {
  window.__INPUT_HIGHLIGHTER_LOADED__ = true
  init()
}

function init(): void {
  let observer: MutationObserver | null = null
  let rescanTimer: number | null = null

  const OBSERVER_OPTIONS: MutationObserverInit = {
    childList: true,
    subtree: true,
    attributes: true,
    // 不监听扩展自身的标记属性，避免标记变更触发重扫
    attributeFilter: ['style', 'class', 'hidden', 'disabled', 'readonly', 'contenteditable', 'type']
  }

  /** 防抖重扫：动态新增的输入框（含 SPA 路由切换）会被自动高亮 */
  const scheduleRescan = (): void => {
    if (rescanTimer !== null) return
    rescanTimer = window.setTimeout(() => {
      rescanTimer = null
      try {
        highlightAllInputs(document)
        observeShadowRoots()
      } catch (error) {
        console.error('[Input Highlighter] 动态重扫失败:', error)
      }
    }, 100)
  }

  /** Shadow DOM 的变更不会被主文档的 observer 捕获，需要分别监听 */
  const observeShadowRoots = (): void => {
    if (!observer) return
    collectShadowRoots(document).forEach(sr => {
      try {
        observer!.observe(sr, OBSERVER_OPTIONS)
      } catch {
        // 个别 root 监听失败不影响整体功能
      }
    })
  }

  const startObserver = (): void => {
    if (observer || !document.documentElement) return
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        // 忽略扩展自身 class 变更，双保险避免循环
        if (
          mutation.type === 'attributes' &&
          mutation.attributeName === 'class' &&
          (mutation.target as HTMLElement).hasAttribute('data-input-highlighter')
        ) {
          continue
        }
        scheduleRescan()
        break
      }
    })
    observer.observe(document.documentElement, OBSERVER_OPTIONS)
    observeShadowRoots()
  }

  const stopObserver = (): void => {
    observer?.disconnect()
    observer = null
    if (rescanTimer !== null) {
      window.clearTimeout(rescanTimer)
      rescanTimer = null
    }
  }

  // 监听 background 通过 frameId 定向转发的消息
  chrome.runtime.onMessage.addListener((
    message: HighlightMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: HighlightResponse) => void
  ) => {
    try {
      switch (message.action) {
        case 'highlight': {
          const result = highlightAllInputs(document)
          startObserver()
          console.log(`[Input Highlighter] 本 frame 已标识 ${result.count} 个输入框元素`)
          sendResponse({ success: true, count: result.count, elements: result.elements })
          break
        }

        case 'clear': {
          stopObserver()
          const count = clearAllHighlights(document)
          console.log(`[Input Highlighter] 本 frame 已清除 ${count} 个输入框标识`)
          sendResponse({ success: true, count })
          break
        }

        case 'getStatus': {
          const status = getHighlightStatus(document)
          sendResponse({
            success: true,
            isHighlighted: status.isHighlighted,
            count: status.count,
            elements: status.elements
          })
          break
        }

        default:
          sendResponse({ success: false, error: '未知操作' })
      }
    } catch (error) {
      // 异常页面（如 CSP 严格、DOM 异常）不应导致扩展崩溃
      console.error('[Input Highlighter] 处理消息出错:', error)
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      })
    }

    return true
  })

  console.log('[Input Highlighter] Content script 已加载')
}
