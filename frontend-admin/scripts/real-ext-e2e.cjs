/**
 * 真实扩展联调驱动（puppeteer-core）。
 *
 * 与 e2e-test.html 的 chrome API shim 不同，本脚本：
 *  1. 先构建 dist，再以 --load-extension 把真实 MV3 扩展加载进
 *     Microsoft Edge（优先）/ Google Chrome（同源 Chromium MV3 运行时）；
 *  2. service worker（background）、各 frame 的 content script、
 *     chrome-extension:// 侧边栏页面全部是浏览器真实运行链路；
 *  3. 通过 webNavigation.getAllFrames + 逐 frame ping 记录真实 frame 清单；
 *  4. 覆盖：受限 iframe（data: / sandbox）部分失败告警与重试、
 *     跨域 iframe（127.0.0.2）高亮、高亮开启后新建 open Shadow DOM 的
 *     轮询识别与清除、动态新增控件、反复开关稳定性；
 *  5. 回归：页面预置同名 class / 属性 / style 在高亮与清除后均不受影响；
 *  6. 结果（截图 + JSON/Markdown 报告）保留到 e2e-results/。
 *
 * 用法：npm run e2e:real
 */

const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { execSync } = require('child_process')
const puppeteer = require('puppeteer-core')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const RESULTS_DIR = path.join(ROOT, 'e2e-results')
const PORT = 8124
// 跨域 frame 由第二个静态服务提供（端口不同即跨域，不依赖 127/8 回环段可用性）
const CROSS_PORT = 8125
const HOST = '127.0.0.1'
const TEST_URL = `http://${HOST}:${PORT}/real-ext-test.html`
const RED = 'rgb(255, 59, 48)'
const GREEN = 'rgb(0, 128, 0)'
const PURPLE = 'rgb(128, 0, 128)'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function check(name, cond, detail) {
  const ok = !!cond
  checks.push({ name, ok, detail: detail === undefined || detail === null ? '' : String(detail) })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? '  →  ' + detail : ''}`)
}

/* ------------------------------------------------------------
 * 静态服务器：主服务 8124（联调页），跨域服务 8125（frame B）。
 * frame B 与主页同源 IP 但端口不同 = 跨域，用于验证跨域 frame 的
 * 声明式 content script 注入与逐 frame 消息链路。
 * ------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
}
function startServer(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
        const filePath = path.join(ROOT, urlPath === '/' ? 'real-ext-test.html' : urlPath)
        if (!filePath.startsWith(ROOT)) {
          res.writeHead(403); res.end('forbidden'); return
        }
        fs.readFile(filePath, (err, data) => {
          if (err) { res.writeHead(404); res.end('not found'); return }
          res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' })
          res.end(data)
        })
      } catch (e) {
        res.writeHead(500); res.end(e.message)
      }
    })
    server.on('error', reject)
    server.listen(port, HOST, () => resolve(server))
  })
}

/* ------------------------------------------------------------
 * 浏览器定位：
 *  1) 优先 Microsoft Edge（Chromium 非 Chrome 品牌，MV3 运行时与 Edge 扩展目标完全一致，
 *     且未移除 --load-extension 命令行支持）；
 *  2) CHROME_BROWSER_PATH 环境变量指定的浏览器；
 *  3) Chrome for Testing（非品牌官方测试构建，--load-extension 持续可用；
 *     Chrome 137+ 品牌构建移除该开关、142+ 连 feature flag 绕行也移除，故不能用稳定版 Chrome）。
 *  参考：PSA: Removing --load-extension flag in Chrome branded builds（Chromium Extensions, 2025-04）
 * ------------------------------------------------------------ */
async function resolveBrowser() {
  const edgeCandidates = [
    process.env.EDGE_BROWSER_PATH,
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/microsoft-edge'
  ].filter(Boolean)
  for (const p of edgeCandidates) {
    if (fs.existsSync(p)) return { executablePath: p, brand: 'Microsoft Edge' }
  }

  if (process.env.CHROME_BROWSER_PATH && fs.existsSync(process.env.CHROME_BROWSER_PATH)) {
    return { executablePath: process.env.CHROME_BROWSER_PATH, brand: 'custom' }
  }

  const { install, Browser, detectBrowserPlatform, resolveBuildId, computeExecutablePath } =
    require('@puppeteer/browsers')
  const cacheDir = path.join(ROOT, '.puppeteer-cache')
  const platform = detectBrowserPlatform ? detectBrowserPlatform() : undefined
  // 注意：install() 不会把 'stable' 别名解析成具体版本号（直接拼 URL 会 404），
  // 必须先经 resolveBuildId 拿到 last-known-good 版本
  const buildId = await resolveBuildId(Browser.CHROME, platform, 'stable')
  const cachedPath = computeExecutablePath({ browser: Browser.CHROME, buildId, cacheDir, platform })
  if (fs.existsSync(cachedPath)) {
    console.log(`Chrome for Testing ${buildId} 已存在于缓存，直接使用`)
    return { executablePath: cachedPath, brand: 'Chrome for Testing' }
  }
  console.log(`未找到 Edge，自动安装 Chrome for Testing ${buildId}（非品牌 Chromium 构建）…`)
  const installed = await install({
    browser: Browser.CHROME,
    buildId,
    cacheDir,
    platform
  })
  return { executablePath: installed.executablePath, brand: 'Chrome for Testing' }
}

/* ------------------------------------------------------------
 * 在页面 / frame 上下文中运行的统计函数（可序列化）
 * ------------------------------------------------------------ */
function collectStats() {
  const roots = new Set()
  const walk = (root) => {
    roots.add(root)
    let hosts
    try { hosts = root.querySelectorAll('*') } catch (e) { return }
    hosts.forEach((el) => {
      let sr = null
      try { sr = el.shadowRoot } catch (e) { sr = null }
      if (sr && !roots.has(sr)) walk(sr)
    })
  }
  walk(document)
  let extMarks = 0
  let styleNodes = 0
  roots.forEach((r) => {
    try { extMarks += r.querySelectorAll('[data-input-highlighter].input-highlighter-marked').length } catch (e) {}
    try { styleNodes += r.querySelectorAll('style[data-input-highlighter-style]').length } catch (e) {}
  })
  return { extMarks, styleNodes }
}

function presetState() {
  const q = (sel) => document.querySelector(sel)
  const css = (sel) => {
    const s = getComputedStyle(q(sel))
    return { outlineColor: s.outlineColor, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth }
  }
  const has = (sel, cls) => q(sel).classList.contains(cls)
  return {
    classInput: {
      cls: has('#preset-class-input', 'input-highlighter-marked'),
      attr: q('#preset-class-input').hasAttribute('data-input-highlighter'),
      ...css('#preset-class-input')
    },
    classDiv: {
      cls: has('#preset-class-div', 'input-highlighter-marked'),
      attr: q('#preset-class-div').hasAttribute('data-input-highlighter'),
      ...css('#preset-class-div')
    },
    attrInput: {
      cls: has('#preset-attr-input', 'input-highlighter-marked'),
      attr: q('#preset-attr-input').hasAttribute('data-input-highlighter'),
      attrValue: q('#preset-attr-input').getAttribute('data-input-highlighter'),
      ...css('#preset-attr-input')
    },
    attrDiv: {
      cls: has('#preset-attr-div', 'input-highlighter-marked'),
      attrValue: q('#preset-attr-div').getAttribute('data-input-highlighter'),
      ...css('#preset-attr-div')
    },
    styleTarget: css('#preset-style-target'),
    presetStyleExists: !!document.getElementById('preset-style'),
    styleNodesTotal: document.querySelectorAll('style[data-input-highlighter-style]').length,
    normalTextClean:
      !q('#normal-text').classList.contains('input-highlighter-marked') &&
      !q('#normal-text').hasAttribute('data-input-highlighter')
  }
}

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true })

  // 0. 构建最新 dist
  console.log('\n=== 构建扩展（npm run build）===')
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' })
  if (!fs.existsSync(path.join(DIST, 'manifest.json'))) {
    throw new Error('dist/manifest.json 不存在，构建可能失败')
  }

  const server = await startServer(PORT)
  const crossServer = await startServer(CROSS_PORT)
  console.log(`静态服务器已启动：http://${HOST}:${PORT} 与跨域服务 http://${HOST}:${CROSS_PORT}`)

  const { executablePath: browserPath, brand: browserBrand } = await resolveBrowser()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ih-e2e-profile-'))
  fs.mkdirSync(path.join(userDataDir, 'crashes'), { recursive: true })
  const browserLogs = []
  let browser
  let exitCode = 0

  try {
    browser = await puppeteer.launch({
      executablePath: browserPath,
      headless: false,
      userDataDir,
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        // Chrome 137~141 品牌构建可用此 feature 绕行；Edge / CfT 无此特性，忽略即可
        '--disable-features=DisableLoadExtensionCommandLineSwitch',
        // 避免 Crashpad 在沙箱环境写 ~/Library 触发受限告警（不影响测试）
        '--disable-crash-reporter',
        '--disable-breakpad',
        `--crash-dumps-dir=${path.join(userDataDir, 'crashes')}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        `--window-size=1280,1600`
      ]
    })
    browser.on('disconnected', () => { browserLogs.push('browser disconnected') })

    const browserVersion = await browser.version()
    console.log(`浏览器：${browserVersion}（${browserBrand}）`)
    console.log(`可执行文件：${browserPath}`)

    // 1. 等待真实 service worker 就绪
    const swTarget = await browser.waitForTarget(
      (t) => t.type() === 'service_worker' && t.url().endsWith('/scripts/background.js'),
      { timeout: 20000 }
    )
    const worker = await swTarget.worker()
    const extId = new URL(swTarget.url()).host
    console.log(`扩展已加载：id=${extId}`)
    try {
      worker.on('console', (m) => browserLogs.push(`[sw:${m.type()}] ${m.text()}`))
    } catch (e) { /* 旧版 puppeteer 不支持 worker console，忽略 */ }

    // 2. 打开真实联调页
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 1500 })
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push('[pageerror] ' + e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') pageErrors.push(`[console:error] ${m.text()}`)
    })
    await page.goto(TEST_URL, { waitUntil: 'networkidle2', timeout: 30000 })
    await sleep(2000) // 等待 document_idle 的声明式 content script 注入全部 frame

    // 真实 tabId（由 service worker 查 chrome.tabs 得到）
    const tabId = await worker.evaluate(async (urlPattern) => {
      const tabs = await chrome.tabs.query({ url: urlPattern })
      return tabs.length ? tabs[0].id : null
    }, `http://${HOST}:${PORT}/real-ext-test.html*`)
    check('service worker 可查询到联调页 tab', typeof tabId === 'number', `tabId=${tabId}`)

    // 3. 真实 frame 清单：webNavigation.getAllFrames + 逐 frame ping（不触发注入）
    const frameInventory = await worker.evaluate(async (id) => {
      const all = await chrome.webNavigation.getAllFrames({ tabId: id })
      const out = []
      for (const f of all) {
        let pingOk = false
        let pingError = null
        try {
          const r = await chrome.tabs.sendMessage(id, { action: 'ping' }, { frameId: f.frameId })
          pingOk = !!(r && r.ready)
        } catch (e) {
          pingError = String((e && e.message) || e)
        }
        out.push({ frameId: f.frameId, url: f.url, pingOk, pingError })
      }
      return out
    }, tabId)
    console.log('真实 frame 清单：', JSON.stringify(frameInventory, null, 2))

    const reachable = frameInventory.filter((f) => f.pingOk)
    const unreachable = frameInventory.filter((f) => !f.pingOk)
    check('顶层 frame 已声明式注入 content script（ping ok）',
      reachable.some((f) => f.frameId === 0))
    check('同源 iframe 已注入 content script（ping ok）',
      reachable.some((f) => /real-ext-frame\.html\?tag=a/.test(f.url)),
      reachable.filter((f) => /tag=a/.test(f.url)).map((f) => f.url).join(','))
    check('跨域 iframe（127.0.0.1:8125，端口不同即跨域）已注入 content script（ping ok）',
      reachable.some((f) => /127\.0\.0\.1:8125.*tag=b/.test(f.url)),
      reachable.filter((f) => /tag=b/.test(f.url)).map((f) => f.url).join(','))
    // 错误页 frame 的 URL 可能报告为原始 :9/:10 地址，也可能提交为 chrome-error:// 页
    const errFrames = unreachable.filter((f) =>
      /127\.0\.0\.1:(9|10)\//.test(f.url) || /^chrome-error:/.test(f.url) || /^about:blank/.test(f.url))
    const fallbackFrames = unreachable.filter((f) => /^(data:|about:srcdoc)/.test(f.url))
    check('受限错误页 frame（连接拒绝 :9/:10）声明式注入失败（ping 失败）',
      errFrames.length === 2,
      errFrames.map((f) => f.frameId + ':' + f.url.slice(0, 45)).join(' | '))
    check('data: / sandbox frame 声明式未注入（ping 失败；后续由 chrome.scripting 兜底）',
      fallbackFrames.length === 2,
      unreachable.map((f) => f.frameId + ':' + f.url.slice(0, 40)).join(' | '))

    // 4. 打开真实侧边栏页（chrome-extension://<id>/index.html），
    //    仅拦截 getCurrentTab 让它指向联调 tab；其余消息全部走真实 SW
    const sidebar = await browser.newPage()
    await sidebar.setViewport({ width: 420, height: 1000 })
    const sidebarErrors = []
    sidebar.on('pageerror', (e) => sidebarErrors.push('[sidebar pageerror] ' + e.message))
    await sidebar.evaluateOnNewDocument((id, url) => {
      const orig = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = function (message, callback) {
        if (message && message.action === 'getCurrentTab') {
          setTimeout(function () {
            callback({ success: true, tab: { id, url, active: true, currentWindow: true } })
          }, 0)
          return
        }
        return orig(message, callback)
      }
    }, tabId, TEST_URL)
    await sidebar.goto(`chrome-extension://${extId}/index.html`, { waitUntil: 'networkidle2' })
    await sidebar.waitForSelector('.start-button', { timeout: 15000 })

    const sidebarState = () => sidebar.evaluate(() => ({
      status: (document.querySelector('.status-text') || {}).textContent || '',
      count: (document.querySelector('.count-number') || {}).textContent || '0',
      warning: (document.querySelector('.warning-alert .warning-text') || {}).textContent || '',
      hasRetry: !!document.querySelector('.warning-alert .retry-button')
    }))
    const waitFor = async (fn, timeout = 20000, label = '') => {
      const start = Date.now()
      while (Date.now() - start < timeout) {
        try { if (await fn()) return } catch (e) {}
        await sleep(200)
      }
      throw new Error('等待超时：' + label)
    }
    const clickStart = async () => {
      await sidebar.click('.start-button')
      await waitFor(async () => !!(await sidebar.$('.clear-button')), 15000, '扫描完成(clear-button)')
    }
    const clickClear = async () => {
      await sidebar.click('.clear-button')
      await waitFor(async () => !!(await sidebar.$('.start-button')), 15000, '清除完成(start-button)')
    }

    const findFrame = (pred) => page.frames().find(pred)
    const fSame = () => findFrame((f) => /real-ext-frame\.html\?tag=a/.test(f.url()))
    const fCross = () => findFrame((f) => /127\.0\.0\.1:8125.*real-ext-frame\.html\?tag=b/.test(f.url()))
    const fData = () => findFrame((f) => f.url().startsWith('data:'))
    const fSandbox = () => findFrame((f) => f.url() === 'about:srcdoc')
    const fErr1 = () => findFrame((f) => /127\.0\.0\.1:9\//.test(f.url()))
    const fErr2 = () => findFrame((f) => /127\.0\.0\.1:10\//.test(f.url()))
    const safeStats = async (frame, label) => {
      if (!frame) return { extMarks: 0, styleNodes: 0, note: label + ' frame 未找到' }
      try { return await frame.evaluate(collectStats) }
      catch (e) { return { extMarks: 0, styleNodes: 0, note: label + ' 不可访问: ' + e.message } }
    }

    /* ---------- 5. 首次扫描：受限错误页 frame 部分失败告警 + scripting 兜底注入 ---------- */
    console.log('\n=== 首次扫描（含 2 个受限错误页 frame + 2 个兜底注入 frame）===')
    await clickStart()
    await sleep(800)
    let st = await sidebarState()
    check('侧边栏进入「已标识」状态', /已标识/.test(st.status), st.status)
    // 计数：top5 + 同源4 + 跨域4 + data兜底2 + sandbox兜底2 = 17；2 个错误页 frame 失败
    check('侧边栏计数 = 17（top5 + 同源4 + 跨域4 + data2 + sandbox2）', st.count === '17', st.count)
    check('面板显示部分 frame 失败警告',
      /\d+\s*个框架/.test(st.warning) && /未能扫描/.test(st.warning) && /重试/.test(st.warning),
      st.warning.slice(0, 120))
    check('警告条数 = 2（连接拒绝错误页 frame ×2）', /有\s*2\s*个框架/.test(st.warning), st.warning.slice(0, 60))
    check('警告条内「重试」按钮可见', st.hasRetry)

    await sidebar.screenshot({ path: path.join(RESULTS_DIR, 'sidebar-warning.png') })
    await page.screenshot({ path: path.join(RESULTS_DIR, 'page-highlight.png') })

    const topStats1 = await page.evaluate(collectStats)
    const sameStats1 = await safeStats(fSame(), 'same')
    const crossStats1 = await safeStats(fCross(), 'cross')
    const dataStats1 = await safeStats(fData(), 'data')
    const sandboxStats1 = await safeStats(fSandbox(), 'sandbox')
    const err1Stats1 = await safeStats(fErr1(), 'err1')
    const err2Stats1 = await safeStats(fErr2(), 'err2')
    check('顶层 frame 高亮 5 个输入框（3 普通 + 2 预置同名标记输入框）',
      topStats1.extMarks === 5, `extMarks=${topStats1.extMarks}`)
    check('顶层 frame 样式表 = 2（页面预置 1 + 扩展注入 1）',
      topStats1.styleNodes === 2, `styleNodes=${topStats1.styleNodes}`)
    check('同源 iframe 高亮 4 个输入框（含已存在 Shadow DOM 1 个）',
      sameStats1.extMarks === 4, `extMarks=${sameStats1.extMarks}`)
    check('跨域 iframe（:8125）高亮 4 个输入框（跨域链路真实可用）',
      crossStats1.extMarks === 4, `extMarks=${crossStats1.extMarks}`)
    check('data: frame 由 chrome.scripting 兜底注入并高亮 2 个输入框',
      dataStats1.extMarks === 2 && dataStats1.styleNodes === 1, JSON.stringify(dataStats1))
    check('sandbox frame 由 chrome.scripting 兜底注入并高亮 2 个输入框',
      sandboxStats1.extMarks === 2 && sandboxStats1.styleNodes === 1, JSON.stringify(sandboxStats1))
    check('受限错误页 frame（:9）无任何高亮（声明式与编程式注入均失败）',
      err1Stats1.extMarks === 0, JSON.stringify(err1Stats1))
    check('受限错误页 frame（:10）无任何高亮（声明式与编程式注入均失败）',
      err2Stats1.extMarks === 0, JSON.stringify(err2Stats1))

    /* ---------- 6. 预置同名 class / 属性 / style 回归（高亮期间）---------- */
    console.log('\n=== 回归：预置同名标记在高亮期间不被误伤 ===')
    const pre = await page.evaluate(presetState)
    check('预置同名 class 的 div 未被加上扩展属性、仍为页面绿色轮廓（双锚定选择器隔离）',
      pre.classDiv.cls === true && pre.classDiv.attr === false &&
      pre.classDiv.outlineColor === GREEN && pre.classDiv.outlineStyle === 'dashed',
      JSON.stringify(pre.classDiv))
    check('预置同名 class 的输入框：扩展补加属性、高亮红色生效（特异性高于页面规则）',
      pre.classInput.cls === true && pre.classInput.attr === true &&
      pre.classInput.outlineColor === RED,
      JSON.stringify(pre.classInput))
    check('预置同名属性的 div：属性值 page-div 保留、无 class、无红色轮廓',
      pre.attrDiv.attrValue === 'page-div' && pre.attrDiv.cls === false &&
      pre.attrDiv.outlineStyle === 'none',
      JSON.stringify(pre.attrDiv))
    check('预置同名属性的输入框：属性值 page-preset-value 未被改写、补加 class 后高亮红色',
      pre.attrInput.attr === true && pre.attrInput.attrValue === 'page-preset-value' &&
      pre.attrInput.cls === true && pre.attrInput.outlineColor === RED,
      JSON.stringify(pre.attrInput))
    check('预置 <style> 规则目标保持紫色点线（页面自有样式不受影响）',
      pre.styleTarget.outlineColor === PURPLE && pre.styleTarget.outlineStyle === 'dotted',
      JSON.stringify(pre.styleTarget))
    check('预置 <style data-input-highlighter-style> 节点存在且未被替换',
      pre.presetStyleExists === true && pre.styleNodesTotal === 2,
      `exists=${pre.presetStyleExists}, total=${pre.styleNodesTotal}`)

    /* ---------- 7. 高亮开启后新建 open Shadow DOM（轮询兜底）---------- */
    console.log('\n=== 高亮后新建 open Shadow DOM ===')
    await fSame().evaluate(() => {
      const host = document.getElementById('late-host')
      const sr = host.attachShadow({ mode: 'open' })
      const inp = document.createElement('input')
      inp.placeholder = '后置Shadow输入框'
      sr.appendChild(inp)
    })
    await sleep(2300) // 轮询间隔 1000ms + 余量
    const late = await fSame().evaluate(() => {
      const sr = document.getElementById('late-host').shadowRoot
      const inp = sr.querySelector('input')
      return {
        marked: inp.hasAttribute('data-input-highlighter') &&
          inp.classList.contains('input-highlighter-marked'),
        styled: !!sr.querySelector('style[data-input-highlighter-style]')
      }
    })
    check('高亮后新建 Shadow DOM 内输入框被轮询发现并高亮', late.marked === true, JSON.stringify(late))
    check('新建 Shadow DOM 内注入了扩展样式表', late.styled === true, JSON.stringify(late))

    // 对照组：普通 DOM 动态新增（MutationObserver 快速路径）
    await page.evaluate(() => {
      const inp = document.createElement('input')
      inp.id = 'dyn-input'
      inp.placeholder = '动态新增输入框'
      document.body.appendChild(inp)
    })
    await sleep(800)
    const dynMarked = await page.evaluate(() => {
      const inp = document.getElementById('dyn-input')
      return inp.hasAttribute('data-input-highlighter') && inp.classList.contains('input-highlighter-marked')
    })
    check('动态新增普通 DOM 输入框被 Observer 高亮', dynMarked === true)

    /* ---------- 8. 重试：受限错误页 frame 持久失败；移除后重试成功 ---------- */
    console.log('\n=== 重试：错误页 frame 持久失败 → 移除后警告消除 ===')
    await sidebar.click('.warning-alert .retry-button')
    await sleep(2500)
    st = await sidebarState()
    check('错误页 frame 仍存在时点重试：警告持久展示（不再谎报成功）',
      /\d+\s*个框架/.test(st.warning), st.warning.slice(0, 80))

    await page.evaluate(() => {
      document.getElementById('frame-err1')?.remove()
      document.getElementById('frame-err2')?.remove()
    })
    await sleep(500)
    await sidebar.click('.warning-alert .retry-button')
    await waitFor(async () => {
      const s = await sidebarState()
      return s.count === '19' && s.warning === ''
    }, 20000, '重试后全 frame 成功')
    st = await sidebarState()
    check('移除错误页 frame 后重试：警告消失', st.warning === '', st.warning)
    // 17（首扫）+ 后置 Shadow 1 + 动态输入 1 = 19
    check('重试后计数 = 19（top6 + 同源5 + 跨域4 + data2 + sandbox2）', st.count === '19', st.count)
    await sidebar.screenshot({ path: path.join(RESULTS_DIR, 'sidebar-success.png') })

    // 重试后再核对一次 frame 清单（真实运行记录）
    const inventoryAfter = await worker.evaluate(async (id) => {
      const all = await chrome.webNavigation.getAllFrames({ tabId: id })
      return all.map((f) => ({ frameId: f.frameId, url: f.url }))
    }, tabId)
    check('移除错误页 frame 后 webNavigation 清单剩 5 个 frame（top/同源/跨域/data/sandbox）',
      inventoryAfter.length === 5, inventoryAfter.map((f) => f.frameId).join(','))

    /* ---------- 9. 清除：仅清理扩展自有内容，预置内容原样保留 ---------- */
    console.log('\n=== 清除标识：预置同名内容回归 ===')
    await clickClear()
    await sleep(800)
    st = await sidebarState()
    check('清除后侧边栏回到空闲态', /等待操作/.test(st.status), st.status)

    const post = await page.evaluate(presetState)
    check('预置 class 输入框：class 保留、扩展属性移除、恢复页面绿色虚线',
      post.classInput.cls === true && post.classInput.attr === false &&
      post.classInput.outlineColor === GREEN && post.classInput.outlineStyle === 'dashed',
      JSON.stringify(post.classInput))
    check('预置 class 的 div：class 保留、无属性、绿色虚线',
      post.classDiv.cls === true && post.classDiv.attr === false &&
      post.classDiv.outlineColor === GREEN,
      JSON.stringify(post.classDiv))
    check('预置属性输入框：属性与原值 page-preset-value 保留、扩展 class 移除、无红色轮廓',
      post.attrInput.attr === true && post.attrInput.attrValue === 'page-preset-value' &&
      post.attrInput.cls === false && post.attrInput.outlineColor !== RED,
      JSON.stringify(post.attrInput))
    check('预置属性 div：属性值 page-div 保留、无扩展 class',
      post.attrDiv.attrValue === 'page-div' && post.attrDiv.cls === false,
      JSON.stringify(post.attrDiv))
    check('预置 <style> 节点保留、规则目标仍为紫色点线',
      post.presetStyleExists === true && post.styleNodesTotal === 1 &&
      post.styleTarget.outlineColor === PURPLE && post.styleTarget.outlineStyle === 'dotted',
      JSON.stringify({ exists: post.presetStyleExists, total: post.styleNodesTotal, target: post.styleTarget }))
    check('普通输入框无任何扩展标记残留', post.normalTextClean === true)

    const topStats2 = await page.evaluate(collectStats)
    const sameStats2 = await safeStats(fSame(), 'same')
    const crossStats2 = await safeStats(fCross(), 'cross')
    const dataStats2 = await safeStats(fData(), 'data')
    const sandboxStats2 = await safeStats(fSandbox(), 'sandbox')
    check('清除后顶层无扩展标记残留', topStats2.extMarks === 0, `extMarks=${topStats2.extMarks}`)
    check('清除后顶层仅剩页面预置样式表（1 个）',
      topStats2.styleNodes === 1, `styleNodes=${topStats2.styleNodes}`)
    check('清除后同源 frame（含后置 Shadow DOM）无标记 / 样式残留',
      sameStats2.extMarks === 0 && sameStats2.styleNodes === 0, JSON.stringify(sameStats2))
    check('清除后跨域 frame 无标记 / 样式残留',
      crossStats2.extMarks === 0 && crossStats2.styleNodes === 0, JSON.stringify(crossStats2))
    check('清除后 data: frame 兜底注入的标记 / 样式全部移除',
      dataStats2.extMarks === 0 && dataStats2.styleNodes === 0, JSON.stringify(dataStats2))
    check('清除后 sandbox frame 兜底注入的标记 / 样式全部移除',
      sandboxStats2.extMarks === 0 && sandboxStats2.styleNodes === 0, JSON.stringify(sandboxStats2))

    /* ---------- 10. 反复开关 3 次：计数稳定、清除归零 ---------- */
    console.log('\n=== 反复开关 3 次稳定性 ===')
    let stable = true
    let stableDetail = ''
    const EXPECTED_ON = 19 // top6 + 同源5 + 跨域4 + data2 + sandbox2（错误页 frame 已移除）
    for (let i = 1; i <= 3; i++) {
      await clickStart()
      await sleep(600)
      const s = await sidebarState()
      const t = await page.evaluate(collectStats)
      const fsA = await safeStats(fSame(), 'same')
      const fsB = await safeStats(fCross(), 'cross')
      const fsD = await safeStats(fData(), 'data')
      const fsS = await safeStats(fSandbox(), 'sandbox')
      const total = t.extMarks + fsA.extMarks + fsB.extMarks + fsD.extMarks + fsS.extMarks
      if (s.count !== String(EXPECTED_ON) || total !== EXPECTED_ON) {
        stable = false
        stableDetail = `第${i}次扫描：徽标=${s.count}，实际标记=${total}`
      }
      await clickClear()
      await sleep(500)
      const t2 = await page.evaluate(collectStats)
      const f2a = await safeStats(fSame(), 'same')
      const f2b = await safeStats(fCross(), 'cross')
      const f2d = await safeStats(fData(), 'data')
      const f2s = await safeStats(fSandbox(), 'sandbox')
      const marksLeft = t2.extMarks + f2a.extMarks + f2b.extMarks + f2d.extMarks + f2s.extMarks
      // 顶层 styleNodes 恒为 1（页面预置），其余 frame 扩展样式应为 0
      const extStylesLeft = (t2.styleNodes - 1) + f2a.styleNodes + f2b.styleNodes +
        f2d.styleNodes + f2s.styleNodes
      if (marksLeft !== 0 || extStylesLeft !== 0) {
        stable = false
        stableDetail = `第${i}次清除残留：标记=${marksLeft}，扩展样式=${extStylesLeft}`
      }
    }
    check('反复开关 3 次：扫描恒为 19、清除恒为 0（含 Shadow DOM 与兜底注入 frame 无残留）',
      stable, stableDetail)

    /* ---------- 11. 全程无 JS 错误 ---------- */
    check('联调页全程无未捕获 JS 错误',
      pageErrors.length === 0, pageErrors.join(' | '))
    check('侧边栏全程无未捕获 JS 错误',
      sidebarErrors.length === 0, sidebarErrors.join(' | '))

    /* ---------- 12. 写报告 ---------- */
    const passed = checks.filter((c) => c.ok).length
    const report = {
      timestamp: new Date().toISOString(),
      browser: browserVersion,
      browserBrand,
      executablePath: browserPath,
      extensionId: extId,
      testUrl: TEST_URL,
      runtime: '真实 MV3 扩展（--load-extension 加载 dist；SW + content script + 侧边栏全链路真实运行）',
      frameInventoryBefore: frameInventory,
      frameInventoryAfter: inventoryAfter,
      summary: { total: checks.length, passed, failed: checks.length - passed },
      checks,
      logs: browserLogs.slice(-50),
      pageErrors,
      screenshots: ['e2e-results/sidebar-warning.png', 'e2e-results/page-highlight.png', 'e2e-results/sidebar-success.png']
    }
    fs.writeFileSync(path.join(RESULTS_DIR, 'real-ext-report.json'), JSON.stringify(report, null, 2))

    const md = []
    md.push('# 真实扩展联调报告')
    md.push('')
    md.push(`- 时间：${report.timestamp}`)
    md.push(`- 浏览器：${browserVersion}（${browserBrand}）`)
    md.push(`- 可执行文件：\`${browserPath}\``)
    md.push(`- 扩展 ID：\`${extId}\`（--load-extension 加载真实 dist）`)
    md.push(`- 联调页：${TEST_URL}`)
    md.push(`- 结果：**${passed}/${checks.length} 通过**${checks.length - passed ? `，失败 ${checks.length - passed}` : ''}`)
    md.push('')
    md.push('## 真实 frame 清单（webNavigation.getAllFrames + 逐 frame ping）')
    md.push('')
    md.push('| frameId | URL | content script |')
    md.push('| --- | --- | --- |')
    frameInventory.forEach((f) => {
      md.push(`| ${f.frameId} | \`${f.url.replace(/\|/g, '%7C')}\` | ${f.pingOk ? '✅ 已注入' : '❌ ' + (f.pingError || '不可达').slice(0, 60)} |`)
    })
    md.push('')
    md.push('## 检查项')
    md.push('')
    checks.forEach((c) => {
      md.push(`- ${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? '  →  ' + c.detail : ''}`)
    })
    md.push('')
    md.push('## 截图')
    md.push('')
    md.push('- `sidebar-warning.png`：受限 frame 部分失败警告与重试按钮')
    md.push('- `page-highlight.png`：联调页高亮状态（含预置回归区）')
    md.push('- `sidebar-success.png`：受限 frame 移除后重试成功')
    fs.writeFileSync(path.join(RESULTS_DIR, 'real-ext-report.md'), md.join('\n'))

    console.log(`\n报告已写入 ${RESULTS_DIR}`)
    if (passed !== checks.length) exitCode = 1
  } catch (e) {
    console.error('联调流程异常：', e)
    checks.push({ name: '联调流程异常: ' + e.message, ok: false, detail: e.stack || '' })
    exitCode = 1
  } finally {
    try {
      const passed = checks.filter((c) => c.ok).length
      if (checks.length && !fs.existsSync(path.join(RESULTS_DIR, 'real-ext-report.json'))) {
        fs.writeFileSync(path.join(RESULTS_DIR, 'real-ext-report.json'),
          JSON.stringify({ timestamp: new Date().toISOString(), summary: { total: checks.length, passed, failed: checks.length - passed }, checks }, null, 2))
      }
    } catch (e) {}
    if (browser) await browser.close().catch(() => {})
    try { server.close() } catch (e) {}
    try { crossServer.close() } catch (e) {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch (e) {}
  }
  process.exit(exitCode)
}

main()
