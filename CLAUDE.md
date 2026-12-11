# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概况

TFTBot 是 TypeScript + Vue 3 写的 Windows 云顶之弈（TFT）桌面助手，Electron 独立运行。阵容、海克斯评级和胜率模型都来自 MetaTFT（官网 / Blitz 阵容已删除），只支持最新赛季（当前 S19，同一时间只保留一个赛季），所有显示名称用中文。仓库里有两代代码：

- **当前产品：独立局内版**，代码在 `src/desktop/`、`src/recognition/`、`src/decision/`、`src/game/`。运行 `启动TFTBot.cmd` 启动，用 `npm run build:desktop` 单独构建。
- **旧版：宿主扩展版**，代码在 `src/core/`、`src/app/`、`src/boot/`、`src/windows/`、`src/ui/`，用 `npm run build`（core/ui/boot 三个 chunk）和 `demo*` 构建。旧版文档在 `docs/legacy/`。`src/game/` 和 `src/core/` 的一部分（`events.ts`、`metatft.ts`）两代共用。

## 常用命令

```bash
npm ci                    # 安装依赖（用 lock 文件）
npm test                  # vitest 全部测试（tests/**/*.test.ts）
npx vitest run tests/cardTracker.test.ts        # 单个文件
npx vitest run tests/cardTracker.test.ts -t "池子耗尽边界"   # 按 describe/it 名称过滤
npm run typecheck         # vue-tsc --noEmit
npm run build:desktop     # 先校验数据，再构建 renderer（vite）和主进程/worker（esbuild）
npm start                 # 调用 Windows 启动脚本
npm run test:desktop      # 真实 Electron 窗口冒烟（--smoke），需要先 build:desktop
npm run test:combat:worker               # 战斗模型 worker 冒烟，需要先 build:desktop
npm run test:recognition:native          # 原生采集链路，需要本机 E:/amumu
npm run pack:desktop      # 打便携包到 desktop-release/staging-*，仅 Windows x64
node scripts/season-sync.mjs  # 换赛季：整体重建 data/（目录、名称、牌池、模型）
npm run metatft:sync      # 更新 MetaTFT 阵容 / 前期快照（需先 npx vite build），见 docs/DATA-SOURCES.md
```

`docs/research/tools/` 包含开发记录、日志审计和回放工具。

## 桌面版架构

### 进程模型（`src/desktop/main.ts`）

状态由主进程持有，重计算都放在 Electron `utilityProcess` 子进程里，不阻塞 UI 和采集：

- **原生采集**：`native-reader.ts` 负责 fork `native-reader-worker`（订阅原版 GEP 原生事件）和 `scoreboard-worker`（全场持牌）。事件交给 `src/recognition/original-events.ts` 的 reducer 处理，产出 `ReaderStatus`（定义在 `src/recognition/status.ts`）。
- **计算进程**：`battle-service.ts` 负责 fork `battle-worker`。调度方式是“只算最新状态”：旧请求的结果按 id 和 key 丢弃，进程崩溃时退避重启。worker 里加载 `data/metatft-model`（MetaTFT 的 tfjs 胜率模型），只做单场胜率预测。
- **对手头像**：`leaderboard-service.ts` 检查游戏前台窗口并裁取右侧名单，`leaderboard-reader.ps1` 调用本机 Windows OCR，`leaderboard.ts` 用玩家名单确认身份并跟踪头像位置。
- 主进程自动连接采集，将全场持牌和逐对手预测推给局内浮窗。仅前台游戏中的存活玩家显示角标。

### 窗口和渲染

所有窗口共用一个 Vue renderer bundle（`src/desktop/index.html` → `renderer.ts`），靠 URL hash 决定挂载哪个组件：

| 窗口 | URL | 组件 |
| --- | --- | --- |
| 局内记牌器（Ctrl+Alt+T 展开，Ctrl+Shift+F8 控制显示） | `#live-tracker` | `LiveTrackerApp.vue` |
| 贴合游戏窗口的对手胜率和海克斯评级 | `#live-battle` | `LiveBattleApp.vue` |
| 旧版冒烟测试窗口 | `tftbot://app/index.html`、`#overlay`、`#augment-overlay` | `DesktopApp.vue`、`OverlayApp.vue`、`AugmentOverlayApp.vue` |

`#overlay-design` 是浮窗设计预览页。页面通过自定义协议 `tftbot://app/` 加载，权限请求一律拒绝。

### IPC 契约

渲染进程只能通过 `window.tftDesktop` 调主进程。新增或修改一个 IPC 通道，要同时改三处：

1. `src/desktop/bridge.ts`：接口类型
2. `src/desktop/preload.ts`：`ipcRenderer.invoke/on` 实现
3. `src/desktop/main.ts`：`ipcMain.handle('desktop:*')`

每个 handler 开头必须调用 `trusted(event)`，并在主进程里校验参数（类型、长度、是否在数据集中）。主进程推送事件的通道有 `desktop:reader:update`、`desktop:battle:update`、`desktop:comp:update`、`desktop:overlay:state`。

### 模块分层

- `src/recognition/`：原生协议解析和状态归约（商店、海克斯、棋盘、全场持牌）。
- `src/game/`：赛季数据访问（`tft-data.ts`、`metatft-*.ts`、`names.ts`）、选中阵容、记牌器（`cardTracker.ts`，按商店档位算牌池，7 费英雄占 5 费档位）、刷牌概率（`roll-odds.ts`）、战斗编码，主进程和 renderer 都会用。
- `src/decision/`：`battle-model.ts` / `cached-battle-model.ts`（加载 tfjs 模型并缓存推理），只在 battle-worker 中运行。
- `src/desktop/*.vue`：面板组件。旧版的无状态组件在 `src/ui/`。

## 产品边界（改动前必须了解）

- **智能建议已移除。** 2026-10-21 暂停，2026-12-04 从代码树删除：阵容推荐、早期留牌、自动过渡、`direction-*`、`strategic-*`、`search-holds` 等。恢复点见 `docs/archive/decision-assist/README.md`。**没有重新讨论之前，不要恢复任何跨阵容的自动决策。**
- 局内版启动后驻留托盘。记牌器支持按费用查牌和置顶单个棋子，胜率按对手头像显示。
- 程序不执行任何游戏操作（买牌、刷新、装备、摆位）。
- 发布说明和文档要把“工程验证”和“实战/排位收益”分开写，不能宣称能上分。

## 数据（`data/`）

- JSON 在构建时通过 `import` 编译进 bundle。局内海克斯评级在启动时及之后每小时尝试后台刷新，离线回退到已有的当前赛季快照。改了内置 JSON 需要重新构建。
- 换赛季只需要“切一下”：`node scripts/season-sync.mjs` 从 MetaTFT 定义表、中文表、模型和 CommunityDragon 商店掉率表重建 `tft-sets`、名称表、`current-shop-mechanics`（牌池、档位、ID 别名）、`current-non-pool-units`、`battle-unit-policy`、`metatft-model/*`；然后 `npx vite build && npm run metatft:sync -- --decision` 拉阵容和前期棋盘。不要写赛季判断或兼容旧赛季的代码。
- `build:desktop` 会先跑 `scripts/verify-current-data.mjs`：只允许当前赛季、显示名称不能缺失或是原始 ID、阵容引用的英雄和装备必须存在、各文件赛季一致。`battle-model.ts` 还会校验 `battle-unit-policy.json` 里记录的 lookups SHA-256，所以模型文件和策略文件要一起由 `season-sync` 生成。
- 英雄规范 ID 用 MetaTFT `apiName`（`DA_` 开头时），原生事件里的其它写法（`assetNames`、`TFT19_*` 形态）通过 `current-shop-mechanics.json` 的 `aliases` 归一。
- `CURRENT_SET`（`src/game/current-season.ts`）取数据里最大的赛季号。

## 运行环境

- 原生采集依赖 Amumu 原版组件（`resources/win64/*`、`resources/apps/amumu.bin`）。查找顺序见 `src/desktop/amumu-locator.ts`：环境变量 `TFTBOT_AMUMU_RESOURCES` → 安装包自带的 `resources/amumu` → 上次使用的目录 → 注册表和常见安装位置（含开发机的 `E:/amumu`）。git 仓库不包含这些二进制：安装包里的内核由 `scripts/make-amumu-bundle.ps1` 在 Windows 上生成 zip，放在私有存储，CI 用 `AMUMU_BUNDLE_URL` / `AMUMU_BUNDLE_SHA256`（可选 `AMUMU_BUNDLE_TOKEN`）这几个 Secret 下载，经 `TFTBOT_AMUMU_BUNDLE` 打进包；推 tag 发版时必须带内核。打包和原生测试只能在 Windows x64 上跑（本地或 `.github/workflows/windows-package.yml`）。macOS 上可以跑 vitest、typecheck 和构建。
- 主进程启动参数：`--dev-monitor`（开发记录版，详细日志）；`--smoke`、`--headless`、`--live-hud-smoke`、`--native-smoke`、`--provider-smoke`（冒烟测试）。
- 开发记录版：`docs/research/tools/start-development.ps1` 先构建，再关掉本项目的旧实例，然后以 `--dev-monitor` 启动。日志写到 `dist/live-monitor/dev-<时间>/`。启动与分析命令见 `docs/research/DEVELOPMENT-LOGGING.md`。
- 相关环境变量：`TFTBOT_MONITOR_DIR`、`TFTBOT_SMOKE_DIR`、`TFTBOT_SMOKE_EXE`（对打包后的 exe 跑冒烟）、`TFTBOT_TEST_CHANNEL`。

## 测试

- vitest 运行在 node 环境，`.vue` 默认按 SSR 编译。只有 `boot-integration.test.ts` 和 `current-season.test.ts` 走 web transform（配置在 `vite.config.ts` 的 `testTransformMode`）。新增需要客户端渲染的测试，要加到这个列表里。
- `tests/helpers/renderer.ts` 是一个内存版 Vue 自定义渲染器，不需要 DOM 就能测组件的交互和生命周期。`tests/helpers/fakeCube.ts` 模拟旧版宿主平台。
- 涉及子进程、Electron 窗口或原生协议的改动，单元测试覆盖不到，要再跑对应的 `scripts/test-*.mjs` 或 `test:desktop`。

## 约定

- 路径别名 `@/*` → `src/*`。
- 代码风格紧凑，不少文件几乎不留空格和换行。改动时沿用所在文件的风格。桌面版代码（`desktop/`、`decision/`、`recognition/`）的注释用英文，旧版代码多用中文注释。界面文字和面向用户的错误信息一律用中文。
- 提交信息用 Conventional Commits 前缀（`feat:` / `fix:` / `perf:` / `docs:` / `style:`），描述用英文。
- 发版时一起改：`package.json` 和 `package-lock.json` 的版本号、新增 `docs/releases/RELEASE-x.y.z.md`，有需要时再补对应的专题文档。
- `docs/research/DECISION-WORK-LOG.md` 是内部记录，已在 gitignore 中，不要提交。`dist/`、`desktop-release/` 是构建产物。
