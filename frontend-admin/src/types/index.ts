// ============================================
// 类型定义
// ============================================

// 消息类型
export interface HighlightMessage {
  action: 'highlight' | 'clear' | 'getStatus' | 'ping'
  tabId?: number
}

export interface HighlightResponse {
  success: boolean
  count?: number
  error?: string
  isHighlighted?: boolean
  elements?: InputElementInfo[]
  ready?: boolean
  // 多 frame 聚合时由 background 补充
  framesResponded?: number
  framesFailed?: number
  framesTotal?: number
  injectedFrames?: number
  // 部分 frame（跨域 iframe / 无权限 / 注入失败）未能处理时的提示
  warning?: string
  failedFrameIds?: number[]
}

// 输入框元素信息（仅元数据，不含任何输入值）
export interface InputElementInfo {
  tagName: string
  type?: string
  id?: string
  name?: string
  placeholder?: string
}

// 扫描结果
export interface ScanResult {
  total: number
  elements: InputElementInfo[]
  timestamp: number
}

// 状态类型
export type HighlightStatus = 'idle' | 'scanning' | 'highlighted' | 'error'
