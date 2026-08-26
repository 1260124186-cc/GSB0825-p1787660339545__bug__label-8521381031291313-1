// ============================================
// Content Script - 输入框高亮脚本
// ============================================
//
// 设计要点：
// 1. 高亮只通过「注入样式表 + 扩展自有 class / data 属性」实现，
//    绝不修改元素的内联样式，清除时只移除扩展自己添加的内容；
// 2. 识别范围：input / textarea / select / contenteditable /
//    role=textbox|searchbox|combobox，并排除禁用、只读、隐藏、不可见元素；
// 3. 支持 open Shadow DOM 内部的输入框（closed shadow root 无法访问，属浏览器限制）；
// 4. MutationObserver 监听动态新增 / 删除节点（含 SPA 路由切换）；
// 5. 每个 frame 独立运行（all_frames），由 background 聚合结果；
// 6. 安全：只读取标签名 / type / id / name / placeholder 等元数据，
//    绝不读取或记录输入框的 value（包括密码框内容）。

interface HighlightMessage {
  action: 'highlight' | 'clear' | 'getStatus' | 'ping'
  tabId?: number
}

interface HighlightResponse {
  success: boolean
  count?: number
  error?: string
  isHighlighted?: boolean
  elements?: InputElementInfo[]
  ready?: boolean
}

interface InputElementInfo {
  tagName: string
  type?: string
  id?: string
  name?: string
  placeholder?: string
}

// 防止 content script 被重复注入（声明式注入 + chrome.scripting 注入并存时）
const INJECTION_GUARD = '__edgeInputHighlighterLoaded__'
interface InjectedWindow {
  [INJECTION_GUARD]?: boolean
}
if ((window as unknown as InjectedWindow)[INJECTION_GUARD]) {
  // 已注入过，监听器已存在，直接退出，避免重复响应 / 重复高亮
} else {
  ;(window as unknown as InjectedWindow)[INJECTION_GUARD] = true
  initContentScript()
}

function initContentScript(): void {
  // 扩展自有标记（命名足够特殊，不与页面 class 冲突）
  const MARK_ATTR = 'data-input-highlighter'
  const MARK_CLASS = 'input-highlighter-marked'
  const STYLE_ATTR = 'data-input-highlighter-style'

  // 高亮样式：使用 outline（不影响布局、不与页面 border 冲突），
  // 通过注入样式表生效，不触碰元素内联样式。
  // 选择器同时锚定「扩展自有属性 + 扩展自有 class」：即使页面预置了同名属性
  // 或同名 class，也不会被这条规则命中（二者同时存在才是本扩展标记的元素）。
  const HIGHLIGHT_CSS = `
[${MARK_ATTR}].${MARK_CLASS} {
  outline: 2px solid #ff3b30 !important;
  outline-offset: 1px !important;
  box-shadow: 0 0 0 3px rgba(255, 59, 48, 0.25), 0 0 10px rgba(255, 59, 48, 0.55) !important;
}
`

  // 候选元素选择器：原生表单控件 + contenteditable + 常见可编辑 role
  const CANDIDATE_SELECTOR = [
    'input',
    'textarea',
    'select',
    '[contenteditable]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]'
  ].join(',')

  // input 中非输入框的 type
  const NON_INPUT_TYPES = new Set([
    'hidden',
    'submit',
    'button',
    'reset',
    'image'
  ])

  type RootNode = Document | ShadowRoot

  // 高亮是否处于开启状态
  let isActive = false
  // 每个根节点（document / shadowRoot）注入的样式表
  const styleNodes = new Map<RootNode, HTMLStyleElement>()
  // 每个根节点的 MutationObserver
  const observers = new Map<RootNode, MutationObserver>()
  // 已发现的所有根节点（含 shadow root）
  const knownRoots = new Set<RootNode>()
  // 本扩展实际打过标记的元素及其「标记前原状」。
  // 关键：页面可能预置同名 class（input-highlighter-marked）或同名属性
  // （data-input-highlighter），清除时必须恢复原状而非无条件删除，
  // 否则会破坏页面自有样式 / 属性。
  const ownedMarks = new Map<
    HTMLElement,
    { hadClass: boolean; hadAttr: boolean; attrValue: string | null }
  >()
  // 防抖定时器
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  // 轮询定时器：attachShadow() 本身不触发 MutationObserver，
  // 高亮开启后新建的 open Shadow DOM 需靠低频轮询发现并接管
  let pollTimer: ReturnType<typeof setInterval> | null = null
  const POLL_INTERVAL_MS = 1000

  /**
   * 元素是否具备非零布局尺寸（getClientRects 为空或宽高均为 0 视为不可见）
   */
  function hasNonZeroLayout(el: HTMLElement): boolean {
    try {
      if (el.getClientRects().length === 0) return false
      const rect = el.getBoundingClientRect()
      // 宽或高任一为 0 可能是 1px 分隔线式元素；两者同时为 0 才判定为不可见
      return !(rect.width === 0 && rect.height === 0)
    } catch {
      return false
    }
  }

  /**
   * 判断元素是否可见（未被 display:none / visibility:hidden / opacity:0 / 零尺寸）
   */
  function isVisible(el: HTMLElement): boolean {
    try {
      // Chromium 105+ 提供 checkVisibility，结果最可靠
      const checkable = el as HTMLElement & {
        checkVisibility?: (options?: {
          checkOpacity?: boolean
          checkVisibilityCSS?: boolean
        }) => boolean
      }
      if (typeof checkable.checkVisibility === 'function') {
        // checkVisibility 不覆盖「零尺寸」场景（width:0/height:0），需额外判断
        return (
          checkable.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true
          }) && hasNonZeroLayout(el)
        )
      }
    } catch {
      // 落到手动判断
    }

    try {
      const style = window.getComputedStyle(el)
      if (style.display === 'none') return false
      if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
      if (style.opacity !== '' && parseFloat(style.opacity) === 0) return false
      return hasNonZeroLayout(el)
    } catch {
      return false
    }
  }

  /**
   * 判断候选元素是否为应高亮的输入框
   */
  function isInputElement(el: Element): el is HTMLElement {
    if (!(el instanceof HTMLElement)) return false

    const tag = el.tagName

    // 1) 原生隐藏属性 / ARIA 隐藏
    if (el.hasAttribute('hidden')) return false
    if (el.getAttribute('aria-hidden') === 'true') return false

    // 2) input 非输入类型
    if (tag === 'INPUT') {
      const type = (el as HTMLInputElement).type
      if (type && NON_INPUT_TYPES.has(type.toLowerCase())) return false
    }

    // 3) 禁用状态：disabled 属性，或处于 disabled fieldset 内（:disabled 可覆盖）
    if (el.hasAttribute('disabled')) return false
    try {
      if (el.matches(':disabled')) return false
    } catch {
      // 某些元素不支持 :disabled，忽略
    }
    if (el.getAttribute('aria-disabled') === 'true') return false

    // 4) 只读状态
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if ((el as HTMLInputElement).readOnly || el.hasAttribute('readonly')) return false
    }
    if (el.getAttribute('aria-readonly') === 'true') return false

    // 5) contenteditable：空字符串 / true / plaintext-only 视为可编辑，
    //    false 不可编辑；isContentEditable 能正确处理继承与嵌套 contenteditable=false
    const ce = el.getAttribute('contenteditable')
    if (ce !== null) {
      if (ce.trim().toLowerCase() === 'false') return false
      if (!el.isContentEditable) return false
    }

    // 6) role 类控件：combobox 容器若本身是原生 select 则已由上面规则处理；
    //    role 声明为非可编辑语义的排除（aria-disabled/readonly 已在前面处理）
    //    （role=textbox/searchbox/combobox 本身即表示可交互输入控件）

    // 7) 可见性
    if (!isVisible(el)) return false

    return true
  }

  /**
   * 收集根节点及其内部所有 open shadow root
   */
  function collectRoots(root: RootNode, acc: Set<RootNode>): void {
    acc.add(root)
    let hosts: NodeListOf<Element>
    try {
      hosts = root.querySelectorAll('*')
    } catch {
      return
    }
    hosts.forEach((host) => {
      let shadowRoot: ShadowRoot | null = null
      try {
        shadowRoot = (host as HTMLElement).shadowRoot
      } catch {
        // closed shadow root 访问会抛错或返回 null，跳过
        shadowRoot = null
      }
      if (shadowRoot && !acc.has(shadowRoot)) {
        collectRoots(shadowRoot, acc)
      }
    })
  }

  /**
   * 在指定根节点中收集所有候选元素（穿透 open shadow DOM）
   */
  function collectCandidates(root: RootNode, acc: HTMLElement[]): void {
    let candidates: NodeListOf<Element>
    try {
      candidates = root.querySelectorAll(CANDIDATE_SELECTOR)
    } catch {
      return
    }
    candidates.forEach((el) => {
      if (el instanceof HTMLElement) acc.push(el)
    })
  }

  /**
   * 确保根节点中已注入高亮样式表
   */
  function ensureStyle(root: RootNode): void {
    if (styleNodes.has(root)) return
    try {
      const style = document.createElement('style')
      style.setAttribute(STYLE_ATTR, '')
      style.textContent = HIGHLIGHT_CSS
      const container =
        root instanceof Document ? root.head || root.documentElement : root
      container.appendChild(style)
      styleNodes.set(root, style)
    } catch {
      // 某些特殊根节点无法插入样式，忽略
    }
  }

  /**
   * 标记元素（只操作扩展自有的 class 和属性）。
   * 标记前记录元素是否已自带同名 class / 属性及其原值：
   * 页面预置的内容在取消标记时原样保留，绝不删除。
   */
  function markElement(el: HTMLElement): void {
    if (ownedMarks.has(el)) return
    const hadClass = el.classList.contains(MARK_CLASS)
    const hadAttr = el.hasAttribute(MARK_ATTR)
    const attrValue = hadAttr ? el.getAttribute(MARK_ATTR) : null
    ownedMarks.set(el, { hadClass, hadAttr, attrValue })

    if (!hadAttr) {
      el.setAttribute(MARK_ATTR, '')
    }
    if (!hadClass) {
      el.classList.add(MARK_CLASS)
    }
  }

  /**
   * 取消标记：仅清理「本扩展实际拥有」的部分。
   * - 元素原本没有的 class / 属性 → 移除；
   * - 元素原本自带的同名 class / 属性 → 保留（属性恢复原值）。
   * 非本扩展标记的元素（无簿记记录）完全不触碰。
   * 返回是否实际执行了清理。
   */
  function unmarkElement(el: HTMLElement): boolean {
    const record = ownedMarks.get(el)
    if (!record) return false

    if (!record.hadClass) {
      el.classList.remove(MARK_CLASS)
    }
    if (!record.hadAttr) {
      el.removeAttribute(MARK_ATTR)
    } else {
      // 页面预置的同名属性：恢复标记前的值（标记时不会改写它）
      el.setAttribute(MARK_ATTR, record.attrValue ?? '')
    }

    ownedMarks.delete(el)
    return true
  }

  /**
   * 提取元素元数据（绝不读取 value，密码框内容不会被采集或记录）
   */
  function getElementInfo(el: HTMLElement): InputElementInfo {
    const tagName = el.tagName.toLowerCase()
    const info: InputElementInfo = { tagName }
    if (tagName === 'input') {
      info.type = (el as HTMLInputElement).type || 'text'
    }
    if (el.id) info.id = el.id
    const name = el.getAttribute('name')
    if (name) info.name = name
    const placeholder = el.getAttribute('placeholder')
    if (placeholder) info.placeholder = placeholder
    return info
  }

  /**
   * 扫描并刷新高亮状态：
   * - 新出现且符合条件的输入框 → 标记
   * - 已标记但不再符合条件（变禁用 / 隐藏等）→ 取消标记
   */
  function refresh(): void {
    if (!isActive) return

    const roots = new Set<RootNode>()
    collectRoots(document, roots)

    // 新发现的根节点：注入样式 + 启动监听
    roots.forEach((root) => {
      knownRoots.add(root)
      ensureStyle(root)
      observeRoot(root)
    })

    const candidates: HTMLElement[] = []
    roots.forEach((root) => collectCandidates(root, candidates))

    const valid = new Set<HTMLElement>()
    candidates.forEach((el) => {
      if (isInputElement(el)) {
        valid.add(el)
        markElement(el)
      }
    })

    // 取消不再符合条件的标记。只处理本扩展拥有簿记的元素：
    // 页面预置同名属性 / class 的元素不在簿记中，绝不触碰。
    // （已从 DOM 移除的元素会随节点一起回收，恢复操作对其无副作用）
    ownedMarks.forEach((_record, el) => {
      if (!valid.has(el)) {
        unmarkElement(el)
      }
    })
  }

  /**
   * 统计当前已标记元素数量（穿透 shadow DOM）。
   * 只统计本扩展拥有簿记、且仍挂载在 DOM 上的元素；
   * 页面预置的同名属性 / class 不计入。
   */
  function countMarked(): number {
    let count = 0
    ownedMarks.forEach((_record, el) => {
      try {
        if (el.isConnected) count++
      } catch {
        count++
      }
    })
    return count
  }

  /**
   * 启动低频轮询：兜底发现高亮开启后新建的 open Shadow DOM
   * （attachShadow 不触发 MutationObserver，新 shadow root 内的变化无人监听）
   */
  function startPolling(): void {
    if (pollTimer !== null) return
    pollTimer = setInterval(() => {
      if (!isActive) return
      try {
        refresh()
      } catch (error) {
        console.error('[Input Highlighter] 轮询刷新失败:', error)
      }
    }, POLL_INTERVAL_MS)
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  /**
   * 开启高亮
   */
  function activate(): { count: number; elements: InputElementInfo[] } {
    isActive = true
    const roots = new Set<RootNode>()
    collectRoots(document, roots)
    roots.forEach((root) => {
      knownRoots.add(root)
      ensureStyle(root)
      observeRoot(root)
    })

    const candidates: HTMLElement[] = []
    roots.forEach((root) => collectCandidates(root, candidates))

    const elementsInfo: InputElementInfo[] = []
    candidates.forEach((el) => {
      if (isInputElement(el)) {
        markElement(el)
        elementsInfo.push(getElementInfo(el))
      }
    })

    startPolling()

    console.log(
      `[Input Highlighter] 已标识 ${elementsInfo.length} 个输入框元素（frame: ${location.href}）`
    )
    return { count: elementsInfo.length, elements: elementsInfo }
  }

  /**
   * 关闭高亮：只移除扩展「实际拥有」的内容。
   * - 标记：遍历簿记 ownedMarks，按标记前原状恢复 —— 扩展添加的 class / 属性移除，
   *   页面预置的同名 class / 属性（含原值）原样保留；
   * - 样式表：只移除 styleNodes 簿记中由扩展注入的 <style>；页面预置的同名
   *   style[data-input-highlighter-style] 不在簿记中，绝不删除；
   * - 断开全部 observer 与轮询。
   * 这样可保证高亮期间（含新建 Shadow DOM）的扩展痕迹彻底清除，且绝不误伤页面自有内容。
   */
  function deactivate(): number {
    isActive = false

    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    stopPolling()

    // 断开所有 observer
    observers.forEach((observer) => {
      try {
        observer.disconnect()
      } catch {
        // 忽略
      }
    })
    observers.clear()

    // 恢复所有本扩展打过标记的元素（页面预置的同名 class / 属性保留）
    let count = 0
    ownedMarks.forEach((_record, el) => {
      try {
        if (unmarkElement(el)) count++
      } catch {
        // 忽略
      }
    })
    ownedMarks.clear()

    // 只移除本扩展注入的样式表（簿记内），页面预置的同名 <style> 不触碰
    styleNodes.forEach((style) => {
      try {
        style.remove()
      } catch {
        // 忽略
      }
    })
    styleNodes.clear()
    knownRoots.clear()

    console.log(`[Input Highlighter] 已清除 ${count} 个输入框标识（frame: ${location.href}）`)
    return count
  }

  /**
   * 监听根节点的 DOM 变化（动态新增输入框 / SPA 路由切换）
   */
  function observeRoot(root: RootNode): void {
    if (observers.has(root)) return
    try {
      const observer = new MutationObserver(() => {
        scheduleRefresh()
      })
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'disabled',
          'readonly',
          'hidden',
          'style',
          'class',
          'contenteditable',
          'aria-hidden',
          'aria-disabled',
          'aria-readonly',
          'type'
        ]
      })
      observers.set(root, observer)
    } catch {
      // 某些根节点不支持观察，忽略
    }
  }

  /**
   * 防抖刷新（页面批量插入节点时避免频繁扫描）
   */
  function scheduleRefresh(): void {
    if (!isActive) return
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      try {
        refresh()
      } catch (error) {
        console.error('[Input Highlighter] 刷新高亮失败:', error)
      }
    }, 200)
  }

  // 监听来自 background / 侧边栏的消息
  chrome.runtime.onMessage.addListener((
    message: HighlightMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: HighlightResponse) => void
  ) => {
    try {
      if (!message || typeof message.action !== 'string') {
        sendResponse({ success: false, error: '无效的消息' })
        return false
      }

      switch (message.action) {
        case 'ping': {
          sendResponse({ success: true, ready: true })
          break
        }

        case 'highlight': {
          // 幂等：重复开启时先清理旧状态再重新扫描，保证不重复、不残留
          if (isActive) {
            deactivate()
          }
          const result = activate()
          sendResponse({
            success: true,
            count: result.count,
            elements: result.elements
          })
          break
        }

        case 'clear': {
          const count = deactivate()
          sendResponse({ success: true, count })
          break
        }

        case 'getStatus': {
          const count = isActive ? countMarked() : 0
          sendResponse({
            success: true,
            isHighlighted: isActive && count > 0,
            count
          })
          break
        }

        default: {
          sendResponse({ success: false, error: '未知操作' })
        }
      }
    } catch (error) {
      console.error('[Input Highlighter] 处理消息出错:', error)
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      })
    }

    // 响应均为同步发送，无需保持消息通道
    return false
  })

  // 页面被丢弃 / 卸载前尽力清理（移除 class 与样式表）
  window.addEventListener('pagehide', () => {
    try {
      if (isActive) deactivate()
    } catch {
      // 忽略
    }
  })

  console.log('[Input Highlighter] Content script 已加载')
}
