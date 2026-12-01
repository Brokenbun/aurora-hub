# 星枢 Aurora Hub

面向 Windows 的 **GsCore + NoneBot** 桌面控制中枢。它把 GsCore 的启动日志、8765 Web 控制台和 NoneBot 的 ConPTY 终端放进同一个 Electron 应用里。

![星枢总览](docs/screenshot.png)

## 功能

- **GsCore 一键启动**：按 `cd /d <gsuid_core>` + `uv run core` 的真实 cmd 流程启动。
- **启动日志监控**：启动期间在页面显示最近日志，完整输出保留在终端。
- **Web 控制台就绪检测**：先探测 8765 端口，再确认 `http://127.0.0.1:8765/app/` 返回 HTTP，成功后才内嵌 `http://localhost:8765/app/#/home`。
- **NoneBot 运行时**：使用项目 `.venv` 启动，引导脚本写入应用数据目录，不修改 NoneBot 项目。
- **真实 ConPTY 双终端**：支持键盘输入、Ctrl+C、复制、清空、重启和滚动。
- **状态面板**：CPU、内存、运行时长、服务矩阵、自启动、托盘和路径/端口/命令设置。
- **外链隔离**：Web 控制台内的外部链接使用系统浏览器打开，不在应用内新开窗口。

## 环境要求

- Windows 10/11 x64
- Node.js **22.12+**（推荐 22 LTS）
- [GsCore](https://github.com/gsuid-core/gsuid_core) 项目，能够执行 `uv run core`
- [NoneBot2](https://nonebot.dev/) 项目，项目内已有 `.venv\Scripts\python.exe`
- Windows 终端使用 ConPTY，无额外安装

## 快速开始

```powershell
# 在本仓库根目录执行
npm ci
npm start
```

首次打开后进入「设置」：

| 设置 | 示例 |
| --- | --- |
| GsCore 项目目录 | `%USERPROFILE%\gsuid_core` |
| NoneBot 项目目录 | `%USERPROFILE%\awesome-bot` |
| GsCore 控制台 | `http://localhost:8765/app/#/home` |
| GsCore 端口 | `8765` |
| NoneBot 端口 | `8080` |
| GsCore 命令 | `uv run core` |

保存后回到 GsCore 页面点击「启动」。GsCore 加载插件可能需要 **40～90 秒**，页面会持续显示启动日志；HTTP 就绪后会自动进入 Web 控制台。

> **关于 `--no-sandbox`**：默认 `npm start` 使用 Electron 沙箱。极少部分 Windows 账户/策略会在窗口出现前退出，此时才使用兼容命令：
>
> ```powershell
> npm run start:no-sandbox
> ```
>
> 该选项会降低 Chromium 沙箱隔离，仅建议在本机兼容性排查时使用。应用本身仍保持 `contextIsolation: true`、`nodeIntegration: false`。

## 数据目录

开发模式：

```text
%APPDATA%\AuroraHub-Dev\
```

打包后的便携版：

```text
<AuroraHubCore.exe 所在目录>\data\
```

包含 `config.json`、`logs\`、`runtime\nonebot_bootstrap.py`、WebView 会话与缓存。可以用环境变量覆盖：

```powershell
$env:AURORA_USER_DATA = "D:\AuroraHubData"
npm start
```

## 构建便携版

在 Windows 上执行：

```powershell
npm ci
npm run build:portable
```

输出：

```text
release\AuroraHub\
  AuroraHubCore.exe
  启动星枢.bat
  启动星枢（兼容模式）.bat
  诊断启动.bat
  resources\app\
  data\                首次运行生成
```

- `启动星枢.bat`：默认沙箱模式。
- `启动星枢（兼容模式）.bat`：带 `--no-sandbox`，仅在默认启动无窗口时使用。
- `诊断启动.bat`：保留控制台并输出 Electron 错误。

构建产物和 `node_modules`、`data` 都已加入 `.gitignore`，不会进入仓库。

## 项目结构

```text
main/                 Electron 主进程
  main.js             窗口、托盘、生命周期
  config.js           便携配置与路径解析
  terminals.js        ConPTY 终端管理
  services.js         GsCore / NoneBot 状态机
  embedded.js         GsCore WebContentsView
  ipc.js              IPC 接口
  preload.js          contextBridge
  logger.js           主进程日志
renderer/             无框架渲染层
  app.js              页面与终端交互
  index.html
  styles.css
  assets/             图标
  vendor/             内置 xterm.js
py/
  nonebot_bootstrap.py  NoneBot 引导脚本
scripts/
  check.js            语法与仓库卫生检查
  build-portable.ps1  便携版构建
docs/
  screenshot.png
```

## 运行机制

1. 主进程启动后创建无边框窗口和托盘，并加载 `renderer/index.html`。
2. `ServiceManager` 维护 GsCore / NoneBot 状态；终端通过 `node-pty` 的 ConPTY 会话运行。
3. GsCore 启动时生成临时 `.cmd`，内容为：

   ```bat
   cd /d "<gsuid_core>"
   uv run core
   ```

4. 端口监听后请求 `http://127.0.0.1:8765/app/`，任意 HTTP 响应即认为 Web 控制台就绪。
5. `WebContentsView` 嵌入 `http://localhost:8765/app/#/home`；登录态保存在独立 partition。
6. 关闭窗口时根据设置最小化到托盘或退出；退出时按配置结束由应用启动的终端进程树。

## 安全说明

- 渲染进程不启用 Node.js，IPC 通过 `preload.js` 的 `contextBridge` 白名单暴露。
- GsCore WebView 使用独立 session partition；弹窗默认交给系统浏览器。
- 所有服务只监听本机，不对外暴露端口。
- 仓库不包含任何 GsCore / NoneBot 配置、账号、Cookie、Token 或本地数据。
- 默认构建不关闭 Chromium 沙箱；兼容模式会关闭，请自行评估。

## 已知限制

- 仅支持 Windows；ConPTY 依赖 Windows 10 1809+。
- GsCore 首次登录需要手动完成，会话随后保存在本地。
- 已经在外部启动的 GsCore/NoneBot 无法挂载其终端；应用只能管理自己启动的进程树。
- 外部 GsCore 占用 8765 时，应用会识别为“外部运行”，不会重复启动。
- 状态轮询会定期请求 `/app/`，因此 GsCore 访问日志中会出现 `GET /app/ 200`；这是健康检查，不是外部流量。
- 没有代码签名，Windows SmartScreen 可能提示未知发布者。

## 开发检查

```powershell
npm run check
```

会检查 JavaScript 语法、`package.json` / `package-lock.json` 合法性，以及源码中是否残留个人路径或已移除模块的引用。

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。提交前请运行：

```powershell
npm ci
npm run check
```

## AI 辅助

本项目的架构设计、Electron/ConPTY 实现、界面样式、文档编写与问题排查，大量运用了 **DeepSeek 系列 AI 模型**（包括 DeepSeek Harness 中的编码代理）辅助完成。AI 生成的代码和文档均经过实际运行、测试与人工审查；仍可能存在遗漏或错误，使用前请自行评估。

## 许可证

[MIT](LICENSE)

第三方依赖的许可证见各自 npm 包及 `renderer/vendor/` 中的 xterm.js。
