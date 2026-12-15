import { it,expect } from 'vitest';
import { resolveSelectedComp } from '../src/game/selected-comp';
import { highlightedCompUnits } from '../src/game/selected-comp';
import { allComps, compKey } from '../src/game/comps-sources';
import { CURRENT_SET } from '../src/game/current-season';
import { shopOverlayLayout } from '../src/game/shop-overlay-layout';
it('选定当前 MetaTFT 阵容，去重共享形态并拒绝过期键',()=>{
  const c=allComps({set:CURRENT_SET})[0];
  const selected=resolveSelectedComp(compKey(c))!;
  expect(selected.name).toBe(c.name);expect(selected.units.length).toBeGreaterThan(0);expect(new Set(selected.units).size).toBe(selected.units.length);
  expect(highlightedCompUnits(selected)).toEqual(selected.units);
  expect(resolveSelectedComp(null)).toBeNull();expect(()=>resolveSelectedComp('metatft:old-season')).toThrow();
});
it('商店高亮沿用原版 16:9 与 4:3 比例',()=>{
  expect(shopOverlayLayout(1920,1080)).toMatchObject({left:'28.9%',width:'52%'});
  expect(shopOverlayLayout(1600,1200)).toMatchObject({left:'16.8%',width:'69%'});
});

it.each([1, .75, .5])('发条鸟商店五个高亮框按实测卡位缩放 %s', scale => {
  const width = 2560 * scale, height = 1440 * scale;
  const layout = shopOverlayLayout(width, height, true);
  const left = parseFloat(layout.left) * width / 100;
  const span = parseFloat(layout.width) * width / 100;
  const gap = parseFloat(layout.columnGap!) * span / 100;
  const card = (span - 4 * gap) / 5;
  expect(card).toBeCloseTo(260 * scale);
  [592, 861, 1130, 1399, 1668].forEach((x, i) => {
    expect(left + i * (card + gap)).toBeCloseTo(x * scale);
  });
  expect(parseFloat(layout.bottom) * height / 100).toBeCloseTo(5 * scale);
  expect(parseFloat(layout.height) * height / 100).toBeCloseTo(200 * scale);
});
