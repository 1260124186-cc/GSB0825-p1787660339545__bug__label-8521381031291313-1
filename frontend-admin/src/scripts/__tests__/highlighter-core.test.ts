import { describe, it, expect, beforeEach } from 'vitest'
import {
  createHighlighter,
  isElementVisible,
  isElementEnabled,
  isValidInput,
  getElementInfo,
  collectShadowRoots,
  forEachShadowRoot,
  INPUT_SELECTOR,
  MARK_ATTR,
  HIGHLIGHT_BOX_SHADOW
} from '../highlighter-core'

// happy-dom 不进行布局，offsetWidth/Height 与 getBoundingClientRect 均为 0。
// 此辅助方法让元素在可见性检测中通过尺寸检查。
function makeVisible(el: HTMLElement): HTMLElement {
  el.getBoundingClientRect = () =>
    ({
      width: 100,
      height: 20,
      top: 0,
      left: 0,
      bottom: 20,
      right: 100,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect
  Object.defineProperty(el, 'offsetWidth', { value: 100, configurable: true })
  Object.defineProperty(el, 'offsetHeight', { value: 20, configurable: true })
  return el
}

function createInput(
  tag = 'input',
  attrs: Record<string, string> = {}
): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v)
  }
  makeVisible(el)
  document.body.appendChild(el)
  return el
}

beforeEach(() => {
  document.body.innerHTML = ''
})

// ============================================
// 选择器与元素识别
// ============================================
describe('INPUT_SELECTOR 元素识别', () => {
  it('识别 input[type=text]、textarea、select', () => {
    const input = createInput('input', { type: 'text' })
    const textarea = createInput('textarea')
    const select = createInput('select')
    expect(input.matches(INPUT_SELECTOR)).toBe(true)
    expect(textarea.matches(INPUT_SELECTOR)).toBe(true)
    expect(select.matches(INPUT_SELECTOR)).toBe(true)
  })

  it('识别 contenteditable=true，排除 contenteditable=false', () => {
    const editable = createInput('div', { contenteditable: 'true' })
    const notEditable = createInput('div', { contenteditable: 'false' })
    expect(editable.matches(INPUT_SELECTOR)).toBe(true)
    expect(notEditable.matches(INPUT_SELECTOR)).toBe(false)
  })

  it('识别 role=textbox / searchbox / combobox', () => {
    const textbox = createInput('div', { role: 'textbox' })
    const searchbox = createInput('div', { role: 'searchbox' })
    const combobox = createInput('div', { role: 'combobox' })
    expect(textbox.matches(INPUT_SELECTOR)).toBe(true)
    expect(searchbox.matches(INPUT_SELECTOR)).toBe(true)
    expect(combobox.matches(INPUT_SELECTOR)).toBe(true)
  })

  it('排除 hidden/submit/button/reset/image 类型的 input', () => {
    expect(createInput('input', { type: 'hidden' }).matches(INPUT_SELECTOR)).toBe(false)
    expect(createInput('input', { type: 'submit' }).matches(INPUT_SELECTOR)).toBe(false)
    expect(createInput('input', { type: 'button' }).matches(INPUT_SELECTOR)).toBe(false)
    expect(createInput('input', { type: 'reset' }).matches(INPUT_SELECTOR)).toBe(false)
    expect(createInput('input', { type: 'image' }).matches(INPUT_SELECTOR)).toBe(false)
  })

  it('识别常见可输入类型（password/email/search/tel/number 等）', () => {
    for (const type of ['password', 'email', 'search', 'tel', 'number', 'url', 'date']) {
      const el = createInput('input', { type })
      expect(el.matches(INPUT_SELECTOR)).toBe(true)
    }
  })
})

// ============================================
// 启用状态检测
// ============================================
describe('isElementEnabled', () => {
  it('普通元素返回 true', () => {
    const el = createInput('input', { type: 'text' })
    expect(isElementEnabled(el)).toBe(true)
  })

  it('disabled 属性返回 false', () => {
    const el = createInput('input', { type: 'text', disabled: '' })
    expect(isElementEnabled(el)).toBe(false)
  })

  it('readonly 属性返回 false', () => {
    const el = createInput('input', { type: 'text', readonly: '' })
    expect(isElementEnabled(el)).toBe(false)
  })

  it('aria-disabled=true 返回 false', () => {
    const el = createInput('input', { type: 'text', 'aria-disabled': 'true' })
    expect(isElementEnabled(el)).toBe(false)
  })

  it('IDL disabled 属性返回 false', () => {
    const el = createInput('input', { type: 'text' }) as HTMLInputElement
    el.disabled = true
    expect(isElementEnabled(el)).toBe(false)
  })

  it('IDL readOnly 属性返回 false', () => {
    const el = createInput('textarea') as HTMLTextAreaElement
    el.readOnly = true
    expect(isElementEnabled(el)).toBe(false)
  })

  it('祖先 fieldset[disabled] 继承禁用（input/textarea/select）', () => {
    const fieldset = document.createElement('fieldset')
    fieldset.setAttribute('disabled', '')
    const input = document.createElement('input')
    input.type = 'text'
    makeVisible(input)
    fieldset.appendChild(input)
    document.body.appendChild(fieldset)

    expect(isElementEnabled(input)).toBe(false)
    expect(isValidInput(input)).toBe(false)
  })

  it('fieldset[disabled] 内第一个 legend 中的控件不被禁用', () => {
    const fieldset = document.createElement('fieldset')
    fieldset.setAttribute('disabled', '')
    const legend = document.createElement('legend')
    const inputInLegend = document.createElement('input')
    inputInLegend.type = 'text'
    makeVisible(inputInLegend)
    legend.appendChild(inputInLegend)
    fieldset.appendChild(legend)
    const inputOutside = document.createElement('input')
    inputOutside.type = 'text'
    makeVisible(inputOutside)
    fieldset.appendChild(inputOutside)
    document.body.appendChild(fieldset)

    expect(isElementEnabled(inputInLegend)).toBe(true)
    expect(isElementEnabled(inputOutside)).toBe(false)
  })

  it('多层嵌套 fieldset 禁用正确向外层查找', () => {
    const outer = document.createElement('fieldset')
    outer.setAttribute('disabled', '')
    const inner = document.createElement('fieldset')
    const input = document.createElement('input')
    input.type = 'text'
    makeVisible(input)
    inner.appendChild(input)
    outer.appendChild(inner)
    document.body.appendChild(outer)

    expect(isElementEnabled(input)).toBe(false)
  })

  it('非表单元素（contenteditable）不受 fieldset disabled 影响', () => {
    const fieldset = document.createElement('fieldset')
    fieldset.setAttribute('disabled', '')
    const div = document.createElement('div')
    div.setAttribute('contenteditable', 'true')
    makeVisible(div)
    fieldset.appendChild(div)
    document.body.appendChild(fieldset)

    expect(isElementEnabled(div)).toBe(true)
  })
})

// ============================================
// 可见性检测
// ============================================
describe('isElementVisible', () => {
  it('可见元素返回 true', () => {
    const el = createInput('input', { type: 'text' })
    expect(isElementVisible(el)).toBe(true)
  })

  it('hidden 属性返回 false', () => {
    const el = createInput('input', { type: 'text', hidden: '' })
    expect(isElementVisible(el)).toBe(false)
  })

  it('aria-hidden=true 返回 false', () => {
    const el = createInput('input', { type: 'text', 'aria-hidden': 'true' })
    expect(isElementVisible(el)).toBe(false)
  })

  it('display:none 返回 false', () => {
    const el = createInput('input', { type: 'text' })
    el.style.display = 'none'
    expect(isElementVisible(el)).toBe(false)
  })

  it('visibility:hidden 返回 false', () => {
    const el = createInput('input', { type: 'text' })
    el.style.visibility = 'hidden'
    expect(isElementVisible(el)).toBe(false)
  })

  it('opacity:0 返回 false', () => {
    const el = createInput('input', { type: 'text' })
    el.style.opacity = '0'
    expect(isElementVisible(el)).toBe(false)
  })

  it('零尺寸元素（width=0 且 height=0）返回 false', () => {
    const el = createInput('input', { type: 'text' })
    el.getBoundingClientRect = () =>
      ({ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    Object.defineProperty(el, 'offsetWidth', { value: 0, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: 0, configurable: true })
    expect(isElementVisible(el)).toBe(false)
  })

  it('宽度为 0 但高度正常的元素返回 false', () => {
    const el = createInput('input', { type: 'text' })
    el.getBoundingClientRect = () =>
      ({ width: 0, height: 20, top: 0, left: 0, bottom: 20, right: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    Object.defineProperty(el, 'offsetWidth', { value: 0, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: 20, configurable: true })
    expect(isElementVisible(el)).toBe(false)
  })
})

// ============================================
// 综合有效性
// ============================================
describe('isValidInput', () => {
  it('可见且启用的输入框有效', () => {
    const el = createInput('input', { type: 'text' })
    expect(isValidInput(el)).toBe(true)
  })

  it('禁用的输入框无效', () => {
    const el = createInput('input', { type: 'text', disabled: '' })
    expect(isValidInput(el)).toBe(false)
  })

  it('隐藏的输入框无效', () => {
    const el = createInput('input', { type: 'text', hidden: '' })
    expect(isValidInput(el)).toBe(false)
  })
})

// ============================================
// 标记 / 取消标记与样式恢复
// ============================================
describe('markElement / unmarkElement', () => {
  it('markElement 添加 outline 与标记属性', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    hl.markElement(el)

    expect(el.hasAttribute(MARK_ATTR)).toBe(true)
    expect(el.style.getPropertyValue('outline-style')).toBe('solid')
    expect(el.style.getPropertyValue('outline-width')).toBe('2px')
    expect(el.style.getPropertyValue('box-shadow')).toBe(HIGHLIGHT_BOX_SHADOW)
    // outline 简写应该包含颜色
    expect(el.style.outline).toContain('#ff3b30')
  })

  it('markElement 幂等：重复调用不产生副作用', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    hl.markElement(el)
    const outlineAfterFirst = el.style.getPropertyValue('outline-width')
    hl.markElement(el)
    hl.markElement(el)
    expect(el.style.getPropertyValue('outline-width')).toBe(outlineAfterFirst)
    expect(el.attributes.length).toBeGreaterThan(0)
  })

  it('unmarkElement 移除标记属性', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    hl.markElement(el)
    hl.unmarkElement(el)
    expect(el.hasAttribute(MARK_ATTR)).toBe(false)
  })

  it('关闭后恢复原始内联 outline 样式', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    el.style.setProperty('outline', '1px dashed blue')

    hl.markElement(el)
    expect(el.style.getPropertyValue('outline-width')).toBe('2px')

    hl.unmarkElement(el)
    expect(el.style.getPropertyValue('outline-style')).toBe('dashed')
    expect(el.style.getPropertyValue('outline-width')).toBe('1px')
    expect(el.style.getPropertyValue('outline-color')).toBe('blue')
    expect(el.hasAttribute(MARK_ATTR)).toBe(false)
  })

  it('关闭后恢复原始 box-shadow', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    const originalShadow = '0 2px 4px rgba(0,0,0,0.2)'
    el.style.setProperty('box-shadow', originalShadow)

    hl.markElement(el)
    expect(el.style.getPropertyValue('box-shadow')).toBe(HIGHLIGHT_BOX_SHADOW)

    hl.unmarkElement(el)
    expect(el.style.getPropertyValue('box-shadow')).toBe(originalShadow)
  })

  it('原始无内联样式时，关闭后移除扩展添加的所有样式属性', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })

    hl.markElement(el)
    hl.unmarkElement(el)

    expect(el.style.getPropertyValue('outline-width')).toBe('')
    expect(el.style.getPropertyValue('outline-style')).toBe('')
    expect(el.style.getPropertyValue('outline-color')).toBe('')
    expect(el.style.getPropertyValue('outline-offset')).toBe('')
    expect(el.style.getPropertyValue('box-shadow')).toBe('')
    expect(el.hasAttribute(MARK_ATTR)).toBe(false)
  })

  it('保留 !important 优先级', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    el.style.setProperty('box-shadow', '0 0 5px black', 'important')

    hl.markElement(el)
    hl.unmarkElement(el)

    expect(el.style.getPropertyValue('box-shadow')).toBe('0 0 5px black')
    expect(el.style.getPropertyPriority('box-shadow')).toBe('important')
  })

  it('unmarkElement 对未标记元素是安全的空操作', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' })
    expect(() => hl.unmarkElement(el)).not.toThrow()
  })
})

// ============================================
// markAll / unmarkAll / refresh
// ============================================
describe('markAll / unmarkAll / refresh', () => {
  it('markAll 标记所有有效输入框并返回数量', () => {
    const hl = createHighlighter()
    createInput('input', { type: 'text' })
    createInput('input', { type: 'email' })
    createInput('textarea')
    const disabled = createInput('input', { type: 'text', disabled: '' })
    makeVisible(disabled)

    const count = hl.markAll([document])
    expect(count).toBe(3)
    expect(hl.getMarkedCount([document])).toBe(3)
  })

  it('unmarkAll 清除所有标记并返回数量', () => {
    const hl = createHighlighter()
    createInput('input', { type: 'text' })
    createInput('textarea')
    hl.markAll([document])
    expect(hl.getMarkedCount([document])).toBe(2)

    const removed = hl.unmarkAll([document])
    expect(removed).toBe(2)
    expect(hl.getMarkedCount([document])).toBe(0)
  })

  it('refresh 自动标记新增元素并取消标记失效元素', () => {
    const hl = createHighlighter()
    const a = createInput('input', { type: 'text' })
    hl.markAll([document])
    expect(hl.getMarkedCount([document])).toBe(1)

    // 动态新增
    const b = createInput('input', { type: 'email' })
    const result1 = hl.refresh([document])
    expect(result1.added).toBe(1)
    expect(hl.getMarkedCount([document])).toBe(2)

    // 禁用已有元素 -> 应被取消标记
    a.setAttribute('disabled', '')
    const result2 = hl.refresh([document])
    expect(result2.removed).toBe(1)
    expect(hl.getMarkedCount([document])).toBe(1)
    expect(hl.isMarked(a)).toBe(false)
    expect(hl.isMarked(b)).toBe(true)
  })

  it('多次开关不残留标记或样式', () => {
    const hl = createHighlighter()
    createInput('input', { type: 'text' })
    createInput('textarea')

    for (let i = 0; i < 5; i++) {
      hl.markAll([document])
      expect(hl.getMarkedCount([document])).toBe(2)
      hl.unmarkAll([document])
      expect(hl.getMarkedCount([document])).toBe(0)
    }

    // 最终确认无残留
    const marked = document.querySelectorAll(`[${MARK_ATTR}]`)
    expect(marked.length).toBe(0)
  })
})

// ============================================
// Shadow DOM 遍历
// ============================================
describe('Shadow DOM 支持', () => {
  it('collectShadowRoots 穿透 shadow root', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const inputInShadow = document.createElement('input')
    inputInShadow.type = 'text'
    makeVisible(inputInShadow)
    shadow.appendChild(inputInShadow)

    const roots = collectShadowRoots(document)
    // 应包含 document 和 shadow root
    expect(roots.length).toBeGreaterThanOrEqual(2)
    expect(roots).toContain(shadow)
  })

  it('markAll 标记 Shadow DOM 内部的输入框', () => {
    const hl = createHighlighter()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const input = document.createElement('input')
    input.type = 'text'
    makeVisible(input)
    shadow.appendChild(input)

    const roots = collectShadowRoots(document)
    const count = hl.markAll(roots)
    expect(count).toBe(1)
    expect(hl.isMarked(input)).toBe(true)
  })

  it('unmarkAll 清除 Shadow DOM 内部标记', () => {
    const hl = createHighlighter()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const input = document.createElement('input')
    input.type = 'text'
    makeVisible(input)
    shadow.appendChild(input)

    const roots = collectShadowRoots(document)
    hl.markAll(roots)
    expect(hl.isMarked(input)).toBe(true)

    hl.unmarkAll(roots)
    expect(hl.isMarked(input)).toBe(false)
    expect(input.hasAttribute(MARK_ATTR)).toBe(false)
  })

  it('forEachShadowRoot 对循环引用安全', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<span>test</span>'

    let count = 0
    expect(() => {
      forEachShadowRoot(document, () => count++)
      forEachShadowRoot(document, () => count++) // 重复调用不应栈溢出
    }).not.toThrow()
    expect(count).toBeGreaterThanOrEqual(2)
  })
})

// ============================================
// 安全：不读取用户输入
// ============================================
describe('getElementInfo 安全', () => {
  it('只返回元数据，不包含 value', () => {
    const el = createInput('input', {
      type: 'password',
      id: 'pwd',
      name: 'password',
      placeholder: '请输入密码'
    }) as HTMLInputElement
    el.value = 'super-secret-value-123'

    const info = getElementInfo(el)
    expect(info.tagName).toBe('input')
    expect(info.type).toBe('password')
    expect(info.id).toBe('pwd')
    expect(info.name).toBe('password')
    expect(info.placeholder).toBe('请输入密码')
    expect((info as unknown as Record<string, unknown>).value).toBeUndefined()
    expect(JSON.stringify(info)).not.toContain('super-secret')
  })

  it('collectElementInfos 不泄露任何输入值', () => {
    const hl = createHighlighter()
    const el = createInput('input', { type: 'text' }) as HTMLInputElement
    el.value = 'private-data'
    const textarea = createInput('textarea') as HTMLTextAreaElement
    textarea.value = 'private-textarea-content'

    const infos = hl.collectElementInfos([document])
    const json = JSON.stringify(infos)
    expect(json).not.toContain('private-data')
    expect(json).not.toContain('private-textarea-content')
    expect(infos.length).toBe(2)
  })
})

// ============================================
// countValidInputs / collectValidInputs
// ============================================
describe('countValidInputs', () => {
  it('只统计可见且启用的输入框', () => {
    const hl = createHighlighter()
    createInput('input', { type: 'text' })
    createInput('input', { type: 'email' })
    createInput('input', { type: 'text', disabled: '' })
    createInput('input', { type: 'text', hidden: '' })
    createInput('textarea')

    // hidden/display none 元素也需要 makeVisible 才能正确测试 count
    // 但 hidden 属性会直接让 isElementVisible 返回 false
    expect(hl.countValidInputs([document])).toBe(3)
  })

  it('嵌套容器中的输入框也被统计', () => {
    const hl = createHighlighter()
    const container = document.createElement('div')
    container.innerHTML = `
      <input type="text" />
      <div><input type="search" /></div>
      <select><option>1</option></select>
    `
    document.body.appendChild(container)
    container.querySelectorAll('input, select').forEach((el) => makeVisible(el as HTMLElement))

    expect(hl.countValidInputs([document])).toBe(3)
  })
})
