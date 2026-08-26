// ============================================
// URL 访问限制判断（纯函数，便于单元测试）
// ============================================

// 继承父页面源、允许注入脚本的 about: URL 白名单
const ALLOWED_ABOUT_PATTERN = /^about:(blank|srcdoc)([?#]|$)/

// 浏览器内置 / 扩展自身 / opaque origin 等无法注入脚本的 scheme
const RESTRICTED_SCHEME_PATTERN = /^(chrome|edge|devtools|view-source|chrome-extension|moz-extension|filesystem|data|javascript):/

/**
 * 判断 URL 是否无法注入脚本。
 * about:blank 与 about:srcdoc 继承父页面源，视为可访问；
 * 其余 about:*、浏览器内置页、data:/javascript: 等均为受限。
 */
export function isRestrictedUrl(url: string): boolean {
  if (!url) return false
  if (url.startsWith('about:')) {
    return !ALLOWED_ABOUT_PATTERN.test(url)
  }
  return RESTRICTED_SCHEME_PATTERN.test(url)
}

/**
 * 截断超长 URL（如 data: URL），避免撑爆侧边栏界面
 */
export function truncateUrl(url: string, maxLength = 120): string {
  return url.length > maxLength ? url.slice(0, maxLength) + '…' : url
}
