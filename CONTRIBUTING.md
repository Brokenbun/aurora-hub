# Contributing

感谢你愿意改进星枢 Aurora Hub。

## 开发流程

1. Fork 仓库并创建分支：`git checkout -b feat/your-change`
2. 安装依赖：`npm ci`
3. 修改代码并运行检查：`npm run check`
4. 涉及界面变化时附截图；涉及 Windows 启动/终端时说明系统版本。
5. 提交 PR，描述改动、验证方式和已知限制。

## 代码约定

- 主进程使用 CommonJS，渲染层保持无框架的 vanilla JavaScript。
- 不提交 `node_modules`、`data`、`release`、日志、截图中的个人路径或任何账号/Token。
- 新增配置项时同步更新 `main/config.js`、`renderer/app.js` 的设置页和 README。
- 终端与子进程必须继续使用显式工作目录和受控环境变量。

## 安全

请不要在 Issue/PR 中粘贴 GsCore/NoneBot 的账号、Cookie、Token、完整配置或包含路径的日志。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。
