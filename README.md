# SyncPlay · 本地视频多端同步播放器

基于 Node.js (`Express` + `ws`) 与原生 Web Crypto / WebSocket 构建的本地视频多端同步播放器。视频仅在本地播放（零上传），支持多用户房间实时同步播放状态与 SHA-256 Hash 文件一致性校验。

## 功能特性

- **本地播放（零流量上传）**：通过浏览器 `URL.createObjectURL` 直接播放本地视频，支持拖拽与文件选择。
- **分块 SHA-256 Hash 校验**：8 MB 分块计算文件指纹（支持超大视频与非 HTTPS 局域网环境的纯 JS SHA-256 回退），自动比对房间参考视频并标注成员校验状态（一致 / 不一致 / 未加载）。
- **多端实时同步**：播放、暂停、进度跳转（Seek）、倍速切换（0.5x–2x）通过 WebSocket 实时广播，结合 `ping/pong` 时钟校准补偿网络延迟。
- **现代简约米黄界面**：暖米色调设计，支持一键复制房间邀请链接（兼容 HTTP 局域网剪贴板回退）。
- **独立 TOML 配置与可移植打包**：启动时自动读取同级目录 `config.toml`，支持通过 Node.js SEA 打包为单文件可执行程序，双击自动弹出 CLI 窗口并在关闭时停止服务。

## 快速开始

### 开发模式运行
```bash
npm install
npm start
```

### 运行测试
```bash
npm test
```

### 打包可移植可执行文件（需要支持 SEA 的 Node.js 24+）
```bash
npm run build
```
打包产物位于 `dist/syncplay` 与 `dist/config.toml`。

## 配置说明 (`config.toml`)
```toml
[server]
host = "0.0.0.0"
port = 33000

[room]
max_clients_per_room = 0
```
