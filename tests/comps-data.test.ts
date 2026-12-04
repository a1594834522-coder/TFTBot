import { describe, expect, it } from 'vitest';
import { buildCompsDataset, comps, rawComps, type RawComps } from '../src/game/comps-data';
import { dataset } from '../src/game/tft-data';
import { CURRENT_SET } from '../src/game/current-season';

// S19 没有官网 / Blitz 阵容来源：内嵌表只保留当前赛季的空表，行为用小样本验证。
const sample: RawComps = {
  sets: {
    [CURRENT_SET]: [
      { title: '官网阵容', type: 'tencent', comps: [
        { id: 101, name: '护卫 艾希', tier: 2, units: [{ character_id: 'DA_Ashe19' }, { character_id: 'DA_Nasus19' }], synergy: [{ trait_id: 'DA_Bodyguard19', count: 2 }] },
        { id: 102, name: '爵士乐 加里奥', tier: 1, units: [{ character_id: 'DA_Galio19' }, { character_id: 'DA_Ashe19' }], synergy: [] },
      ] },
      { title: 'blitz', type: 'blitz', comps: [
        { id: 'trait:DA_Jazz19,unit:DA_Galio19', name: '爵士乐', units: [{ character_id: 'DA_Galio19' }, { character_id: 'DA_19_Ahri' }], synergy: [] },
      ] },
    ],
  },
};

describe('官方阵容数据（从 background 抽取）', () => {
  it('仅包含最新赛季；S19 官网和 Blitz 没有来源，保持空表', () => {
    expect(comps.supportSets).toEqual([CURRENT_SET]);
    expect(comps.groups(CURRENT_SET)).toEqual([]);
    expect(comps.comps(CURRENT_SET)).toEqual([]);
  });

  it('分组与数量按标题过滤', () => {
    const d = buildCompsDataset(sample);
    expect(d.groups(CURRENT_SET).map((g) => g.title)).toEqual(['官网阵容', 'blitz']);
    expect(d.comps(CURRENT_SET).length).toBe(3);
    expect(d.comps(CURRENT_SET, '官网阵容').length).toBe(2);
    expect(d.comps(CURRENT_SET, 'blitz').length).toBe(1);
    expect(d.comps(99)).toEqual([]);
  });

  it('阵容结构完整（units / synergy / name）', () => {
    const comp = buildCompsDataset(sample).comps(CURRENT_SET, '官网阵容')[0];
    expect(comp.name).toBeTruthy();
    expect(comp.units.length).toBeGreaterThan(0);
    expect(comp.units.every((u) => u.character_id && dataset.characterById(u.character_id))).toBe(true);
    expect(Array.isArray(comp.synergy)).toBe(true);
  });

  it('按 id 查（数字 id 与 blitz 字符串 id 都能查到）', () => {
    const d = buildCompsDataset(sample);
    const official = d.comps(CURRENT_SET, '官网阵容')[0];
    expect(d.comp(CURRENT_SET, official.id)?.name).toBe(official.name);
    expect(d.comp(CURRENT_SET, '101')?.name).toBe(official.name);
    const blitz = d.comps(CURRENT_SET, 'blitz')[0];
    expect(d.comp(CURRENT_SET, String(blitz.id))?.name).toBe(blitz.name);
    expect(d.comp(CURRENT_SET, 'nope')).toBeUndefined();
  });

  it('按英雄反查阵容，并按 tier 升序', () => {
    const d = buildCompsDataset(sample);
    const rows = d.byChampion(CURRENT_SET, 'DA_Ashe19');
    expect(rows.map((c) => c.id)).toEqual([102, 101]);
    expect(rows.every((c) => c.units.some((u) => u.character_id === 'DA_Ashe19'))).toBe(true);
    expect(d.byChampion(CURRENT_SET, 'DA_Galio19').map((c) => c.id)).toEqual([102, 'trait:DA_Jazz19,unit:DA_Galio19']);
    expect(d.byChampion(CURRENT_SET, 'NOT_A_CHAMP')).toEqual([]);
  });

  it('平均费用：用英雄数据算，缺失返回 0', () => {
    const d = buildCompsDataset(sample);
    const comp = d.comps(CURRENT_SET, '官网阵容')[0];
    // 艾希 2 费 + 内瑟斯 2 费
    expect(d.costOf(CURRENT_SET, comp, (id) => dataset.characterById(id)?.cost)).toBe(2);
    const zero = d.costOf(CURRENT_SET, { id: 'x', name: 'x', units: [{ character_id: 'nope' }] }, (id) => dataset.characterById(id)?.cost);
    expect(zero).toBe(0);
  });

  it('buildCompsDataset 可注入小样本', () => {
    const tiny = buildCompsDataset({ sets: { 9: [{ title: '官网阵容', comps: [{ id: 1, name: 'T', units: [{ character_id: 'X' }] }] }] } });
    expect(tiny.supportSets).toEqual([9]);
    expect(tiny.comps(9).length).toBe(1);
    expect(tiny.byChampion(9, 'X').length).toBe(1);
    expect(rawComps.sets).toBeTruthy();
  });
});
