import { describe, expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import CompsPanel from '../src/ui/CompsPanel.vue';
import { allComps } from '../src/game/comps-sources';
import { CURRENT_SET } from '../src/game/current-season';
import type { OfficialComp } from '../src/game/comps-data';

// S19 只有 MetaTFT 阵容；官网 / Blitz 的 id 形态用小样本补上。
const metatft = allComps({ set: CURRENT_SET });
const official: OfficialComp[] = [
  { id: 101, name: '护卫 艾希', tier: 1, units: [{ character_id: 'DA_Ashe19', position: 3 }, { character_id: 'DA_Nasus19', position: 10 }], synergy: [{ trait_id: 'DA_Bodyguard19', count: 2 }], play_tags: ['速8'], early_units: [{ character_id: 'DA_Taric19' }] },
];
const blitz: OfficialComp[] = [
  { id: 'trait:DA_Jazz19,unit:DA_Galio19', name: '爵士乐 加里奥', tier: 2, units: [{ character_id: 'DA_Galio19' }], synergy: [{ trait_id: 'DA_Jazz19', count: 3 }] },
];
const set16 = [...metatft, ...official, ...blitz];
const byId = (id: string) => set16.find((c) => String(c.id) === id);

async function render(props: InstanceType<typeof CompsPanel>['$props']) {
  return renderToString(createSSRApp({ render: () => h(CompsPanel, props) }));
}

describe('CompsPanel（阵容列表 + 详情）', () => {
  it('列表渲染 + 计数 + 自动选中第一条', async () => {
    const html = await render({ comps: set16, limit: 10 });
    const rows = [...html.matchAll(/data-comp-id="([^"]+)"/g)].map((m) => m[1]);
    expect(rows.length).toBe(10);
    expect(html).toContain('data-comps="10"');
    // 自动选中第一条并显示详情
    expect(html).toMatch(new RegExp(`data-selected="${rows[0]}"`));
    expect(html).toMatch(new RegExp(`data-detail="${rows[0]}"`));
  });

  it('详情里有小棋盘、羁绊、标签或过渡', async () => {
    const html = await render({ comps: set16, selectedId: official[0].id });
    expect(html).toContain('data-section="synergy"');
    expect(html).toContain('data-slot="'); // 棋盘格
    expect(html).toMatch(/data-trait-id="[^"]+" data-count="\d+"/);
    // 官网阵容大多有 play_tags 或 early_units
    expect(/data-section="(tags|early)"/.test(html)).toBe(true);
  });

  it('Tier 过滤生效', async () => {
    const html = await render({ comps: set16, tier: 1, limit: 50 });
    const rows = [...html.matchAll(/data-comp-id="([^"]+)" data-tier="([^"]*)"/g)];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(([, , tier]) => tier === '1')).toBe(true);
  });

  it('分组过滤：官网 vs blitz（id 形态不同）', async () => {
    const officialHtml = await render({ comps: set16, group: '官网阵容', limit: 100 });
    const ids = [...officialHtml.matchAll(/data-comp-id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBe(metatft.length + official.length);
    expect(ids).toContain('101');
    expect(ids.every((id) => !id.startsWith('trait:'))).toBe(true);

    const blitzHtml = await render({ comps: set16, group: 'blitz', limit: 100 });
    const blitzIds = [...blitzHtml.matchAll(/data-comp-id="([^"]+)"/g)].map((m) => m[1]);
    expect(blitzIds.length).toBe(blitz.length);
    expect(blitzIds.every((id) => id.startsWith('trait:'))).toBe(true);
  });

  it('英雄搜索：按中文名/id 命中', async () => {
    const hitsById = await render({ comps: set16, search: 'DA_Ashe19', limit: 100 });
    const ids = [...hitsById.matchAll(/data-comp-id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(1);
    // 每条命中都应真的含该英雄（用数据集反查）
    for (const id of ids) expect(byId(id)!.units.some((u) => u.character_id === 'DA_Ashe19')).toBe(true);

    const byName = await render({ comps: set16, search: '艾希', limit: 100 });
    expect([...byName.matchAll(/data-comp-id="([^"]+)"/g)].map((m) => m[1])).toEqual(ids);
  });

  it('搜索无结果 / 空数据给空态', async () => {
    const none = await render({ comps: set16, search: 'zzz-not-exist' });
    expect(none).toContain('没有匹配的阵容');
    expect(none).toContain('data-comps="0"');
    const empty = await render({ comps: [] });
    expect(empty).toContain('没有匹配的阵容');
  });

  it('selectedId 受控：指定哪条就显示哪条', async () => {
    const target = metatft[metatft.length - 1];
    const html = await render({ comps: set16, selectedId: target.id });
    expect(html).toContain(`data-selected="${target.id}"`);
    expect(html).toContain(`data-detail="${target.id}"`);
  });
});
