// ============================================
// 类型定义
// ============================================

// 消息类型
export interface HighlightMessage {
  action: 'highlight' | 'clear' | 'getStatus'
  tabId?: number
}

// 被跳过的 frame（跨域无权限 / 受限页面 / 已导航等）
export interface SkippedFrame {
  frameId: number
  url: string
  reason: string
}

export interface HighlightResponse {
  success: boolean
  count?: number
  error?: string
  isHighlighted?: boolean
  elements?: InputElementInfo[]
  /** 参与统计的 frame 数量（多 frame 聚合时由 background 填充） */
  frameCount?: number
  /** 无法访问而被跳过的 frame 列表 */
  skippedFrames?: SkippedFrame[]
}

// 输入框元素信息
export interface InputElementInfo {
  tagName: string
  type?: string
  id?: string
  name?: string
  placeholder?: string
  /** 元素所在 iframe 的 URL（顶层 frame 的元素无此字段） */
  frameUrl?: string
}

// 扫描结果
export interface ScanResult {
  total: number
  elements: InputElementInfo[]
  timestamp: number
}

// 状态类型
export type HighlightStatus = 'idle' | 'scanning' | 'highlighted' | 'error'
