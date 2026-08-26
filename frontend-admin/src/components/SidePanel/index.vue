<template>
  <div class="side-panel">
    <!-- 头部区域 -->
    <header class="panel-header">
      <div class="header-content">
        <div class="logo-container">
          <div class="logo-icon">
            <el-icon :size="28"><Search /></el-icon>
          </div>
          <div class="logo-text">
            <h1>Input Highlighter</h1>
            <span class="version">v1.0.0</span>
          </div>
        </div>
      </div>
      <div class="header-decoration"></div>
    </header>

    <!-- 主要内容区域 -->
    <main class="panel-main">
      <!-- 功能说明卡片 -->
      <section class="info-card animate-fadeIn">
        <div class="card-header">
          <el-icon :size="20"><InfoFilled /></el-icon>
          <span>功能说明</span>
        </div>
        <div class="card-body">
          <p>点击下方"开始扫描"按钮，将自动识别当前页面中的所有输入框元素，并为其添加醒目的红色边框标识。</p>
          <ul class="feature-list">
            <li><el-icon><Check /></el-icon>识别 input、textarea 等表单元素</li>
            <li><el-icon><Check /></el-icon>添加 2px 红色边框标识</li>
            <li><el-icon><Check /></el-icon>不影响页面正常交互</li>
          </ul>
        </div>
      </section>

      <!-- 状态显示卡片 -->
      <section class="status-card animate-fadeIn" :class="statusClass">
        <div class="status-icon">
          <el-icon v-if="status === 'idle'" :size="32"><Monitor /></el-icon>
          <el-icon v-else-if="status === 'scanning'" :size="32" class="is-loading"><Loading /></el-icon>
          <el-icon v-else-if="status === 'highlighted'" :size="32"><SuccessFilled /></el-icon>
          <el-icon v-else :size="32"><WarningFilled /></el-icon>
        </div>
        <div class="status-content">
          <span class="status-label">当前状态</span>
          <span class="status-text">{{ statusText }}</span>
        </div>
        <div v-if="inputCount > 0" class="status-count">
          <span class="count-number">{{ inputCount }}</span>
          <span class="count-label">个输入框</span>
        </div>
      </section>

      <!-- 操作按钮区域 -->
      <section class="action-section animate-fadeIn">
        <el-button
          v-if="status !== 'highlighted'"
          type="primary"
          size="large"
          :loading="status === 'scanning'"
          :disabled="busy"
          class="action-button start-button"
          @click="handleStart"
        >
          <el-icon v-if="status !== 'scanning'" class="button-icon"><Aim /></el-icon>
          <span>{{ status === 'scanning' ? '扫描中...' : '开始扫描' }}</span>
        </el-button>

        <el-button
          v-else
          type="danger"
          size="large"
          :disabled="busy"
          class="action-button clear-button"
          @click="handleClear"
        >
          <el-icon class="button-icon"><RefreshRight /></el-icon>
          <span>清除标识</span>
        </el-button>
      </section>

      <!-- 部分 frame 失败警告（跨域 iframe / 无权限等），可重试 -->
      <el-alert
        v-if="warningMsg"
        class="warning-alert animate-fadeIn"
        type="warning"
        :closable="false"
        show-icon
      >
        <div class="warning-body">
          <span class="warning-text">{{ warningMsg }}</span>
          <el-button
            size="small"
            type="warning"
            plain
            :loading="busy"
            class="retry-button"
            @click="handleRetry"
          >
            重试
          </el-button>
        </div>
      </el-alert>

      <!-- 扫描结果详情 -->
      <section v-if="scanResult && scanResult.elements.length > 0" class="result-section animate-slideInUp">
        <div class="result-header">
          <el-icon><List /></el-icon>
          <span>扫描结果详情</span>
        </div>
        <div class="result-list">
          <div
            v-for="(item, index) in scanResult.elements"
            :key="index"
            class="result-item"
          >
            <span class="item-index">{{ index + 1 }}</span>
            <div class="item-content">
              <span class="item-tag">{{ item.tagName }}</span>
              <span v-if="item.type" class="item-type">{{ item.type }}</span>
              <span v-if="item.placeholder" class="item-placeholder">{{ item.placeholder }}</span>
            </div>
          </div>
        </div>
      </section>
    </main>

    <!-- 底部区域 -->
    <footer class="panel-footer">
      <div class="footer-content">
        <span class="copyright">Edge Input Highlighter Extension</span>
        <span class="divider">|</span>
        <span class="tech-stack">Vue 3 + Element Plus</span>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { ElMessage } from 'element-plus'
import {
  Search,
  InfoFilled,
  Check,
  Monitor,
  Loading,
  SuccessFilled,
  WarningFilled,
  Aim,
  RefreshRight,
  List
} from '@element-plus/icons-vue'
import type { HighlightStatus, ScanResult, HighlightResponse } from '@/types'
import { getCurrentTab, sendMessageToContentScript } from '@/utils/chrome-api'

// 状态管理
const status = ref<HighlightStatus>('idle')
const inputCount = ref(0)
const scanResult = ref<ScanResult | null>(null)
// 请求进行中标记，防止重复点击 / 并发消息
const busy = ref(false)
// 部分 frame 失败警告（跨域 iframe / 无权限 / 注入失败）
const warningMsg = ref('')
// 警告对应的重试操作
const retryKind = ref<'highlight' | 'clear' | null>(null)

// 计算属性
const statusClass = computed(() => ({
  'status-idle': status.value === 'idle',
  'status-scanning': status.value === 'scanning',
  'status-highlighted': status.value === 'highlighted',
  'status-error': status.value === 'error'
}))

const statusText = computed(() => {
  const statusMap: Record<HighlightStatus, string> = {
    idle: '等待操作',
    scanning: '正在扫描页面...',
    highlighted: '已标识输入框',
    error: '操作失败'
  }
  return statusMap[status.value] || '未知状态'
})

// 重置为空闲状态
const resetToIdle = () => {
  status.value = 'idle'
  inputCount.value = 0
  scanResult.value = null
  warningMsg.value = ''
  retryKind.value = null
}

// 处理聚合响应中的部分 frame 失败警告
const applyWarning = (response: HighlightResponse, kind: 'highlight' | 'clear') => {
  if (response.warning) {
    warningMsg.value = response.warning
    retryKind.value = kind
  } else {
    warningMsg.value = ''
    retryKind.value = null
  }
}

// 警告条「重试」按钮：重新执行上次失败的操作
const handleRetry = () => {
  if (busy.value) return
  if (retryKind.value === 'clear') {
    handleClear()
  } else {
    handleStart()
  }
}

// 开始扫描
const handleStart = async () => {
  if (busy.value) return
  try {
    busy.value = true
    status.value = 'scanning'
    warningMsg.value = ''

    // 获取当前活动标签页
    const tab = await getCurrentTab()

    if (!tab.id) {
      throw new Error('无法获取当前标签页ID')
    }

    // 向content script发送消息（background 会分发到所有 frame 并聚合结果）
    const response = await sendMessageToContentScript<HighlightResponse>(tab.id, {
      action: 'highlight'
    })

    if (response && response.success) {
      status.value = 'highlighted'
      inputCount.value = response.count || 0

      if (response.elements && response.elements.length > 0) {
        scanResult.value = {
          total: response.count || 0,
          elements: response.elements,
          timestamp: Date.now()
        }
      } else {
        scanResult.value = null
      }

      applyWarning(response, 'highlight')

      ElMessage({
        message: response.warning
          ? `已标识 ${response.count} 个输入框，但 ${response.framesFailed ?? 0} 个框架失败`
          : `成功标识 ${response.count} 个输入框元素`,
        type: response.warning ? 'warning' : 'success',
        duration: response.warning ? 5000 : 3000
      })
    } else {
      throw new Error(response?.error || '扫描失败')
    }
  } catch (error) {
    status.value = 'error'
    warningMsg.value = ''
    retryKind.value = null
    console.error('Highlight error:', error)

    ElMessage({
      message: error instanceof Error ? error.message : '操作失败，请刷新页面后重试',
      type: 'error',
      duration: 4000
    })

    // 3秒后恢复idle状态
    setTimeout(() => {
      if (status.value === 'error') {
        resetToIdle()
      }
    }, 3000)
  } finally {
    busy.value = false
  }
}

// 清除标识
const handleClear = async () => {
  if (busy.value) return
  try {
    busy.value = true
    warningMsg.value = ''

    // 获取当前活动标签页
    const tab = await getCurrentTab()

    if (!tab.id) {
      throw new Error('无法获取当前标签页ID')
    }

    // 向content script发送消息
    const response = await sendMessageToContentScript<HighlightResponse>(tab.id, {
      action: 'clear'
    })

    if (response && response.success) {
      if (response.warning) {
        // 部分 frame 清除失败（跨域/无权限）：这些 frame 可能仍有高亮，
        // 保持「已标识」状态并显示警告，引导用户重试
        applyWarning(response, 'clear')
        ElMessage({
          message: '部分框架清除失败，可点击重试',
          type: 'warning',
          duration: 4000
        })
      } else {
        resetToIdle()

        ElMessage({
          message: '已清除所有标识',
          type: 'info',
          duration: 2000
        })
      }
    } else {
      throw new Error(response?.error || '清除失败')
    }
  } catch (error) {
    console.error('Clear error:', error)
    ElMessage({
      message: error instanceof Error ? error.message : '清除失败，请刷新页面后重试',
      type: 'error',
      duration: 3000
    })
  } finally {
    busy.value = false
  }
}

// 被动同步当前标签页的高亮状态（面板打开 / 切换标签页 / 页面刷新后）
// 只读状态，失败时静默回到空闲态，不打扰用户
const syncStatus = async () => {
  if (busy.value) return
  try {
    const tab = await getCurrentTab()
    if (!tab.id) return

    const response = await sendMessageToContentScript<{
      success: boolean
      isHighlighted?: boolean
      count?: number
      error?: string
    }>(tab.id, { action: 'getStatus' })

    if (response && response.success && response.isHighlighted) {
      status.value = 'highlighted'
      inputCount.value = response.count || 0
      // 状态同步时拿不到元素明细，清空旧明细，避免展示错误信息
      scanResult.value = null
      // 被动同步不保留上次操作的警告（用户可重新扫描获得最新状态）
      warningMsg.value = ''
      retryKind.value = null
    } else {
      resetToIdle()
    }
  } catch {
    // 受限页面 / 脚本未注入等情况：静默回到空闲态
    resetToIdle()
  }
}

// 切换标签页时同步状态
const handleTabActivated = () => {
  syncStatus()
}

// 标签页刷新 / 跳转完成后同步状态（content script 重新注入，高亮已重置）
const handleTabUpdated = (
  _tabId: number,
  changeInfo: { status?: string }
) => {
  if (changeInfo.status === 'complete') {
    syncStatus()
  }
}

onMounted(() => {
  syncStatus()
  try {
    chrome.tabs?.onActivated.addListener(handleTabActivated)
    chrome.tabs?.onUpdated.addListener(handleTabUpdated)
  } catch {
    // 非扩展环境下忽略
  }
})

onUnmounted(() => {
  try {
    chrome.tabs?.onActivated.removeListener(handleTabActivated)
    chrome.tabs?.onUpdated.removeListener(handleTabUpdated)
  } catch {
    // 忽略
  }
})
</script>

<style scoped lang="scss">
.side-panel {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--bg-gradient);
}

// 头部样式
.panel-header {
  position: relative;
  padding: var(--spacing-lg) var(--spacing-md);
  background: linear-gradient(135deg, var(--bg-secondary) 0%, var(--bg-dark) 100%);
  border-bottom: 1px solid var(--border-color);

  .header-content {
    position: relative;
    z-index: 1;
  }

  .logo-container {
    display: flex;
    align-items: center;
    gap: var(--spacing-md);
  }

  .logo-icon {
    width: 48px;
    height: 48px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--primary-gradient);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-glow);
    color: white;
  }

  .logo-text {
    h1 {
      font-size: 18px;
      font-weight: 600;
      color: var(--text-primary);
      margin: 0;
      line-height: 1.3;
    }

    .version {
      font-size: 11px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
  }

  .header-decoration {
    position: absolute;
    top: 0;
    right: 0;
    width: 120px;
    height: 100%;
    background: radial-gradient(circle at 100% 0%, rgba(26, 115, 232, 0.15) 0%, transparent 70%);
    pointer-events: none;
  }
}

// 主内容区域
.panel-main {
  flex: 1;
  padding: var(--spacing-md);
  display: flex;
  flex-direction: column;
  gap: var(--spacing-md);
}

// 信息卡片
.info-card {
  background: var(--card-gradient);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-card);

  .card-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-sm);
    padding: var(--spacing-md) var(--spacing-md);
    background: rgba(26, 115, 232, 0.1);
    border-bottom: 1px solid var(--divider-color);
    color: var(--primary-light);
    font-weight: 500;
    font-size: 14px;
  }

  .card-body {
    padding: var(--spacing-md);

    p {
      color: var(--text-secondary);
      font-size: 13px;
      line-height: 1.6;
      margin-bottom: var(--spacing-md);
    }
  }

  .feature-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--spacing-sm);

    li {
      display: flex;
      align-items: center;
      gap: var(--spacing-sm);
      color: var(--text-secondary);
      font-size: 12px;

      .el-icon {
        color: var(--success-color);
        font-size: 14px;
      }
    }
  }
}

// 状态卡片
.status-card {
  display: flex;
  align-items: center;
  gap: var(--spacing-md);
  padding: var(--spacing-md);
  background: var(--card-gradient);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  transition: all var(--transition-normal);

  .status-icon {
    width: 56px;
    height: 56px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-tertiary);
    border-radius: var(--radius-md);
    color: var(--text-muted);
    transition: all var(--transition-normal);
  }

  .status-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;

    .status-label {
      font-size: 11px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .status-text {
      font-size: 14px;
      font-weight: 500;
      color: var(--text-primary);
    }
  }

  .status-count {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: var(--spacing-sm) var(--spacing-md);
    background: rgba(255, 107, 107, 0.15);
    border-radius: var(--radius-md);

    .count-number {
      font-size: 24px;
      font-weight: 700;
      color: var(--accent-color);
      line-height: 1;
    }

    .count-label {
      font-size: 10px;
      color: var(--text-muted);
      margin-top: 2px;
    }
  }

  // 状态变化样式
  &.status-scanning {
    border-color: var(--primary-color);

    .status-icon {
      background: rgba(26, 115, 232, 0.2);
      color: var(--primary-light);
    }

    .is-loading {
      animation: spin 1s linear infinite;
    }
  }

  &.status-highlighted {
    border-color: var(--success-color);

    .status-icon {
      background: rgba(16, 185, 129, 0.2);
      color: var(--success-color);
    }
  }

  &.status-error {
    border-color: var(--accent-color);

    .status-icon {
      background: rgba(255, 107, 107, 0.2);
      color: var(--accent-color);
    }
  }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

// 操作按钮区域
.action-section {
  padding: var(--spacing-sm) 0;

  .action-button {
    width: 100%;
    height: 52px;
    font-size: 16px;
    font-weight: 600;
    border-radius: var(--radius-lg);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-sm);

    .button-icon {
      font-size: 20px;
    }
  }

  .start-button {
    background: linear-gradient(135deg, #1a73e8 0%, #0d5bba 100%);
    box-shadow: 0 4px 20px rgba(26, 115, 232, 0.4);

    &:hover:not(:disabled) {
      background: linear-gradient(135deg, #4a9af5 0%, #1a73e8 100%);
      box-shadow: 0 6px 30px rgba(26, 115, 232, 0.5);
      transform: translateY(-2px);
    }

    &:active:not(:disabled) {
      transform: translateY(0);
    }
  }

  .clear-button {
    background: linear-gradient(135deg, #ff6b6b 0%, #e55050 100%);
    box-shadow: 0 4px 20px rgba(255, 107, 107, 0.4);

    &:hover {
      background: linear-gradient(135deg, #ff8e8e 0%, #ff6b6b 100%);
      box-shadow: 0 6px 30px rgba(255, 107, 107, 0.5);
      transform: translateY(-2px);
    }
  }
}

// 部分 frame 失败警告条
.warning-alert {
  :deep(.el-alert__content) {
    width: 100%;
  }

  .warning-body {
    display: flex;
    align-items: center;
    gap: var(--spacing-sm);

    .warning-text {
      flex: 1;
      font-size: 12px;
      line-height: 1.5;
      color: var(--text-secondary);
    }

    .retry-button {
      flex-shrink: 0;
    }
  }
}

// 扫描结果区域
.result-section {
  background: var(--card-gradient);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-card);

  .result-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-sm);
    padding: var(--spacing-md);
    background: rgba(255, 107, 107, 0.1);
    border-bottom: 1px solid var(--divider-color);
    color: var(--accent-light);
    font-weight: 500;
    font-size: 13px;
  }

  .result-list {
    max-height: 200px;
    overflow-y: auto;
  }

  .result-item {
    display: flex;
    align-items: center;
    gap: var(--spacing-md);
    padding: var(--spacing-sm) var(--spacing-md);
    border-bottom: 1px solid var(--divider-color);
    transition: background var(--transition-fast);

    &:last-child {
      border-bottom: none;
    }

    &:hover {
      background: var(--bg-card-hover);
    }

    .item-index {
      width: 24px;
      height: 24px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg-tertiary);
      border-radius: var(--radius-sm);
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
    }

    .item-content {
      flex: 1;
      display: flex;
      flex-wrap: wrap;
      gap: var(--spacing-xs);
      align-items: center;
    }

    .item-tag {
      padding: 2px 8px;
      background: rgba(26, 115, 232, 0.2);
      border-radius: 4px;
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--primary-light);
      text-transform: lowercase;
    }

    .item-type {
      padding: 2px 8px;
      background: rgba(16, 185, 129, 0.2);
      border-radius: 4px;
      font-size: 10px;
      color: var(--success-light);
    }

    .item-placeholder {
      font-size: 11px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 150px;
    }
  }
}

// 底部区域
.panel-footer {
  padding: var(--spacing-md);
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);

  .footer-content {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-sm);
    font-size: 11px;
    color: var(--text-muted);
  }

  .divider {
    color: var(--border-color);
  }

  .tech-stack {
    color: var(--primary-light);
  }
}
</style>
