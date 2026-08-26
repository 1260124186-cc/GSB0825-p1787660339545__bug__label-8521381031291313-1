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
}

// 输入框元素信息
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
