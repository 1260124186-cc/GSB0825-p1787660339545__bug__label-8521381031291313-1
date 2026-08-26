import { describe, it, expect } from 'vitest'
import { isRestrictedUrl, truncateUrl } from '../src/scripts/url-filter'

describe('isRestrictedUrl', () => {
  it('放行普通 http/https 页面', () => {
    expect(isRestrictedUrl('https://example.com')).toBe(false)
    expect(isRestrictedUrl('http://localhost:8080/page')).toBe(false)
    expect(isRestrictedUrl('file:///Users/test/page.html')).toBe(false)
  })

  it('放行 about:blank 与 about:srcdoc（继承父页面源，可注入）', () => {
    expect(isRestrictedUrl('about:blank')).toBe(false)
    expect(isRestrictedUrl('about:srcdoc')).toBe(false)
    expect(isRestrictedUrl('about:blank#foo')).toBe(false)
  })

  it('拦截其它 about: 页面', () => {
    expect(isRestrictedUrl('about:config')).toBe(true)
    expect(isRestrictedUrl('about:blanked')).toBe(true)
  })

  it('拦截浏览器内置页与扩展页', () => {
    expect(isRestrictedUrl('edge://settings/')).toBe(true)
    expect(isRestrictedUrl('chrome://extensions/')).toBe(true)
    expect(isRestrictedUrl('chrome-extension://abc/page.html')).toBe(true)
    expect(isRestrictedUrl('devtools://inspector')).toBe(true)
    expect(isRestrictedUrl('view-source:https://a.com')).toBe(true)
  })

  it('拦截 opaque origin / 不可注入 scheme', () => {
    expect(isRestrictedUrl('data:text/html,<input>')).toBe(true)
    expect(isRestrictedUrl('javascript:alert(1)')).toBe(true)
    expect(isRestrictedUrl('filesystem:https://a.com/x')).toBe(true)
  })

  it('空 URL 不视为受限（由后续注入流程处理）', () => {
    expect(isRestrictedUrl('')).toBe(false)
  })
})

describe('truncateUrl', () => {
  it('短 URL 原样返回', () => {
    expect(truncateUrl('https://a.com')).toBe('https://a.com')
  })

  it('超长 URL 截断并加省略号', () => {
    const long = 'data:text/html,' + 'x'.repeat(200)
    const result = truncateUrl(long, 120)
    expect(result.length).toBe(121)
    expect(result.endsWith('…')).toBe(true)
  })
})
