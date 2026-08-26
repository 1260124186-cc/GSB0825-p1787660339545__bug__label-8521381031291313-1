// ============================================
// Content Script - 输入框高亮脚本
// ============================================
//
// 设计要点：
// 1. 【明确所有权】高亮样式表与元素标记都带有本次加载生成的唯一 token，
//    清除时只清理“由本扩展创建、且带有该 token”的节点和属性，绝不误清网页原有内容。
// 2. 识别逻辑覆盖 input / textarea / select / contenteditable 以及常见 ARIA 角色，
//    排除 disabled / readonly / hidden / 语义禁用只读 / 不可见元素，支持 Shadow DOM 深度遍历。
// 3. 出于隐私安全，脚本从不读取任何元素的 value（尤其是 password 等敏感输入），
//    也不会把输入内容写入日志。
// 4. 动态场景形成完整重扫闭环：MutationObserver 同时监听「子节点增删」与「可见性/
//    禁用/只读等属性变化」，并递归为每个开放 ShadowRoot 挂载观察；重扫时做「增补 + 撤销」
//    的双向对账（becomes ineligible 的元素会被取消高亮）。
// 5. SPA 路由采用跨执行世界的方案：由 background 通过 chrome.webNavigation 的
//    history 事件通知本 frame（isolated world 直接改写 history.pushState 无法可靠捕获
//    页面自身调用），content 收到通知后重扫，关闭后无任何对页面行为的改写残留。

// ---------- 类型定义 ----------
interface HighlightMessage {
  action: 'highlight' | 'clear' | 'getStatus' | 'ping' | 'routeChanged'
  tabId?: number
}

interface HighlightResponse {
  success: boolean
  count?: number
  error?: string
  isHighlighted?: boolean
  elements?: InputElementInfo[]
}

interface InputElementInfo {
  tagName: string
  type?: string
  id?: string
  name?: string
  placeholder?: string
}

// ---------- 常量 ----------
// 调试开关：默认关闭，避免污染页面控制台；需要排查时手动置为 true。
const DEBUG = false

// 本次加载的唯一所有权 token：用于证明样式表与标记均由本扩展创建，
// 从而在清除时精确只清理属于自己的内容，避免误伤页面同名属性/节点。
const OWNER_TOKEN = `ih-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

// 元素高亮标记属性；其“值”为 OWNER_TOKEN，作为所有权凭证。
const HIGHLIGHT_ATTR = 'data-input-highlighter'
// 注入样式表所有权标记属性（值同为 OWNER_TOKEN）。
const STYLE_OWNER_ATTR = 'data-input-highlighter-style'

// 需要观察的、可能影响元素“是否可高亮”的属性。
const OBSERVED_ATTRIBUTES = [
  'style', 'class', 'hidden', 'disabled', 'readonly', 'type',
  'contenteditable', 'role', 'aria-hidden', 'aria-disabled', 'aria-readonly'
]

// 输入框选择器
const INPUT_SELECTORS = [
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]'
].join(', ')

// 高亮样式：使用 outline + box-shadow，避免占用 border 造成布局抖动，
// 且仅作用于“带本次 token 的标记属性”的选择器，天然与页面隔离。
const HIGHLIGHT_CSS = `
[${HIGHLIGHT_ATTR}="${OWNER_TOKEN}"] {
  outline: 2px solid #ff3b30 !important;
  outline-offset: 1px !important;
  box-shadow: 0 0 8px rgba(255, 59, 48, 0.45) !important;
  transition: outline-color 0.2s ease, box-shadow 0.2s ease !important;
}
`

// 带 token 的标记选择器
const MARKED_SELECTOR = `[${HIGHLIGHT_ATTR}="${OWNER_TOKEN}"]`

// ---------- 运行时状态 ----------
// 是否处于高亮激活状态（用于动态新增元素/路由切换时决定是否补高亮）
let isActive = false
// 我们创建并注入的样式节点引用集合（所有权来源，清除时据此精确移除）。
const injectedStyleNodes = new Set<HTMLStyleElement>()
// 已注入样式表的根节点集合（document 或各 ShadowRoot），避免重复注入。
let styledRoots = new Set<Document | ShadowRoot>()
// 已被本扩展标记的元素集合（所有权来源，清除时据此精确移除）。
let markedElements = new Set<HTMLElement>()
// MutationObserver 实例（单实例，可挂载多个观察目标）
let mutationObserver: MutationObserver | null = null
// 已挂载观察的根节点，避免重复 observe
let observedRoots = new WeakSet<Document | ShadowRoot>()
// 防抖定时器
let rescanTimer: number | null = null

// ---------- 日志辅助 ----------
function log(...args: unknown[]): void {
  if (DEBUG) console.log('[Input Highlighter]', ...args)
}

// ---------- 元素识别 ----------
/**
 * 判断元素是否为可高亮的有效输入框：
 * 排除禁用、只读、隐藏、语义禁用/只读以及不可见元素。
 */
function isEligible(el: HTMLElement): boolean {
  if (!el.isConnected) return false

  if (el.hidden) return false
  if (el.getAttribute('aria-hidden') === 'true') return false

  if ((el as HTMLInputElement).disabled) return false
  if (el.getAttribute('aria-disabled') === 'true') return false

  const tag = el.tagName.toLowerCase()
  if ((tag === 'input' || tag === 'textarea') && (el as HTMLInputElement).readOnly) {
    return false
  }
  if (el.getAttribute('aria-readonly') === 'true') return false

  const editableAttr = el.getAttribute('contenteditable')
  if (editableAttr === 'false') return false

  const style = getComputedStyle(el)
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    parseFloat(style.opacity || '1') === 0
  ) {
    return false
  }

  const rect = el.getClientRects()
  if (rect.length === 0) return false
  if (el.offsetWidth === 0 && el.offsetHeight === 0) return false

  return true
}

/**
 * 在指定根节点（含 Shadow DOM）内递归收集所有有效输入框，自动去重。
 */
function collectInputs(root: Document | ShadowRoot, collected: Set<HTMLElement>): void {
  let matches: NodeListOf<HTMLElement>
  try {
    matches = root.querySelectorAll<HTMLElement>(INPUT_SELECTORS)
  } catch {
    return
  }
  matches.forEach(el => {
    if (isEligible(el)) collected.add(el)
  })

  root.querySelectorAll<HTMLElement>('*').forEach(host => {
    const shadow = host.shadowRoot
    if (shadow) collectInputs(shadow, collected)
  })
}

function getAllInputElements(): HTMLElement[] {
  const collected = new Set<HTMLElement>()
  collectInputs(document, collected)
  return Array.from(collected)
}

/**
 * 提取输入框元素信息用于展示。
 * 注意：绝不读取 element.value，避免泄露密码等敏感输入内容。
 */
function getElementInfo(el: HTMLElement): InputElementInfo {
  return {
    tagName: el.tagName.toLowerCase(),
    type: el.getAttribute('type') || undefined,
    id: el.id || undefined,
    name: el.getAttribute('name') || undefined,
    placeholder: el.getAttribute('placeholder') || undefined
  }
}

// ---------- 样式注入（带所有权标记） ----------
/**
 * 向元素所在的根节点（document 或 ShadowRoot）注入高亮样式表。
 * 注入节点带 OWNER_TOKEN 所有权标记，并记录引用，便于精确清理。
 */
function ensureStyleInjected(root: Document | ShadowRoot): void {
  if (styledRoots.has(root)) return

  const container: Node =
    root instanceof Document ? (root.head || root.documentElement) : root
  if (!container) return

  const style = document.createElement('style')
  style.setAttribute(STYLE_OWNER_ATTR, OWNER_TOKEN)
  style.textContent = HIGHLIGHT_CSS
  container.appendChild(style)

  injectedStyleNodes.add(style)
  styledRoots.add(root)
}

/**
 * 移除本扩展注入的全部样式表：只移除引用集合中的节点，且再次校验其所有权标记，
 * 绝不依赖固定 id 去匹配、绝不误删页面自身的 <style>。
 */
function removeInjectedStyles(): void {
  injectedStyleNodes.forEach(node => {
    if (node.getAttribute(STYLE_OWNER_ATTR) === OWNER_TOKEN) {
      node.remove()
    }
  })
  injectedStyleNodes.clear()
  styledRoots = new Set<Document | ShadowRoot>()
}

// ---------- 高亮 / 清除 ----------
function highlightElement(el: HTMLElement): boolean {
  if (el.getAttribute(HIGHLIGHT_ATTR) === OWNER_TOKEN) return false

  const root = el.getRootNode()
  if (root instanceof Document || root instanceof ShadowRoot) {
    ensureStyleInjected(root)
  }

  el.setAttribute(HIGHLIGHT_ATTR, OWNER_TOKEN)
  markedElements.add(el)
  return true
}

/**
 * 清除单个元素的高亮：仅当该元素的标记值等于本次 token 时才移除，
 * 保证不会动到页面可能存在的同名属性。
 */
function clearElementHighlight(el: HTMLElement): void {
  if (el.getAttribute(HIGHLIGHT_ATTR) === OWNER_TOKEN) {
    el.removeAttribute(HIGHLIGHT_ATTR)
  }
  markedElements.delete(el)
}

/**
 * 对账式重扫：以当前“应高亮的合格元素集合”为目标，
 * 对不再合格的已标记元素撤销高亮，对新合格元素补充高亮。
 * 返回当前实际高亮的数量与信息。
 */
function reconcileHighlights(): { count: number; elements: InputElementInfo[] } {
  const eligible = new Set(getAllInputElements())

  // 撤销：已标记但不再合格（被禁用/隐藏/移除等）
  Array.from(markedElements).forEach(el => {
    if (!eligible.has(el)) {
      clearElementHighlight(el)
    }
  })

  // 补充：合格但尚未标记
  eligible.forEach(el => highlightElement(el))

  const marked = getMarkedElements()
  const elementsInfo = marked.map(getElementInfo)
  log(`已标识 ${marked.length} 个输入框元素`)
  return { count: marked.length, elements: elementsInfo }
}

/**
 * 收集当前所有带有本次 token 标记的元素（含 Shadow DOM）。
 */
function getMarkedElements(): HTMLElement[] {
  const collected = new Set<HTMLElement>()
  const walk = (root: Document | ShadowRoot) => {
    root.querySelectorAll<HTMLElement>(MARKED_SELECTOR).forEach(el => collected.add(el))
    root.querySelectorAll<HTMLElement>('*').forEach(host => {
      if (host.shadowRoot) walk(host.shadowRoot)
    })
  }
  walk(document)
  return Array.from(collected)
}

/**
 * 清除所有高亮：移除本扩展标记 + 移除本扩展注入样式，恢复页面到原始状态。
 */
function clearAllHighlights(): number {
  const marked = getMarkedElements()
  marked.forEach(clearElementHighlight)
  markedElements.forEach(clearElementHighlight)
  markedElements = new Set<HTMLElement>()
  removeInjectedStyles()
  log(`已清除 ${marked.length} 个输入框标识`)
  return marked.length
}

function getHighlightStatus(): { isHighlighted: boolean; count: number } {
  const count = getMarkedElements().length
  return { isHighlighted: count > 0, count }
}

// ---------- 动态 DOM 与 Shadow DOM 观察 ----------
/**
 * 防抖地重新对账高亮（仅在激活状态下生效）。
 * 扫描期间临时断开 observer，避免我们自己的属性/样式改动触发回环。
 */
function scheduleRescan(): void {
  if (!isActive) return
  if (rescanTimer !== null) clearTimeout(rescanTimer)
  rescanTimer = window.setTimeout(() => {
    rescanTimer = null
    if (!isActive) return
    stopObserving()
    try {
      reconcileHighlights()
    } catch (error) {
      log('重扫描出错:', error)
    } finally {
      startObserving()
    }
  }, 250)
}

/**
 * 判断一次 mutation 是否与我们关心的变化相关。
 * 忽略我们自己写入的标记属性，避免回环。
 */
function isRelevantMutation(m: MutationRecord): boolean {
  if (m.type === 'childList') {
    return m.addedNodes.length > 0 || m.removedNodes.length > 0
  }
  if (m.type === 'attributes') {
    // 忽略本扩展自身的标记属性变更
    if (m.attributeName === HIGHLIGHT_ATTR || m.attributeName === STYLE_OWNER_ATTR) {
      return false
    }
    return true
  }
  return false
}

/**
 * 为某个根节点挂载观察（含属性变化）。
 */
function observeRoot(root: Document | ShadowRoot): void {
  if (!mutationObserver || observedRoots.has(root)) return
  const target: Node =
    root instanceof Document ? (root.documentElement || root) : root
  try {
    mutationObserver.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: OBSERVED_ATTRIBUTES
    })
    observedRoots.add(root)
  } catch {
    /* 某些根节点不可观察，忽略 */
  }
}

/**
 * 递归为 document 及其所有开放 ShadowRoot 挂载观察。
 */
function observeAllRoots(): void {
  const walk = (root: Document | ShadowRoot) => {
    observeRoot(root)
    root.querySelectorAll<HTMLElement>('*').forEach(host => {
      if (host.shadowRoot) walk(host.shadowRoot)
    })
  }
  walk(document)
}

function startObserving(): void {
  if (!mutationObserver) {
    mutationObserver = new MutationObserver(mutations => {
      for (const m of mutations) {
        if (isRelevantMutation(m)) {
          scheduleRescan()
          break
        }
      }
    })
  }
  // 每次都重新挂载，确保新出现的 ShadowRoot 也被观察到
  observedRoots = new WeakSet<Document | ShadowRoot>()
  observeAllRoots()
}

function stopObserving(): void {
  if (mutationObserver) {
    mutationObserver.disconnect()
    mutationObserver = null
  }
  observedRoots = new WeakSet<Document | ShadowRoot>()
}

// ---------- 高层动作 ----------
function activate(): { count: number; elements: InputElementInfo[] } {
  isActive = true
  const result = reconcileHighlights()
  startObserving()
  return result
}

function deactivate(): number {
  isActive = false
  stopObserving()
  if (rescanTimer !== null) {
    clearTimeout(rescanTimer)
    rescanTimer = null
  }
  return clearAllHighlights()
}

// 页面卸载时主动清理，避免残留状态影响下次注入
window.addEventListener('pagehide', () => {
  stopObserving()
  if (rescanTimer !== null) {
    clearTimeout(rescanTimer)
    rescanTimer = null
  }
})

// ---------- 消息处理 ----------
// 防止在同一 frame 中重复注入（manifest 声明式注入 + background 兜底注入）
// 导致监听器注册多次、响应重复。
const GUARD_KEY = '__inputHighlighterInjected__'
const alreadyInjected = (window as unknown as Record<string, boolean>)[GUARD_KEY]

if (!alreadyInjected) {
  ;(window as unknown as Record<string, boolean>)[GUARD_KEY] = true

  chrome.runtime.onMessage.addListener((
    message: HighlightMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: HighlightResponse) => void
  ) => {
    // 注意：仅记录 action，不记录任何可能包含敏感内容的字段
    log('收到消息:', message?.action)

    try {
      switch (message.action) {
        case 'ping': {
          sendResponse({ success: true })
          break
        }

        case 'highlight': {
          const result = activate()
          sendResponse({ success: true, count: result.count, elements: result.elements })
          break
        }

        case 'clear': {
          const count = deactivate()
          sendResponse({ success: true, count })
          break
        }

        case 'getStatus': {
          const status = getHighlightStatus()
          sendResponse({
            success: true,
            isHighlighted: status.isHighlighted,
            count: status.count
          })
          break
        }

        // 由 background 基于 chrome.webNavigation 的 history 事件跨执行世界通知，
        // 用于可靠捕获 SPA 的 pushState/replaceState/hash 变化后的路由切换。
        case 'routeChanged': {
          if (isActive) scheduleRescan()
          sendResponse({ success: true })
          break
        }

        default:
          sendResponse({ success: false, error: '未知操作' })
      }
    } catch (error) {
      console.error('[Input Highlighter] 处理消息出错:', error)
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      })
    }

    // 同步响应即可，返回 false 释放消息通道
    return false
  })

  log('Content script 已加载')
}
