# Security Policy

## 支持范围

星枢 Aurora Hub 是一个本地 Windows 桌面应用，不提供公网服务。当前维护 1.x 版本。

## 报告安全问题

请使用 GitHub 仓库的 **Security → Report a vulnerability**（私有安全公告）报告，不要公开提交 Issue。

报告中请包含：

- 受影响版本
- 复现步骤
- 影响范围
- 如涉及依赖漏洞，附 `npm audit` 结果

请勿在报告中附带真实账号、Cookie、Token 或完整的本地配置。

## 设计边界

- GsCore WebView 使用独立 session partition，并禁用 Node.js 集成。
- 渲染进程只能调用 `preload.js` 暴露的白名单 IPC。
- 默认构建启用 Chromium 沙箱；`--no-sandbox` 仅作为兼容选项，会降低隔离强度。
- 应用不会上传本地数据，也不包含远程遥测。
