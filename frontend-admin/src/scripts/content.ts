// ============================================
// Content Script - 输入框高亮脚本
// ============================================

// 类型定义
interface HighlightMessage {
  action: 'highlight' | 'clear' | 'getStatus'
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

// 高亮样式配置
const HIGHLIGHT_STYLES = {
  border: '2px solid red',
  boxShadow: '0 0 8px rgba(255, 0, 0, 0.4)',
  transition: 'all 0.3s ease'
} as const

// 用于标记已高亮元素的属性
const HIGHLIGHT_ATTR = 'data-input-highlighter'
const HIGHLIGHT_CLASS = 'input-highlighter-marked'

// 存储原始样式，便于恢复
const originalStyles = new WeakMap<HTMLElement, {
  border: string
  boxShadow: string
  transition: string
}>()

// 输入框选择器
const INPUT_SELECTORS = [
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
  'textarea',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  'select',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]'
].join(', ')

/**
 * 获取页面中所有输入框元素
 */
function getAllInputElements(): HTMLElement[] {
  const elements = document.querySelectorAll<HTMLElement>(INPUT_SELECTORS)
  return Array.from(elements).filter(el => {
    // 过滤隐藏元素
    const style = window.getComputedStyle(el)
    return style.display !== 'none' &&
           style.visibility !== 'hidden' &&
           el.offsetWidth > 0 &&
           el.offsetHeight > 0
  })
}

/**
 * 提取输入框元素信息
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

/**
 * 高亮单个元素
 */
function highlightElement(el: HTMLElement): void {
  // 检查是否已高亮
  if (el.hasAttribute(HIGHLIGHT_ATTR)) {
    return
  }

  // 保存原始样式
  originalStyles.set(el, {
    border: el.style.border || '',
    boxShadow: el.style.boxShadow || '',
    transition: el.style.transition || ''
  })

  // 应用高亮样式
  el.style.border = HIGHLIGHT_STYLES.border
  el.style.boxShadow = HIGHLIGHT_STYLES.boxShadow
  el.style.transition = HIGHLIGHT_STYLES.transition

  // 标记元素
  el.setAttribute(HIGHLIGHT_ATTR, 'true')
  el.classList.add(HIGHLIGHT_CLASS)
}

/**
 * 清除单个元素的高亮
 */
function clearElementHighlight(el: HTMLElement): void {
  if (!el.hasAttribute(HIGHLIGHT_ATTR)) {
    return
  }

  // 恢复原始样式
  const original = originalStyles.get(el)
  if (original) {
    el.style.border = original.border
    el.style.boxShadow = original.boxShadow
    el.style.transition = original.transition
    originalStyles.delete(el)
  } else {
    // 如果没有保存的原始样式，则清空
    el.style.border = ''
    el.style.boxShadow = ''
    el.style.transition = ''
  }

  // 移除标记
  el.removeAttribute(HIGHLIGHT_ATTR)
  el.classList.remove(HIGHLIGHT_CLASS)
}

/**
 * 高亮所有输入框
 */
function highlightAllInputs(): { count: number; elements: InputElementInfo[] } {
  const inputs = getAllInputElements()
  const elementsInfo: InputElementInfo[] = []

  inputs.forEach(el => {
    highlightElement(el)
    elementsInfo.push(getElementInfo(el))
  })

  console.log(`[Input Highlighter] 已标识 ${inputs.length} 个输入框元素`)

  return {
    count: inputs.length,
    elements: elementsInfo
  }
}

/**
 * 清除所有高亮
 */
function clearAllHighlights(): number {
  const highlightedElements = document.querySelectorAll<HTMLElement>(`[${HIGHLIGHT_ATTR}]`)

  highlightedElements.forEach(el => {
    clearElementHighlight(el)
  })

  console.log(`[Input Highlighter] 已清除 ${highlightedElements.length} 个输入框标识`)

  return highlightedElements.length
}

/**
 * 获取当前高亮状态
 */
function getHighlightStatus(): { isHighlighted: boolean; count: number } {
  const highlightedElements = document.querySelectorAll(`[${HIGHLIGHT_ATTR}]`)
  return {
    isHighlighted: highlightedElements.length > 0,
    count: highlightedElements.length
  }
}

// 监听来自侧边栏的消息
chrome.runtime.onMessage.addListener((
  message: HighlightMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: HighlightResponse) => void
) => {
  console.log('[Input Highlighter] 收到消息:', message)

  try {
    switch (message.action) {
      case 'highlight': {
        const result = highlightAllInputs()
        sendResponse({
          success: true,
          count: result.count,
          elements: result.elements
        })
        break
      }

      case 'clear': {
        const count = clearAllHighlights()
        sendResponse({
          success: true,
          count
        })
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

      default:
        sendResponse({
          success: false,
          error: '未知操作'
        })
    }
  } catch (error) {
    console.error('[Input Highlighter] 处理消息出错:', error)
    sendResponse({
      success: false,
      error: error instanceof Error ? error.message : '未知错误'
    })
  }

  // 返回true表示异步响应
  return true
})

// 脚本加载完成日志
console.log('[Input Highlighter] Content script 已加载')
