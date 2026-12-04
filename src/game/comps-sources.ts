/**
 * 阵容查询入口。阵容只来自 MetaTFT 快照（metatft-comps.json，由 `npm run metatft:sync` 生成）。
 *
 * 设计：只做「读取 + 过滤」，不做网络请求 —— 运行时永远离线可用；
 *       在线拉取在 scripts/metatft-sync.mjs 里，产物是普通 JSON。
 */
import rawMetatft from '../../data/metatft-comps.json';
import type { OfficialComp } from './comps-data';
import type { MetatftComp, MetatftCompsFile } from './metatft-comps';

export interface CompsQuery {
  set: number;
  title?: string;
  limit?: number;
}

const METATFT = rawMetatft as unknown as MetatftCompsFile;

/** 选中阵容的持久化键（保持 `metatft:<id>` 格式，已保存的选择不失效） */
export const compKey = (comp: OfficialComp): string => `metatft:${comp.id}`;

/** 当前赛季的 MetaTFT 阵容 */
export function metatftComps(set: number): MetatftComp[] {
  const list = METATFT.sets?.[String(set)];
  return Array.isArray(list) ? (list as MetatftComp[]) : [];
}

export function metatftMeta() {
  return METATFT.meta ?? {};
}

/** 统一查询（UI/getComps 的入口）；title 按名称片段过滤 */
export function allComps(query: CompsQuery): OfficialComp[] {
  const { set, title, limit } = query;
  let list: OfficialComp[] = metatftComps(set);
  const t = title?.trim();
  if (t && t !== 'MetaTFT') list = list.filter((c) => c.name.includes(t));
  return typeof limit === 'number' && limit > 0 ? list.slice(0, limit) : list;
}

/** 按英雄反查 */
export function byChampionAll(set: number, characterId: string): OfficialComp[] {
  return allComps({ set })
    .filter((c) => c.units.some((u) => u.character_id === characterId))
    .sort((a, b) => (a.tier ?? 99) - (b.tier ?? 99));
}
