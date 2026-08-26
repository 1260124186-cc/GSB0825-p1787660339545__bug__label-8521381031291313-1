# Docker 启动指南

## 问题诊断

如果遇到网络连接问题（无法从 Docker Hub 拉取镜像），请按照以下步骤解决：

## 解决方案

### 方案一：配置 Docker 镜像加速器（推荐）

1. **配置 Docker Desktop 镜像加速器**：
   - 打开 Docker Desktop
   - 进入 Settings → Docker Engine
   - 添加以下配置：
   ```json
   {
     "registry-mirrors": [
       "https://docker.mirrors.ustc.edu.cn",
       "https://hub-mirror.c.163.com",
       "https://mirror.baidubce.com"
     ]
   }
   ```
   - 点击 "Apply & Restart"

2. **或者手动配置**（Linux/Mac）：
   ```bash
   sudo mkdir -p /etc/docker
   sudo tee /etc/docker/daemon.json <<-'EOF'
   {
     "registry-mirrors": [
       "https://docker.mirrors.ustc.edu.cn",
       "https://hub-mirror.c.163.com"
     ]
   }
   EOF
   sudo systemctl daemon-reload
   sudo systemctl restart docker
   ```

### 方案二：手动拉取镜像

```bash
# 使用国内镜像源拉取
docker pull registry.cn-hangzhou.aliyuncs.com/acs/node:20-alpine
docker pull registry.cn-hangzhou.aliyuncs.com/acs/nginx:alpine

# 或者使用官方镜像（如果网络允许）
docker pull node:20-alpine
docker pull nginx:alpine
```

### 方案三：使用本地构建（如果已有 node_modules）

如果项目已经构建完成（`frontend-admin/dist` 目录存在），可以直接使用 Nginx 服务：

```bash
cd frontend-admin
docker run -d \
  --name edge-input-highlighter \
  -p 8080:8080 \
  -v $(pwd)/dist:/usr/share/nginx/html \
  -v $(pwd)/docker/nginx.conf:/etc/nginx/nginx.conf:ro \
  nginx:alpine \
  nginx -g "daemon off;"
```

## 启动命令

配置好镜像源后，执行：

```bash
# 构建并启动（后台运行）
docker compose up --build -d

# 查看日志
docker compose logs -f

# 查看服务状态
docker compose ps

# 停止服务
docker compose down

# 停止并删除卷
docker compose down -v
```

## 验证服务

启动成功后，访问：
- 主页面：http://localhost:8080
- 健康检查：http://localhost:8080/health

## 开发模式

如果需要开发模式（热重载）：

```bash
docker compose --profile dev up dev
```

访问：http://localhost:5173
