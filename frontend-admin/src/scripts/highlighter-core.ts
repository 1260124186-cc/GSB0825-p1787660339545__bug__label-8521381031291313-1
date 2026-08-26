// ============================================
// Highlighter Core - 可测试的纯 DOM 高亮逻辑
// 不依赖 chrome.* API，可在 happy-dom / jsdom 中直接单元测试。
//
// 安全约定：本模块绝不读取或返回 input/textarea/contenteditable 的
// value / textContent / innerText 等用户输入内容。
// ============================================

// 扩展自身的标记属性（足够独特，避免与页面属性冲突）
export const MARK_ATTR = 'data-edge-input-highlighter'

// 高亮样式值（outline 不影响布局；box-shadow 增强可见性）
export const HIGHLIGHT_OUTLINE = '2px solid #ff3b30'
export const HIGHLIGHT_OUTLINE_OFFSET = '1px'
export const HIGHLIGHT_BOX_SHADOW =
  '0 0 0 3px rgba(255, 59, 48, 0.18), 0 0 10px rgba(255, 59, 48, 0.45)'

// 需要保存/恢复的内联样式属性（使用长属性，确保完整恢复）
export const TRACKED_PROPS = [
  'outline-width',
  'outline-style',
  'outline-color',
  'outline-offset',
  'box-shadow'
] as const

export type TrackedProp = (typeof TRACKED_PROPS)[number]

export interface SavedStyle {
  value: string
  priority: string
}

export interface InputElementInfo {
  tagName: string
  type?: string
  id?: string
  name?: string
  placeholder?: string
}

// 候选输入元素选择器
// - 排除 hidden/submit/button/reset/image 等按钮类型
// - 包含 contenteditable 系列与常见 ARIA 输入角色
export const INPUT_SELECTOR = [
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]'
].join(',')

export type RootLike = Document | ShadowRoot

// ------------------------------------------------------------
// 安全调用工具
// ------------------------------------------------------------
export function safeCall<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

// ------------------------------------------------------------
// 元素状态检测
// ------------------------------------------------------------

/**
 * 判断元素是否可见。优先使用 checkVisibility（Chrome 105+）做快速否决，
 * 但绝不提前返回 true——必须继续执行尺寸检测，避免零尺寸元素被误判为可见。
 */
export function isElementVisible(el: HTMLElement): boolean {
  if (typeof (el as any).checkVisibility === 'function') {
    try {
      // checkVisibility 只负责 visibility/display/content-visibility/opacity，
      // 不保证元素具有非零盒模型尺寸，因此只能用于否决，不能直接返回 true。
      if (
        !(el as any).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      ) {
        return false
      }
    } catch {
      /* 回退到手动检查 */
    }
  }

  if ((el as any).hidden) return false
  if (el.getAttribute('aria-hidden') === 'true') return false

  const style = window.getComputedStyle(el)
  if (style.display === 'none') return false
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
  if (style.opacity === '0') return false

  // 零尺寸元素不可见也不可交互（checkVisibility 可能漏判，这里兜底）
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false

  return true
}

/**
 * 判断一个表单控件是否因其祖先 <fieldset disabled> 而被禁用。
 * 遵循 HTML 规范：fieldset 的第一个 <legend> 元素的后代不受该 fieldset 禁用影响。
 */
function isFieldsetDisabled(el: HTMLElement): boolean {
  let parent: HTMLElement | null = el.parentElement
  while (parent) {
    if (parent.tagName === 'FIELDSET' && parent.hasAttribute('disabled')) {
      // 查找该 fieldset 的第一个 legend 子元素（手动遍历以兼容不支持 :scope 的环境）
      let firstLegend: Element | null = null
      for (const child of parent.children) {
        if (child.tagName === 'LEGEND') {
          firstLegend = child
          break
        }
      }
      // 若控件位于第一个 legend 内，则不受此 fieldset 禁用影响，继续向外层查找
      if (firstLegend && firstLegend.contains(el)) {
        parent = parent.parentElement
        continue
      }
      return true
    }
    parent = parent.parentElement
  }
  return false
}

/**
 * 判断元素是否启用（未被 disabled / readonly / aria-disabled）。
 * 正确处理 <fieldset disabled> 对子表单控件的禁用继承。
 */
export function isElementEnabled(el: HTMLElement): boolean {
  if (el.getAttribute('aria-disabled') === 'true') return false

  const tag = el.tagName
  const isFormControl =
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON'

  if (isFormControl) {
    const formEl = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    // 自身 disabled（IDL 属性反映 content 属性）
    if ('disabled' in formEl && formEl.disabled) return false
    // 祖先 fieldset[disabled] 继承（含 first-legend 例外）
    if (isFieldsetDisabled(el)) return false
    // readonly 仅对 input/textarea 有效（select/button 无 readonly）
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if ((el as HTMLInputElement | HTMLTextAreaElement).readOnly) return false
    }
    return true
  }

  // 非表单元素（contenteditable / ARIA role）：检查显式属性
  if (el.hasAttribute('disabled')) return false
  if (el.hasAttribute('readonly')) return false
  return true
}

export function isValidInput(el: HTMLElement): boolean {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false
  if (!isElementEnabled(el)) return false
  if (!isElementVisible(el)) return false
  return true
}

// ------------------------------------------------------------
// Shadow DOM 遍历（不跨 iframe；每个 frame 由其自身 content script 处理）
// ------------------------------------------------------------

/**
 * 遍历根节点及其内部所有 Shadow DOM。
 * 使用 Set 防止循环引用，所有回调均包裹在 safeCall 中。
 */
export function forEachShadowRoot(
  mainRoot: RootLike,
  fn: (root: RootLike) => void
): void {
  const visited = new Set<RootLike>()
  const walk = (root: RootLike) => {
    if (visited.has(root)) return
    visited.add(root)
    safeCall(() => fn(root), undefined)

    safeCall(() => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null)
      let node: Node | null
      while ((node = walker.nextNode())) {
        const el = node as Element
        if (el.shadowRoot) {
          walk(el.shadowRoot)
        }
      }
    }, undefined)
  }
  walk(mainRoot)
}

export function collectShadowRoots(mainRoot: RootLike): RootLike[] {
  const roots: RootLike[] = []
  forEachShadowRoot(mainRoot, (r) => roots.push(r))
  return roots
}

// ------------------------------------------------------------
// 元素信息（安全：绝不读取 value）
// ------------------------------------------------------------
export function getElementInfo(el: HTMLElement): InputElementInfo {
  return {
    tagName: el.tagName.toLowerCase(),
    type: el.getAttribute('type') || undefined,
    id: el.id || undefined,
    name: el.getAttribute('name') || undefined,
    placeholder: el.getAttribute('placeholder') || undefined
  }
}

// ------------------------------------------------------------// Highlighter 工厂：封装标记状态，确保幂等与精确恢复
// ------------------------------------------------------------

export interface Highlighter {
  markElement(el: HTMLElement): void
  unmarkElement(el: HTMLElement): void
  isMarked(el: HTMLElement): boolean
  markAll(roots: RootLike[]): number
  unmarkAll(roots: RootLike[]): number
  refresh(roots: RootLike[]): { added: number; removed: number }
  collectValidInputs(roots: RootLike[]): HTMLElement[]
  countValidInputs(roots: RootLike[]): number
  getMarkedElements(roots: RootLike[]): HTMLElement[]
  getMarkedCount(roots: RootLike[]): number
  collectElementInfos(roots: RootLike[]): InputElementInfo[]
}

export function createHighlighter(): Highlighter {
  // 保存每个被标记元素的原始内联样式（绝不影响页面 class / 样式表）
  const originalStyles = new WeakMap<HTMLElement, Record<TrackedProp, SavedStyle>>()

  function isMarked(el: HTMLElement): boolean {
    return el.hasAttribute(MARK_ATTR)
  }

  function markElement(el: HTMLElement): void {
    if (isMarked(el)) return

    const saved = {} as Record<TrackedProp, SavedStyle>
    for (const prop of TRACKED_PROPS) {
      saved[prop] = {
        value: el.style.getPropertyValue(prop),
        priority: el.style.getPropertyPriority(prop)
      }
    }
    originalStyles.set(el, saved)

    el.style.setProperty('outline', HIGHLIGHT_OUTLINE, 'important')
    el.style.setProperty('outline-offset', HIGHLIGHT_OUTLINE_OFFSET, 'important')
    el.style.setProperty('box-shadow', HIGHLIGHT_BOX_SHADOW, 'important')

    el.setAttribute(MARK_ATTR, '1')
  }

  function unmarkElement(el: HTMLElement): void {
    if (!isMarked(el)) return

    const saved = originalStyles.get(el)
    if (saved) {
      for (const prop of TRACKED_PROPS) {
        const s = saved[prop]
        if (s && s.value) {
          el.style.setProperty(prop, s.value, s.priority)
        } else {
          el.style.removeProperty(prop)
        }
      }
      originalStyles.delete(el)
    } else {
      // 兜底：直接移除扩展设置的属性
      el.style.removeProperty('outline')
      el.style.removeProperty('outline-offset')
      el.style.removeProperty('box-shadow')
    }

    el.removeAttribute(MARK_ATTR)
  }

  function collectValidInputs(roots: RootLike[]): HTMLElement[] {
    const result: HTMLElement[] = []
    for (const root of roots) {
      const candidates = root.querySelectorAll<HTMLElement>(INPUT_SELECTOR)
      for (let i = 0; i < candidates.length; i++) {
        if (isValidInput(candidates[i])) {
          result.push(candidates[i])
        }
      }
    }
    return result
  }

  function countValidInputs(roots: RootLike[]): number {
    return collectValidInputs(roots).length
  }

  function getMarkedElements(roots: RootLike[]): HTMLElement[] {
    const result: HTMLElement[] = []
    for (const root of roots) {
      const marked = root.querySelectorAll<HTMLElement>(`[${MARK_ATTR}]`)
      for (let i = 0; i < marked.length; i++) {
        result.push(marked[i])
      }
    }
    return result
  }

  function getMarkedCount(roots: RootLike[]): number {
    return getMarkedElements(roots).length
  }

  function markAll(roots: RootLike[]): number {
    const valid = collectValidInputs(roots)
    for (const el of valid) markElement(el)
    return valid.length
  }

  function unmarkAll(roots: RootLike[]): number {
    const marked = getMarkedElements(roots)
    for (const el of marked) unmarkElement(el)
    return marked.length
  }

  function refresh(roots: RootLike[]): { added: number; removed: number } {
    const validSet = new Set(collectValidInputs(roots))
    let added = 0
    let removed = 0

    for (const el of validSet) {
      if (!isMarked(el)) {
        markElement(el)
        added++
      }
    }

    const marked = getMarkedElements(roots)
    for (const el of marked) {
      if (!validSet.has(el)) {
        unmarkElement(el)
        removed++
      }
    }

    return { added, removed }
  }

  function collectElementInfos(roots: RootLike[]): InputElementInfo[] {
    return collectValidInputs(roots).map(getElementInfo)
  }

  return {
    markElement,
    unmarkElement,
    isMarked,
    markAll,
    unmarkAll,
    refresh,
    collectValidInputs,
    countValidInputs,
    getMarkedElements,
    getMarkedCount,
    collectElementInfos
  }
}
