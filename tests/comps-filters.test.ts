import { describe, expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import CompsPanel from '../src/ui/CompsPanel.vue';
import { allComps } from '../src/game/comps-sources';
import { CURRENT_SET } from '../src/game/current-season';

const comps = allComps({ set: CURRENT_SET });

describe('CompsPanel 交互芯片', () => {
  it('只渲染 6 个 Tier 芯片，没有数据源芯片', async () => {
    const html = await renderToString(createSSRApp({ render: () => h(CompsPanel, { comps }) }));
    expect(html).not.toContain('data-filter-source');
    const tiers = [...html.matchAll(/data-filter-tier="([^"]+)"/g)].map((m) => m[1]);
    expect(tiers).toEqual(['all', '0', '1', '2', '3', '4']);
    expect(html).toContain('data-section="filters"');
  });

  it('初始 Tier 高亮来自 props，列表只剩该 Tier', async () => {
    const html = await renderToString(createSSRApp({ render: () => h(CompsPanel, { comps, tier: 1, limit: 100 }) }));
    expect(html).toMatch(/data-filter-tier="1"[^>]*class="[^"]*active|class="[^"]*active[^"]*"[^>]*data-filter-tier="1"/);
    const rows = [...html.matchAll(/data-comp-id="([^"]+)" data-tier="([^"]*)"/g)];
    expect(rows.length).toBe(comps.filter((c) => c.tier === 1).length);
    expect(rows.every(([, , tier]) => tier === '1')).toBe(true);
  });

  it('无数据时芯片仍在（可点回去）', async () => {
    const html = await renderToString(createSSRApp({ render: () => h(CompsPanel, { comps: [] }) }));
    expect(html).toContain('data-filter-tier="all"');
    expect(html).toContain('没有匹配的阵容');
  });
});
