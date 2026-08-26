// ============================================
// Content Script - 输入框高亮脚本（每个 frame 独立运行）
//
// 设计要点：
// - 每个 frame 只处理自身 document 及其 Shadow DOM，不跨 iframe
// - 跨域 iframe 由其自身 content script 处理，通过 background 聚合计数
// - 接收广播后通过 _frameReport 独立上报，不再由顶层 frame 独占响应
// - 安全：绝不读取或上报 input/textarea/contenteditable 的 value 等用户输入
// ============================================

import {
  createHighlighter,
  collectShadowRoots,
  forEachShadowRoot,
  safeCall,
  INPUT_SELECTOR,
  type Highlighter,
  type RootLike,
  type InputElementInfo
} from './highlighter-core'
import type { BroadcastMessage, FrameReportPayload } from '@/types'

// 防止 content script 被重复注入
const GUARD_KEY = '__edgeInputHighlighterInitialized__'
const w = window as any
if (!w[GUARD_KEY]) {
  w[GUARD_KEY] = true

  const highlighter: Highlighter = createHighlighter()
  const isTopFrame: boolean = window.top === window.self

  // ------------------------------------------------------------
  // 运行时状态
  // ------------------------------------------------------------
  let isActive = false
  let observer: MutationObserver | null = null
  let observedRoots = new WeakSet<Node>()
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let navigationSetup = false
  let unloadSetup = false

  // ------------------------------------------------------------
  // 根节点收集（仅当前 frame 的 document + Shadow DOM）
  // ------------------------------------------------------------
  function getOwnRoots(): RootLike[] {
    return collectShadowRoots(document)
  }

  function ensureRootsObserved(roots: RootLike[]): void {
    if (!observer) {
      observer = new MutationObserver(handleMutations)
    }
    for (const root of roots) {
      if (observedRoots.has(root)) continue
      observedRoots.add(root)
      safeCall(() => {
        observer!.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [
            'disabled',
            'readonly',
            'hidden',
            'aria-hidden',
            'style',
            'class',
            'contenteditable',
            'type'
          ]
        })
      }, undefined)
    }
  }

  // ------------------------------------------------------------
  // 刷新高亮
  // ------------------------------------------------------------
  function refreshHighlights(): void {
    if (!isActive) return
    const roots = getOwnRoots()
    ensureRootsObserved(roots)
    highlighter.refresh(roots)
  }

  function scheduleRefresh(delay = 80): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      safeCall(refreshHighlights, undefined)
    }, delay)
  }

  // ------------------------------------------------------------
  // 激活 / 关闭
  // ------------------------------------------------------------
  function activateHighlighting(): number {
    isActive = true
    const roots = getOwnRoots()
    ensureRootsObserved(roots)
    const count = highlighter.markAll(roots)
    setupNavigationDetection()
    setupUnloadCleanup()
    return count
  }

  function deactivateHighlighting(): number {
    isActive = false

    if (observer) {
      observer.disconnect()
      observer = null
    }
    observedRoots = new WeakSet<Node>()

    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }

    const roots = getOwnRoots()
    return highlighter.unmarkAll(roots)
  }

  // ------------------------------------------------------------
  // MutationObserver
  // ------------------------------------------------------------
  function handleMutations(mutations: MutationRecord[]): void {
    if (!isActive) return

    let needRefresh = false
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        if (mutation.addedNodes.length > 0) {
          for (let i = 0; i < mutation.addedNodes.length; i++) {
            const node = mutation.addedNodes[i]
            if (node.nodeType !== Node.ELEMENT_NODE) continue
            const el = node as Element
            if (el.matches && safeCall(() => el.matches(INPUT_SELECTOR), false)) {
              needRefresh = true
              break
            }
            if (
              el.querySelector &&
              safeCall(() => el.querySelector(INPUT_SELECTOR), null)
            ) {
              needRefresh = true
              break
            }
            if ((el as any).shadowRoot) {
              needRefresh = true
              break
            }
          }
        }
        if (mutation.removedNodes.length > 0) {
          needRefresh = true
        }
      } else if (mutation.type === 'attributes') {
        needRefresh = true
      }
      if (needRefresh) break
    }

    if (needRefresh) {
      scheduleRefresh(80)
    }
  }

  // ------------------------------------------------------------
  // SPA 路由检测
  // ------------------------------------------------------------
  function setupNavigationDetection(): void {
    if (navigationSetup) return
    navigationSetup = true

    const origPushState = history.pushState
    const origReplaceState = history.replaceState

    history.pushState = function patchedPushState(this: History, ...args: any[]) {
      const ret = origPushState.apply(this, args as any)
      handleNavigation()
      return ret
    }
    history.replaceState = function patchedReplaceState(this: History, ...args: any[]) {
      const ret = origReplaceState.apply(this, args as any)
      handleNavigation()
      return ret
    }

    window.addEventListener('popstate', handleNavigation)
    window.addEventListener('hashchange', handleNavigation)
  }

  function handleNavigation(): void {
    if (isActive) scheduleRefresh(120)
  }

  // ------------------------------------------------------------
  // 页面卸载清理（避免 bfcache 残留）
  // ------------------------------------------------------------
  function setupUnloadCleanup(): void {
    if (unloadSetup) return
    unloadSetup = true

    const cleanup = () => {
      safeCall(() => {
        if (observer) observer.disconnect()
        forEachShadowRoot(document, (root) => {
          const marked = root.querySelectorAll<HTMLElement>('[data-edge-input-highlighter]')
          for (let i = 0; i < marked.length; i++) {
            highlighter.unmarkElement(marked[i])
          }
        })
      }, undefined)
    }

    window.addEventListener('pagehide', cleanup)
    window.addEventListener('beforeunload', cleanup)
  }

  // ------------------------------------------------------------
  // 上报当前 frame 的状态给 background
  // ------------------------------------------------------------
  function sendFrameReport(requestId: string, report: FrameReportPayload): void {
    safeCall(() => {
      try {
        chrome.runtime.sendMessage({ action: '_frameReport', requestId, report }, () => {
          // 忽略 lastError（background 可能已超时清理）
          void chrome.runtime.lastError
        })
      } catch {
        // background 未就绪，静默忽略
      }
    }, undefined)
  }

  function buildReport(action: string): FrameReportPayload {
    if (action === 'highlight') {
      const count = activateHighlighting()
      const elements: InputElementInfo[] | undefined = isTopFrame
        ? highlighter.collectElementInfos(getOwnRoots())
        : undefined
      return { success: true, isActive: true, count, isTopFrame, elements }
    }

    if (action === 'clear') {
      const count = deactivateHighlighting()
      return { success: true, isActive: false, count, isTopFrame }
    }

    // getStatus
    const roots = getOwnRoots()
    const count = isActive
      ? highlighter.countValidInputs(roots)
      : highlighter.getMarkedCount(roots)
    return { success: true, isActive, count, isTopFrame }
  }

  // ------------------------------------------------------------
  // 监听广播消息（background 向所有 frame 发送）
  // 注意：不在此调用 sendResponse；各 frame 独立通过 _frameReport 上报
  // ------------------------------------------------------------
  chrome.runtime.onMessage.addListener((message: BroadcastMessage, _sender, _sendResponse) => {
    if (!message || !message.action || !message.requestId) return false

    if (
      message.action === 'highlight' ||
      message.action === 'clear' ||
      message.action === 'getStatus'
    ) {
      let report: FrameReportPayload
      try {
        report = buildReport(message.action)
      } catch (err) {
        report = {
          success: false,
          isTopFrame,
          error: err instanceof Error ? err.message : '内容脚本处理失败'
        }
      }
      sendFrameReport(message.requestId, report)
    }

    // 返回 false：同步处理完毕，不持有 sendResponse
    return false
  })

  // ------------------------------------------------------------
  // 加载后查询是否应自动高亮（处理刷新、动态 iframe、SW 重启等）
  // ------------------------------------------------------------
  safeCall(() => {
    try {
      chrome.runtime.sendMessage({ action: 'queryInitialState' }, (response: any) => {
        if (chrome.runtime.lastError) return
        if (response && response.active && !isActive) {
          activateHighlighting()
        }
      })
    } catch {
      // background 未就绪时静默忽略
    }
  }, undefined)
}
