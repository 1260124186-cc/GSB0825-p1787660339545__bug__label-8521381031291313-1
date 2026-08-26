// ============================================
// 输入框识别与高亮核心逻辑
// 纯 DOM 操作，不依赖 Chrome API，便于单元测试
// 安全约束：绝不读取任何输入元素的 value，
// 密码框等敏感内容不会被保存或写入日志
// ============================================

import type { InputElementInfo } from '../types'

export type { InputElementInfo }

export interface HighlightScanResult {
  count: number
  elements: InputElementInfo[]
}

export interface HighlightStatusInfo {
  isHighlighted: boolean
  count: number
  elements?: InputElementInfo[]
}

/**
 * 扩展自身添加的标记。清理时只移除这些标记和注入的 <style>，
 * 绝不改动页面原有的 class、内联样式或其它属性
 */
export const HIGHLIGHT_ATTR = 'data-input-highlighter'
export const HIGHLIGHT_CLASS = 'input-highlighter-marked'
export const HIGHLIGHT_STYLE_ID = 'input-highlighter-style'

/**
 * 通过注入 <style> + class 的方式高亮，不修改元素内联样式，
 * 因此清除时移除 class 即可，从根上杜绝样式残留
 */
const HIGHLIGHT_CSS = `
.${HIGHLIGHT_CLASS} {
  border: 2px solid red !important;
  box-shadow: 0 0 8px rgba(255, 0, 0, 0.4) !important;
}
`

type StyleRoot = Document | ShadowRoot

// 候选元素选择器（宽泛匹配，精细过滤在 JS 中完成）
const CANDIDATE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="spinbutton"]'
].join(', ')

// 不属于"可输入"的 input 类型
const EXCLUDED_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image'])

/**
 * 判断元素是否为候选输入元素（不含可用性/可见性判断）
 */
function isCandidate(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase()

  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    return !EXCLUDED_INPUT_TYPES.has(type)
  }
  if (tag === 'textarea' || tag === 'select') {
    return true
  }
  if (el.hasAttribute('contenteditable')) {
    return isEditable(el)
  }
  const role = (el.getAttribute('role') || '').toLowerCase()
  return ['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(role)
}

/**
 * contenteditable 判定：兼容 true / 空值 / plaintext-only / false，
 * 优先使用浏览器原生 isContentEditable
 */
function isEditable(el: HTMLElement): boolean {
  if (typeof el.isContentEditable === 'boolean' && el.isContentEditable) {
    return true
  }
  const attr = (el.getAttribute('contenteditable') || '').toLowerCase()
  if (attr === 'false') return false
  return attr === 'true' || attr === '' || attr === 'plaintext-only'
}

/**
 * 禁用判定：覆盖 disabled 属性、aria-disabled、
 * fieldset[disabled] 继承以及 :disabled 伪类
 */
function isDisabled(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled')) return true
  if (el.getAttribute('aria-disabled') === 'true') return true
  if (el.closest('fieldset[disabled]')) return true
  try {
    if (el.matches(':disabled')) return true
  } catch {
    // 部分测试环境不支持 :disabled，忽略
  }
  return false
}

/**
 * 只读判定：readonly 属性或 aria-readonly
 */
function isReadOnly(el: HTMLElement): boolean {
  if (el.hasAttribute('readonly')) return true
  if (el.getAttribute('aria-readonly') === 'true') return true
  return false
}

/**
 * 可见性判定：排除 hidden 属性、display:none、visibility:hidden/collapse、
 * opacity:0、零尺寸以及被移出可视区域（left:-9999px 之类的隐藏技巧）
 */
export function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (el.hidden) return false

  // 优先使用浏览器原生 checkVisibility（Chrome/Edge 105+）
  const withNativeCheck = el as HTMLElement & {
    checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean
  }
  if (typeof withNativeCheck.checkVisibility === 'function') {
    try {
      if (!withNativeCheck.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        return false
      }
    } catch {
      // 原生检测异常时回退到手动检测
    }
  } else {
    const style = window.getComputedStyle(el)
    if (style.display === 'none') return false
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
    if (style.opacity !== '' && Number(style.opacity) === 0) return false
  }

  const rect = el.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  if (rect.right < 0 || rect.bottom < 0) return false
  return true
}

/**
 * 综合判定：是否是应当被高亮的可用输入元素
 */
export function isEligibleInput(el: HTMLElement): boolean {
  if (!isCandidate(el)) return false
  if (isDisabled(el)) return false
  if (isReadOnly(el)) return false
  return isElementVisible(el)
}

/**
 * 收集指定 root 下（含递归的 open ShadowRoot）所有匹配选择器的元素
 */
function collectDeep(
  scope: Document | ShadowRoot,
  selector: string,
  out: HTMLElement[],
  shadowRoots: Set<ShadowRoot>
): void {
  scope.querySelectorAll<HTMLElement>(selector).forEach(el => out.push(el))
  scope.querySelectorAll('*').forEach(node => {
    if (node.shadowRoot) {
      shadowRoots.add(node.shadowRoot)
      collectDeep(node.shadowRoot, selector, out, shadowRoots)
    }
  })
}

/**
 * 深度查询候选输入元素（含 open Shadow DOM）
 */
export function queryInputElementsDeep(root: Document = document): {
  elements: HTMLElement[]
  shadowRoots: ShadowRoot[]
} {
  const elements: HTMLElement[] = []
  const shadowRoots = new Set<ShadowRoot>()
  collectDeep(root, CANDIDATE_SELECTOR, elements, shadowRoots)
  return { elements, shadowRoots: [...shadowRoots] }
}

/**
 * 深度查询当前已被扩展标记的元素（含 open Shadow DOM）
 */
export function queryMarkedElementsDeep(root: Document = document): HTMLElement[] {
  const elements: HTMLElement[] = []
  const shadowRoots = new Set<ShadowRoot>()
  collectDeep(root, `[${HIGHLIGHT_ATTR}]`, elements, shadowRoots)
  return elements
}

/**
 * 收集页面中所有 open ShadowRoot（用于注入样式与动态监听）
 */
export function collectShadowRoots(root: Document | ShadowRoot = document): ShadowRoot[] {
  const roots: ShadowRoot[] = []
  const walk = (scope: Document | ShadowRoot) => {
    scope.querySelectorAll('*').forEach(node => {
      if (node.shadowRoot) {
        roots.push(node.shadowRoot)
        walk(node.shadowRoot)
      }
    })
  }
  walk(root)
  return roots
}

/**
 * 向文档或 ShadowRoot 注入高亮样式（幂等）
 * Shadow DOM 有样式隔离，必须分别注入
 */
export function ensureHighlightStyle(root: StyleRoot = document): void {
  if (root.querySelector(`#${HIGHLIGHT_STYLE_ID}`)) return
  const style = document.createElement('style')
  style.id = HIGHLIGHT_STYLE_ID
  style.textContent = HIGHLIGHT_CSS
  if (root instanceof Document) {
    ;(root.head || root.documentElement).appendChild(style)
  } else {
    root.appendChild(style)
  }
}

/**
 * 移除注入的高亮样式
 */
export function removeHighlightStyle(root: StyleRoot = document): void {
  root.querySelector(`#${HIGHLIGHT_STYLE_ID}`)?.remove()
}

/**
 * 高亮单个元素。已在 Shadow DOM 中的元素依赖其 root 注入的样式。
 * @returns 是否为新增高亮（已高亮则返回 false，保证幂等不重复）
 */
export function highlightElement(el: HTMLElement): boolean {
  if (el.hasAttribute(HIGHLIGHT_ATTR)) return false
  el.setAttribute(HIGHLIGHT_ATTR, 'true')
  el.classList.add(HIGHLIGHT_CLASS)
  return true
}

/**
 * 清除单个元素高亮：只移除扩展自己添加的 class 和属性
 */
export function clearElementHighlight(el: HTMLElement): void {
  if (!el.hasAttribute(HIGHLIGHT_ATTR)) return
  el.removeAttribute(HIGHLIGHT_ATTR)
  el.classList.remove(HIGHLIGHT_CLASS)
}

/**
 * 提取元素信息用于侧边栏展示。
 * 安全说明：绝不读取 el.value，密码框等敏感输入内容不会被收集
 */
export function getElementInfo(el: HTMLElement): InputElementInfo {
  const info: InputElementInfo = { tagName: el.tagName.toLowerCase() }
  if (info.tagName === 'input') {
    info.type = (el.getAttribute('type') || 'text').toLowerCase()
  }
  if (el.id) info.id = el.id
  const name = el.getAttribute('name')
  if (name) info.name = name
  const placeholder = el.getAttribute('placeholder')
  if (placeholder) info.placeholder = placeholder
  return info
}

/**
 * 高亮页面中所有符合条件的输入框（幂等，可重复调用）：
 * 1. 先清除已标记但已失效（隐藏/禁用/变为只读）的元素
 * 2. 为主文档和所有 open ShadowRoot 注入样式
 * 3. 高亮所有符合条件的元素（已标记的自动跳过，不会重复计数）
 */
export function highlightAllInputs(root: Document = document): HighlightScanResult {
  // 清理已失效的标记，保证 SPA 场景下状态准确
  queryMarkedElementsDeep(root).forEach(el => {
    if (!isEligibleInput(el)) {
      clearElementHighlight(el)
    }
  })

  const { elements, shadowRoots } = queryInputElementsDeep(root)
  ensureHighlightStyle(root)
  shadowRoots.forEach(sr => ensureHighlightStyle(sr))

  const infos: InputElementInfo[] = []
  elements.forEach(el => {
    if (!isEligibleInput(el)) return
    highlightElement(el)
    infos.push(getElementInfo(el))
  })

  return { count: infos.length, elements: infos }
}

/**
 * 清除所有高亮：移除全部标记、class 以及注入的 <style>
 * @returns 清除的元素数量
 */
export function clearAllHighlights(root: Document = document): number {
  const marked = queryMarkedElementsDeep(root)
  marked.forEach(clearElementHighlight)
  removeHighlightStyle(root)
  collectShadowRoots(root).forEach(sr => removeHighlightStyle(sr))
  return marked.length
}

/**
 * 获取当前高亮状态（含已标记元素的信息，用于侧边栏状态同步）
 */
export function getHighlightStatus(root: Document = document): HighlightStatusInfo {
  const marked = queryMarkedElementsDeep(root)
  return {
    isHighlighted: marked.length > 0,
    count: marked.length,
    elements: marked.map(getElementInfo)
  }
}
