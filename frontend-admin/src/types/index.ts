// ============================================
// 类型定义
// ============================================

// 发给 content script 的消息动作
export type HighlightAction = 'highlight' | 'clear' | 'getStatus'

// 广播给所有 frame 的消息（携带 requestId 用于聚合上报）
export interface BroadcastMessage {
  action: HighlightAction
  requestId: string
}

// content script 单 frame 向 background 的上报
export interface FrameReportMessage {
  action: '_frameReport'
  requestId: string
  report: FrameReportPayload
}

export interface FrameReportPayload {
  success: boolean
  isActive?: boolean
  count?: number
  error?: string
  isTopFrame?: boolean
  elements?: InputElementInfo[]
}

// content script 加载后查询初始状态
export interface QueryInitialStateMessage {
  action: 'queryInitialState'
}

export interface HighlightResponse {
  success: boolean
  count?: number
  error?: string
  isHighlighted?: boolean
  elements?: InputElementInfo[]
  active?: boolean
  errors?: string[]
  reportedFrames?: number
  successFrames?: number
  failedFrames?: number
  timeoutFrames?: number
  totalFrames?: number
  fullySettled?: boolean
}

// 输入框元素信息（注意：禁止包含 value 等用户输入内容）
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

// 标签页信息
export interface CurrentTabResponse {
  success: boolean
  tab?: chrome.tabs.Tab
  error?: string
}
