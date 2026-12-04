# 数据源

## 本地数据（`data/`）

| 文件 | 内容 | 谁读它 |
| --- | --- | --- |
| `tft-sets.json` | 英雄、装备、羁绊、海克斯（只有当前赛季） | `game/tft-data.ts` |
| `metatft-zh-names.json` / `metatft-augment-names.json` | 中文名称（含 ID 别名） | `game/names.ts`、`game/metatft-augments.ts` |
| `metatft-augments.raw.json` | 海克斯作者评级快照 | `game/metatft-augments.ts` |
| `current-shop-mechanics.json` | 商店英雄、费用、档位、牌池、ID 别名、各等级概率 | `game/shop-mechanics.ts` |
| `current-non-pool-units.json` | 不占牌池的召唤物 / 道具单位 | `game/shop-mechanics.ts` |
| `battle-unit-policy.json` / `metatft-model/` | 胜率模型、战斗形态与剔除单位 | `decision/battle-model.ts`、`game/battle-model-encoding.ts` |
| `comps.json` | 官网 / Blitz 阵容（S19 起为空表） | `game/comps-data.ts` |
| `metatft-comps.json` | MetaTFT 阵容快照 | `game/metatft-comps.ts` |
| `metatft-early.json` | 前期棋盘聚类（按阶段） | `game/metatft-early.ts` |

这些 JSON 数据在构建期通过 `static import` 编译进 bundle，运行时不需要在线统计接口。部分图片 URL 仍为远程地址；修改 JSON 后需要重新构建。

## 阵容源

`game/comps-sources.ts` 是唯一入口：

```ts
allComps({ set: 19, source: 'metatft', title: 'Meta' })
groupsOf(19)          // 按来源分组统计
sourcesFor(19)        // [{ id:'metatft', count:63 }, …]
byChampionAll(19)     // 英雄 → 阵容反查
```

支持 `official` / `blitz` / `metatft` / `all`，设置项 `compsSource` 决定默认值。

## 换赛季

同一时间只有一个赛季，换赛季就是整体切换 `data/`：

```bash
node scripts/season-sync.mjs                # 赛季取 MetaTFT latest_cluster_id，也可以 --set 19
npx vite build                              # metatft:sync 需要 dist/tftbot-core.js
npm run metatft:sync -- --decision          # 拉全部阵容明细和前期棋盘
node scripts/verify-current-data.mjs        # build:desktop 也会跑
```

`season-sync.mjs` 生成的内容：

- **目录与名称**：`data.metatft.com/lookups/TFTSet<N>_latest_{en_us,zh_cn}.json`。英雄规范 ID 用 `apiName`；`assetNames`、`unitAssetNames` 和同名同费的变身形态（例如蜘蛛伊莉丝、猎豹奈德丽）都写进 `aliases`，归到同一个牌池。中文表缺项时回退英文名，并记在 `metatft-zh-names.json` 的 `meta.untranslated`。
- **牌池**：`shopUnit` 英雄的 `cost`、`shopTier`、`poolCount`。7 费英雄的 `shopTier` 是 5，和 5 费共用档位概率与档位剩余数。
- **商店概率**：CommunityDragon `map22.bin.json` 里当前赛季 `DropRateTables.Shop` 指向的 `TftDropRateTable`；当前赛季还没进 CommunityDragon 时沿用最新赛季的表，并在 `source` 里写明。
- **胜率模型**：`model_lookupsEA_TFTSet<N>.json` 和 `WinRateModelImproved_BoardStrengthEA_TFTSet<N>/`，`manifest.json` 记 SHA-256；`battle-unit-policy.json` 记录 lookups 的 SHA-256、羁绊不同的战斗形态和要从棋盘剔除的未编码召唤物。
- **海克斯评级**：`tft-stat-api/augments_tiers`。
- `comps.json` 清成当前赛季空表（官网 / Blitz 没有新赛季来源）。

## 外部快照怎么更新

```bash
npm run metatft:sync                        # 当前赛季、queue 1100、拉 60 套详情
npm run metatft:sync -- --decision          # 全部阵容明细（桌面卡片的前期过渡用到 earlyOptions）
npm run metatft:sync -- --dry               # 只看不写
npm run metatft:sync -- --details 20        # 少拉些详情（更快）
```

脚本（`scripts/metatft-sync.mjs`）做五件事：

1. `tft-comps-api/latest_cluster_id` 取当前聚类
2. `comp_options` 取阵容骨架（`units_list` / `traits_list` 是 `&` 分隔的 id 串）
3. `comp_details` 逐套取决策项，裁剪后写入快照
4. 用 `metatft-zh-names.json` 把聚类名换成中文
5. `tft-early-comps/comps_overview` 取前期阶段，写入 `metatft-early.json`

### 接口约定

请求头必须带 `User-Agent` + `Referer: https://www.metatft.com/`，否则被拒：

```ts
export const METATFT_HEADERS = {
  'User-Agent': '…',
  Referer: 'https://www.metatft.com/',
  Origin: 'https://www.metatft.com',
  Accept: 'application/json, text/plain, */*',
};
```

### 从 `comp_details` 里取什么

原始响应 26 个字段，快照只留 6 类（体积从 2.1 MB 压到 287 KB）：

| 字段 | 用途 | 裁剪规则 |
| --- | --- | --- |
| `levels` | 升级节奏 `2-5 L5 · 3-2 L6` | 同等级只留最早一步，最多 9 条 |
| `final_levels` | 等级 → 平均名次 | 按等级升序，最多 6 条 |
| `builds` | 装备组合（`buildName` + `unit`） | 按场次降序取 3 |
| `unit_stats` | 单卡星级 / 装备件数 → 名次 | 按场次降序取 5 |
| `positioning` | 站位热区（`cell_25` → 次数） | 每单位 3 格、最多 6 单位 |
| `proComps` | 作者阵容（标题 + 作者 + distance） | 按 distance 升序取 3 |

`early_options` 单独走 `metatft-early.json`：每阶段取胜率前 2。

### 这些字段不可信

- `matchup_winrate` 被归一化成 0.5，`matchup_avg_hp_delta`、`avg_hp` 是存活者口径 → **不参与胜率计算**
- 只用 `final_place_avg` / `final_place_winrate` / `final_place_count`

## Tier 怎么算

外部源的 `avgPlace` 随版本漂移，固定阈值会把九成阵容判成 T0，所以用**同批分位**：

```
排序后按 15% / 35% / 60% / 80% 切成 T0…T4
样本 < 4 套时不切档（避免小样本乱分）
```

实现见 `game/metatft-comps.ts` 的 `assignTiers()`。

## 加一个新数据源

1. 写 `core/<source>.ts`（客户端：超时、重试、缓存、错误类型）
2. 写 `game/<source>-comps.ts`（转换成 `OfficialComp` 形状，`source: '<name>'`）
3. 在 `game/comps-sources.ts` 注册：
   ```ts
   export const SOURCES = [official, blitz, metatft, yours];
   ```
4. 加一个 `scripts/<source>-sync.mjs` 生成快照
5. 补测试：解析、裁剪、`allComps` 合并计数
