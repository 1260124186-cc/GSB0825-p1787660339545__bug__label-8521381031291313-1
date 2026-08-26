# Edge Input Highlighter - 浏览器输入框高亮插件

## How to Run

### 开发环境运行

```bash
# 1. 安装依赖
npm install

# 2. 启动开发服务器
npm run dev

# 3. 构建扩展
npm run build
```

### 安装到Edge浏览器

1. 构建项目：`npm run build`
2. 打开Edge浏览器，访问 `edge://extensions/`
3. 开启"开发人员模式"（右上角开关）
4. 点击"加载解压缩的扩展"
5. 选择项目根目录下的 `dist` 文件夹
6. 点击扩展图标或使用快捷键打开侧边栏

### Docker运行

```bash
# 构建并运行
docker-compose up --build

# 后台运行
docker-compose up -d

# 开发模式运行
docker-compose --profile dev up dev
```

## Services

| 服务名称 | 端口 | 说明 |
|---------|------|------|
| edge-input-highlighter | 8080 | 静态文件服务（Nginx） |
| dev | 5173 | 开发服务器（Vite） |

### 健康检查

```bash
# 检查服务状态
curl http://localhost:8080/health
```

## 测试账号

本项目为浏览器扩展，无需登录账号即可使用。

## 题目内容

发一个浏览器Edge插件，该插件需在浏览器侧边栏中提供用户界面。插件界面应包含一个明显的"开始"按钮，当用户点击此按钮时，插件需立即对当前活动标签页的网页内容执行以下操作：1. 扫描并识别页面中所有的输入框元素（包括但不限于<input>、<textarea>等表单元素）；2. 为每个识别到的输入框元素添加醒目的红色边框标识，边框样式建议使用2px solid red以确保清晰可见；3. 确保标识功能不会影响原页面元素的正常交互和布局。插件需兼容最新版Edge浏览器，侧边栏界面设计应简洁直观，标识功能需在不同类型的网页上保持稳定可靠的运行效果。

---

## 项目介绍

Edge Input Highlighter 是一款基于 Vue 3 + Element Plus 开发的 Edge 浏览器侧边栏扩展插件。它能够帮助用户快速识别和标识网页中的所有输入框元素，为前端开发者、测试人员和用户体验设计师提供便捷的表单元素检查工具。

### 核心功能

- 🔍 **智能扫描**：自动识别页面中的 input、textarea、contenteditable 等各类输入元素
- 🎨 **醒目标识**：为识别到的输入框添加 2px 红色边框和发光效果
- 📊 **结果统计**：显示扫描到的输入框数量和详细信息
- 🔄 **一键清除**：快速清除所有标识，恢复页面原始状态
- 💾 **无副作用**：标识功能不影响页面的正常交互和布局

### 技术栈

- **前端框架**：Vue 3 (Composition API)
- **UI组件库**：Element Plus
- **构建工具**：Vite 6
- **开发语言**：TypeScript
- **样式预处理**：SCSS
- **扩展API**：Chrome Extension Manifest V3

### 项目结构

```
edge-input-highlighter/
├── public/                   # 静态资源
│   ├── icons/               # 扩展图标
│   │   ├── icon16.png
│   │   ├── icon32.png
│   │   ├── icon48.png
│   │   ├── icon128.png
│   │   └── icon.svg
│   └── manifest.json        # 扩展配置文件
├── src/
│   ├── components/          # Vue组件
│   │   └── SidePanel/       # 侧边栏面板组件
│   │       └── index.vue
│   ├── scripts/             # 扩展脚本
│   │   ├── background.ts    # 后台服务脚本
│   │   └── content.ts       # 内容脚本
│   ├── styles/              # 样式文件
│   │   ├── main.scss        # 主样式
│   │   └── variables.scss   # SCSS变量
│   ├── types/               # 类型定义
│   │   └── index.ts
│   ├── App.vue              # 根组件
│   └── main.ts              # 入口文件
├── docker/                   # Docker配置
│   └── nginx.conf           # Nginx配置
├── scripts/                  # 构建脚本
│   └── generate-icons.js
├── docker-compose.yml       # Docker Compose配置
├── Dockerfile               # Docker构建文件
├── index.html               # HTML入口
├── package.json             # 项目配置
├── tsconfig.json            # TypeScript配置
├── vite.config.ts           # Vite配置
└── README.md                # 项目文档
```

### 设计规范

#### 视觉设计

- **主题色**：深蓝科技风格（#1a73e8）
- **强调色**：红色用于高亮标识（#ff6b6b）
- **背景**：深色渐变背景，增强视觉层次
- **卡片**：带阴影的卡片式布局，功能区分明确

#### 间距规范

采用 8px 基准的间距系统：
- xs: 4px
- sm: 8px
- md: 16px
- lg: 24px
- xl: 32px

#### 圆角规范

- sm: 6px
- md: 10px
- lg: 14px
- xl: 20px

### 使用说明

1. **安装扩展**：按照上述步骤将扩展加载到 Edge 浏览器
2. **打开侧边栏**：点击浏览器工具栏中的扩展图标
3. **开始扫描**：点击"开始扫描"按钮
4. **查看结果**：查看标识的输入框数量和详细信息
5. **清除标识**：点击"清除标识"按钮恢复页面原状

### 兼容性

- Edge 114+
- Chrome 114+
- 支持 Manifest V3 的 Chromium 内核浏览器

### 开发命令

```bash
# 安装依赖
npm install

# 启动开发服务器
npm run dev

# 构建生产版本
npm run build

# 类型检查
npm run type-check
```

### License

MIT License
