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
          :disabled="status === 'scanning'"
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
          class="action-button clear-button"
          @click="handleClear"
        >
          <el-icon class="button-icon"><RefreshRight /></el-icon>
          <span>清除标识</span>
        </el-button>
      </section>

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
              <span v-if="item.frameUrl" class="item-frame" :title="item.frameUrl">iframe</span>
              <span v-if="item.placeholder" class="item-placeholder">{{ item.placeholder }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- 被跳过的 frame 提示 -->
      <section v-if="skippedFrames.length > 0" class="skipped-section animate-slideInUp">
        <div class="skipped-header">
          <el-icon><WarningFilled /></el-icon>
          <span>已跳过 {{ skippedFrames.length }} 个无法访问的 iframe</span>
        </div>
        <div class="skipped-list">
          <div v-for="frame in skippedFrames" :key="frame.frameId" class="skipped-item">
            <span class="skipped-url" :title="frame.url">{{ frame.url || 'about:blank' }}</span>
            <span class="skipped-reason">{{ frame.reason }}</span>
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
import { ref, computed, onMounted } from 'vue'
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
import type { HighlightStatus, ScanResult, InputElementInfo, SkippedFrame } from '@/types'
import { getCurrentTab, sendMessageToContentScript } from '@/utils/chrome-api'

// 状态管理
const status = ref<HighlightStatus>('idle')
const inputCount = ref(0)
const scanResult = ref<ScanResult | null>(null)
const skippedFrames = ref<SkippedFrame[]>([])

// 挂载时同步页面真实高亮状态（覆盖页面已高亮、SPA 切换、重复开关面板等场景）
onMounted(async () => {
  try {
    const tab = await getCurrentTab()
    if (!tab.id) return

    const response = await sendMessageToContentScript<{
      success: boolean
      isHighlighted?: boolean
      count?: number
      elements?: InputElementInfo[]
      skippedFrames?: SkippedFrame[]
    }>(tab.id, { action: 'getStatus' })

    if (response?.success && response.isHighlighted) {
      status.value = 'highlighted'
      inputCount.value = response.count || 0
      skippedFrames.value = response.skippedFrames || []
      if (response.elements && response.elements.length > 0) {
        scanResult.value = {
          total: response.count || 0,
          elements: response.elements,
          timestamp: Date.now()
        }
      }
    }
  } catch {
    // content script 未注入或当前为受限页面：保持 idle，不影响后续操作
  }
})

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

// 开始扫描
const handleStart = async () => {
  try {
    status.value = 'scanning'

    // 获取当前活动标签页
    const tab = await getCurrentTab()

    if (!tab.id) {
      throw new Error('无法获取当前标签页ID')
    }

    // 向content script发送消息
    const response = await sendMessageToContentScript<{
      success: boolean
      count?: number
      elements?: InputElementInfo[]
      error?: string
      skippedFrames?: SkippedFrame[]
    }>(tab.id, { action: 'highlight' })

    if (response && response.success) {
      status.value = 'highlighted'
      inputCount.value = response.count || 0
      skippedFrames.value = response.skippedFrames || []

      if (response.elements) {
        scanResult.value = {
          total: response.count || 0,
          elements: response.elements,
          timestamp: Date.now()
        }
      }

      ElMessage({
        message: `成功标识 ${response.count} 个输入框元素`,
        type: 'success',
        duration: 3000
      })

      // 有 frame 被跳过时给出明确提示
      if (skippedFrames.value.length > 0) {
        ElMessage({
          message: `已跳过 ${skippedFrames.value.length} 个无法访问的 iframe（跨域受限或已导航）`,
          type: 'warning',
          duration: 4000
        })
      }
    } else {
      throw new Error(response?.error || '扫描失败')
    }
  } catch (error) {
    status.value = 'error'
    console.error('Highlight error:', error)

    ElMessage({
      message: error instanceof Error ? error.message : '操作失败，请刷新页面后重试',
      type: 'error',
      duration: 4000
    })

    // 3秒后恢复idle状态
    setTimeout(() => {
      status.value = 'idle'
    }, 3000)
  }
}

// 清除标识
const handleClear = async () => {
  try {
    // 获取当前活动标签页
    const tab = await getCurrentTab()

    if (!tab.id) {
      throw new Error('无法获取当前标签页ID')
    }

    // 向content script发送消息
    const response = await sendMessageToContentScript<{
      success: boolean
      count?: number
      error?: string
    }>(tab.id, { action: 'clear' })

    if (response && response.success) {
      status.value = 'idle'
      inputCount.value = 0
      scanResult.value = null
      skippedFrames.value = []

      ElMessage({
        message: '已清除所有标识',
        type: 'info',
        duration: 2000
      })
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
  }
}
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

    .item-frame {
      padding: 2px 8px;
      background: rgba(230, 162, 60, 0.2);
      border-radius: 4px;
      font-size: 10px;
      color: #e6a23c;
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

// 被跳过 frame 提示区域
.skipped-section {
  background: var(--card-gradient);
  border: 1px solid rgba(230, 162, 60, 0.4);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-card);

  .skipped-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-sm);
    padding: var(--spacing-sm) var(--spacing-md);
    background: rgba(230, 162, 60, 0.1);
    border-bottom: 1px solid var(--divider-color);
    color: #e6a23c;
    font-weight: 500;
    font-size: 13px;
  }

  .skipped-list {
    max-height: 120px;
    overflow-y: auto;
  }

  .skipped-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--spacing-sm) var(--spacing-md);
    border-bottom: 1px solid var(--divider-color);

    &:last-child {
      border-bottom: none;
    }

    .skipped-url {
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .skipped-reason {
      font-size: 11px;
      color: var(--text-muted);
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
