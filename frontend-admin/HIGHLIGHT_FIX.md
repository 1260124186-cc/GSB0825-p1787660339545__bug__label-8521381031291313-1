# 高亮功能修复说明与验证步骤

本次修复针对 Edge Input Highlighter 在复杂网页下的一系列问题，涉及三个核心文件：

- `src/scripts/content.ts`：识别与高亮核心逻辑
- `src/scripts/background.ts`：消息通信与脚本注入兜底
- `src/components/SidePanel/index.vue`：面板状态同步

## 修复内容概览

### 1. 识别更准确
- 覆盖 `input` / `textarea` / `select` / `contenteditable`（含 `plaintext-only`）及 `role=textbox|searchbox|combobox`。
- 明确排除：`disabled`、`readonly`、`hidden` 属性、`type=hidden`、`aria-hidden=true`、`aria-disabled=true`、`aria-readonly=true`、`contenteditable=false`、`display:none`、`visibility:hidden/collapse`、`opacity:0` 及零尺寸元素。
- 支持递归遍历开放的 **Shadow DOM**。

### 2. 明确的扩展所有权，绝不误清网页内容
- 每次脚本加载生成唯一 `OWNER_TOKEN`（如 `ih-<time>-<rand>`）。
- 元素标记属性 `data-input-highlighter` 的**值即为该 token**，注入的 `<style>` 带 `data-input-highlighter-style="<token>"` 属性并保存节点引用。
- 高亮样式选择器为 `[data-input-highlighter="<token>"]`；**清除时只移除“值等于本次 token”的属性与“引用集合中且校验通过”的样式节点**，不再依赖固定 id/固定属性值匹配，因此即使页面自身存在同名属性或 `<style>` 也不会被误删。
- 不修改网页原有 `class`，也不写入元素内联 `style`。

### 3. 不再重复高亮
- `highlightElement` 幂等（已带本次 token 则跳过）；统计以“实际带本次 token 标记的元素”为准，天然去重。

### 4. 动态 DOM 与 Shadow DOM 的完整重扫闭环
- `MutationObserver` **同时监听子节点增删与属性变化**（`style/class/hidden/disabled/readonly/type/contenteditable/role/aria-*`），并**递归为 document 及每个开放 ShadowRoot 挂载观察**；发现新的 ShadowRoot 时会补挂观察。
- 重扫采用**对账式 `reconcileHighlights()`**：对不再合格（被禁用/只读/隐藏/移除）的已标记元素**撤销**高亮，对新合格元素**补充**高亮——形成增补+撤销的完整闭环。
- 忽略本扩展自身标记属性的变更，避免观察回环；扫描期间临时断开观察。

### 5. 跨执行世界的 SPA 路由方案
- content script 运行在 isolated world，直接改写页面 `history.pushState/replaceState` **无法可靠捕获页面自身（main world）发起的路由切换**。
- 改由 background 监听 `chrome.webNavigation.onHistoryStateUpdated` 与 `onReferenceFragmentUpdated`（对 pushState/replaceState/hash 变化均生效），再按 `tabId + frameId` 定向发送 `routeChanged` 通知，content 收到后重扫。
- **不再改写页面任何 API**，因此关闭高亮后天然无 history 改写/监听残留。

### 6. 消息通信与注入兜底（含跨域 iframe）
- background 通过 `chrome.webNavigation.getAllFrames` 枚举页面内所有 frame（主框架 + 各层 iframe，含**跨域 iframe**），对每个 frame 逐一 `ping` 探测、必要时用 `chrome.scripting.executeScript({ frameIds })` 兜底注入，再按 `frameId` 定向发送 highlight/clear/getStatus。
- **按 frame 广播并聚合结果**：单个 frame 失败（跨域受限、拒绝注入等）不影响其它 frame，count/elements 跨 frame 累加，只要有任一 frame 成功即整体成功。
- content script 加了**重复注入守卫**（`window.__inputHighlighterInjected__`），避免声明式注入与兜底注入并存时监听器注册两次、响应重复。
- 受限页面（`chrome://`、`edge://`、扩展商店等）给出友好提示而非报错崩溃。
- 侧边栏打开时通过 `getStatus` 同步页面真实高亮状态，避免刷新后状态不一致。

### 7. 隐私安全
- 脚本**从不读取任何元素的 `value`**（密码框等敏感输入内容不会被读取、保存或写入日志）。
- 日志仅记录消息 `action`，且默认 `DEBUG=false` 关闭调试输出。

## 手工验证步骤

构建：`npm run build`，然后在 `edge://extensions/` 加载 `dist` 目录。

1. **基础识别**：打开含多种表单的页面（如登录页），点击“开始扫描”，确认 input/textarea/select/contenteditable 被红框标识，数量与页面一致。
2. **排除项**：确认 disabled、readonly、`type=hidden`、`display:none` 的输入框**未**被高亮。
3. **无重复**：连续多次点击“开始扫描”，确认边框不叠加、数量稳定。
4. **清除干净**：点击“清除标识”，用 DevTools 检查目标元素——`class`、`style` 应与高亮前完全一致，页面无带 `data-input-highlighter-style` 的 `<style>` 残留。
5. **所有权隔离**：在页面上**预置**一个 `<div data-input-highlighter="foo">` 或 `<style data-input-highlighter-style="foo">`，扫描后再清除，确认这些**页面自带的同名节点/属性未被删除**（因 token 不匹配）。
6. **多次开关**：反复“扫描→清除→扫描”，行为稳定、无残留。
7. **动态新增**：扫描后用控制台 `document.body.appendChild(document.createElement('input'))`，约 0.25s 后新输入框应自动高亮。
8. **属性变化撤销**：扫描后对某已高亮 input 执行 `el.disabled = true`（或加 `hidden` / `style.display='none'` / `aria-readonly="true"`），约 0.25s 后其高亮应被**自动撤销**；改回后应重新高亮。
9. **Shadow DOM 动态节点**：向某个开放 ShadowRoot 内 `appendChild` 一个 input，确认它被自动高亮；清除后也被清掉。
10. **SPA 路由**：在 SPA 站点（Vue/React 路由 demo）扫描后切换路由（含仅 hash 变化），新页面输入框应被高亮——无需依赖页面暴露 history。
11. **密码安全**：在密码框输入内容，确认控制台无任何 value 相关日志，扫描结果详情不含输入内容。
12. **异常页面**：在 `edge://settings` 等受限页面点击“开始扫描”，应弹出友好提示且不崩溃。
13. **脚本未注入**：安装扩展后**不刷新**已打开的普通网页，直接点击“开始扫描”，background 应自动注入脚本并成功高亮。
14. **状态同步**：高亮后刷新页面再打开侧边栏，面板状态应回到“等待操作”。
15. **跨域 iframe**：打开一个内嵌**跨域 iframe**（不同源）且 iframe 内有输入框的页面，点击“开始扫描”——iframe 内的输入框也应被高亮，计数包含 iframe 中的数量；点击“清除标识”后 iframe 内高亮同样被清除。
16. **语义禁用/只读**：构造带 `role="textbox" aria-disabled="true"` 与 `role="textbox" aria-readonly="true"` 的元素，扫描后确认它们**未**被高亮。
17. **无 API 改写残留**：扫描后在控制台确认 `history.pushState.toString()` 仍为原生实现（本方案不改写 history），路由切换仍能正确重扫。
