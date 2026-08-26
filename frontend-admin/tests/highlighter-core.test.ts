import { describe, it, expect, beforeEach, beforeAll } from 'vitest'
import {
  HIGHLIGHT_ATTR,
  HIGHLIGHT_CLASS,
  HIGHLIGHT_STYLE_ID,
  highlightAllInputs,
  clearAllHighlights,
  getHighlightStatus,
  isElementVisible,
  isEligibleInput,
  getElementInfo
} from '../src/scripts/highlighter-core'

// jsdom 没有布局引擎，为所有元素提供非零尺寸的默认矩形
beforeAll(() => {
  const defaultRect = {
    width: 100, height: 20, top: 10, left: 10,
    right: 110, bottom: 30, x: 10, y: 10,
    toJSON: () => ({})
  } as DOMRect
  HTMLElement.prototype.getBoundingClientRect = function () {
    return defaultRect
  }
})

beforeEach(() => {
  document.body.innerHTML = ''
  document.querySelectorAll(`#${HIGHLIGHT_STYLE_ID}`).forEach(el => el.remove())
})

function markedCount(): number {
  return document.querySelectorAll(`[${HIGHLIGHT_ATTR}]`).length
}

describe('输入元素识别', () => {
  it('识别 input / textarea / select / contenteditable / role 元素', () => {
    document.body.innerHTML = `
      <input type="text" id="a">
      <input type="password" id="b">
      <textarea id="c"></textarea>
      <select id="d"><option>1</option></select>
      <div contenteditable="true" id="e"></div>
      <div contenteditable id="f"></div>
      <div role="textbox" id="g"></div>
      <div role="searchbox" id="h"></div>
    `
    const result = highlightAllInputs()
    expect(result.count).toBe(8)
    expect(markedCount()).toBe(8)
  })

  it('排除非输入型 input 类型', () => {
    document.body.innerHTML = `
      <input type="hidden">
      <input type="submit">
      <input type="button">
      <input type="reset">
      <input type="image">
      <input type="text">
    `
    const result = highlightAllInputs()
    expect(result.count).toBe(1)
  })

  it('排除禁用元素（含 fieldset[disabled] 继承与 aria-disabled）', () => {
    document.body.innerHTML = `
      <input type="text" disabled>
      <textarea disabled></textarea>
      <select disabled></select>
      <fieldset disabled><input type="text"></fieldset>
      <div role="textbox" aria-disabled="true"></div>
      <input type="text" id="normal">
    `
    const result = highlightAllInputs()
    expect(result.count).toBe(1)
    expect(document.getElementById('normal')!.hasAttribute(HIGHLIGHT_ATTR)).toBe(true)
  })

  it('排除只读元素（readonly / aria-readonly）', () => {
    document.body.innerHTML = `
      <input type="text" readonly>
      <textarea readonly></textarea>
      <div role="textbox" aria-readonly="true"></div>
      <input type="text" id="normal">
    `
    const result = highlightAllInputs()
    expect(result.count).toBe(1)
  })

  it('排除隐藏与不可见元素', () => {
    document.body.innerHTML = `
      <input type="text" style="display:none" id="h1">
      <input type="text" style="visibility:hidden" id="h2">
      <input type="text" style="opacity:0" id="h3">
      <input type="text" hidden id="h4">
      <input type="text" id="visible">
    `
    // 模拟移出屏幕的隐藏技巧
    const offscreen = document.createElement('input')
    offscreen.type = 'text'
    offscreen.style.position = 'absolute'
    offscreen.style.left = '-9999px'
    offscreen.getBoundingClientRect = () => ({
      width: 100, height: 20, top: 10, left: -9999,
      right: -9899, bottom: 30, x: -9999, y: 10, toJSON: () => ({})
    }) as DOMRect
    document.body.appendChild(offscreen)

    const result = highlightAllInputs()
    expect(result.count).toBe(1)
    expect(document.getElementById('visible')!.hasAttribute(HIGHLIGHT_ATTR)).toBe(true)
  })

  it('排除 contenteditable="false"', () => {
    document.body.innerHTML = `
      <div contenteditable="false" id="no"></div>
      <div contenteditable="true"><span contenteditable="false" id="inner"></span></div>
    `
    expect(isEligibleInput(document.getElementById('no')!)).toBe(false)
    expect(isEligibleInput(document.getElementById('inner')!)).toBe(false)
  })
})

describe('高亮幂等与清理', () => {
  it('重复扫描不重复计数、不重复标记', () => {
    document.body.innerHTML = `
      <input type="text"><textarea></textarea><select></select>
    `
    const first = highlightAllInputs()
    const second = highlightAllInputs()
    expect(first.count).toBe(3)
    expect(second.count).toBe(3)
    expect(markedCount()).toBe(3)
  })

  it('清除后无残留：标记、class、样式标签全部移除', () => {
    document.body.innerHTML = `<input type="text"><textarea></textarea>`
    highlightAllInputs()
    const cleared = clearAllHighlights()
    expect(cleared).toBe(2)
    expect(markedCount()).toBe(0)
    expect(document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).length).toBe(0)
    expect(document.getElementById(HIGHLIGHT_STYLE_ID)).toBeNull()
    expect(getHighlightStatus()).toMatchObject({ isHighlighted: false, count: 0 })
  })

  it('不影响页面原有的 class 和内联样式', () => {
    document.body.innerHTML = `
      <input type="text" class="page-class another" style="border: 1px solid blue; color: green;">
    `
    const input = document.querySelector('input')!
    const originalStyle = input.getAttribute('style')

    highlightAllInputs()
    expect(input.classList.contains('page-class')).toBe(true)
    expect(input.classList.contains(HIGHLIGHT_CLASS)).toBe(true)
    // 高亮期间不改动内联样式
    expect(input.getAttribute('style')).toBe(originalStyle)

    clearAllHighlights()
    expect(input.classList.contains('page-class')).toBe(true)
    expect(input.classList.contains('another')).toBe(true)
    expect(input.classList.contains(HIGHLIGHT_CLASS)).toBe(false)
    expect(input.getAttribute('style')).toBe(originalStyle)
  })

  it('多次开启/关闭循环后状态仍然正确', () => {
    document.body.innerHTML = `<input type="text">`
    for (let i = 0; i < 5; i++) {
      expect(highlightAllInputs().count).toBe(1)
      expect(clearAllHighlights()).toBe(1)
    }
    expect(markedCount()).toBe(0)
    expect(document.getElementById(HIGHLIGHT_STYLE_ID)).toBeNull()
  })

  it('SPA 场景：DOM 替换后重扫，旧标记清理、新元素识别', () => {
    document.body.innerHTML = `<div id="page"><input type="text" id="old"></div>`
    expect(highlightAllInputs().count).toBe(1)

    // 模拟路由切换：整棵子树替换
    document.getElementById('page')!.innerHTML = `<textarea id="new"></textarea><select></select>`
    const result = highlightAllInputs()
    expect(result.count).toBe(2)
    expect(markedCount()).toBe(2)
    expect(document.getElementById('new')!.hasAttribute(HIGHLIGHT_ATTR)).toBe(true)
  })

  it('已高亮元素变为隐藏/禁用后，重扫时取消其高亮', () => {
    document.body.innerHTML = `<input type="text" id="x">`
    expect(highlightAllInputs().count).toBe(1)

    document.getElementById('x')!.setAttribute('disabled', '')
    expect(highlightAllInputs().count).toBe(0)
    expect(markedCount()).toBe(0)
  })
})

describe('Shadow DOM', () => {
  it('识别并高亮 open ShadowRoot 内的输入框，清除时不残留', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = `<input type="text" id="shadow-input">`

    const light = document.createElement('input')
    light.type = 'text'
    light.id = 'light'
    document.body.appendChild(light)

    const result = highlightAllInputs()
    expect(result.count).toBe(2)
    const shadowInput = shadow.querySelector('input')!
    expect(shadowInput.hasAttribute(HIGHLIGHT_ATTR)).toBe(true)
    // Shadow DOM 样式隔离，root 内需单独注入样式
    expect(shadow.querySelector(`#${HIGHLIGHT_STYLE_ID}`)).not.toBeNull()

    clearAllHighlights()
    expect(shadowInput.hasAttribute(HIGHLIGHT_ATTR)).toBe(false)
    expect(shadow.querySelector(`#${HIGHLIGHT_STYLE_ID}`)).toBeNull()
  })
})

describe('敏感信息安全', () => {
  it('元素信息不包含任何输入内容（value）', () => {
    document.body.innerHTML = `<input type="password" id="pwd" name="password" placeholder="请输入密码">`
    const pwd = document.getElementById('pwd') as HTMLInputElement
    pwd.value = 'super-secret-123'

    const info = getElementInfo(pwd)
    expect(info).not.toHaveProperty('value')
    expect(JSON.stringify(info)).not.toContain('super-secret-123')

    const result = highlightAllInputs()
    expect(JSON.stringify(result.elements)).not.toContain('super-secret-123')
  })
})

describe('isElementVisible', () => {
  it('脱离文档的元素不可见', () => {
    const el = document.createElement('input')
    expect(isElementVisible(el)).toBe(false)
  })

  it('hidden 属性不可见', () => {
    const el = document.createElement('input')
    el.hidden = true
    document.body.appendChild(el)
    expect(isElementVisible(el)).toBe(false)
  })
})
