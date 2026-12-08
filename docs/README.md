# 项目文档

日常启动和局内快捷键见[仓库首页](../README.md)。下面的命令从仓库根目录执行。

## 开发与打包

| 内容 | 入口 |
| --- | --- |
| 桌面版架构、IPC 和测试约定 | [开发指南](../CLAUDE.md) |
| 当前赛季的数据与更新流程 | [数据源](DATA-SOURCES.md) |
| 构建与类型检查 | `npm run build:desktop`、`npm run typecheck` |
| Windows x64 便携包 | `npm run pack:desktop`，运行产物目录里的 `TFTBot.exe` |
| 原生协议与局内浮窗冒烟 | `npm run test:recognition:native -- --live-hud-smoke --headless` |
| 版本历史 | [发布记录](releases/) |

手动准备开发环境可运行 `npm ci`。

## 研究与历史

| 内容 | 入口 |
| --- | --- |
| 采集、记牌、胜率与历史设计 | [研究资料](research/) |
| 开发记录模式 | [开发记录说明](research/DEVELOPMENT-LOGGING.md) |
| 日志审计、MetaTFT 探测与回放脚本 | [研究工具](research/tools/)、[诊断与回放](research/LIVE-DIAGNOSTICS.md) |
| 已暂停的智能定阵与过渡方案 | [源码归档](archive/decision-assist/README.md) |
| 旧版宿主扩展 | [开发说明](legacy/README.md)、[快速上手](legacy/QUICKSTART.md) |

历史研究和发布记录中的部分审计命令对应当时的版本。智能建议归档列出了可用于复现的提交。
