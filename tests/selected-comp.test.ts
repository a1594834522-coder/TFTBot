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
it('未校准的宽高比保留原有商店位置',()=>{
  expect(shopOverlayLayout(1920,1200)).toMatchObject({left:'22.1%',width:'57.8%'});
  expect(shopOverlayLayout(1600,1200)).toMatchObject({left:'16.8%',width:'69%'});
});

it.each([[2560, 1440], [1920, 1080], [1280, 720], [1366, 768], [3840, 2160]])(
  '普通八人局 %i×%i 的五格高亮与录像边缘误差在一个像素内', (width, height) => {
    const layout = shopOverlayLayout(width, height);
    const scale = height / 1440;
    const left = parseFloat(layout.left) * width / 100;
    const span = parseFloat(layout.width) * width / 100;
    const gap = parseFloat(layout.columnGap!) * span / 100;
    const card = (span - 4 * gap) / 5;
    const bottom = height * (1 - parseFloat(layout.bottom) / 100);
    expect(bottom).toBeCloseTo(1435 * scale);
    expect(bottom - height * parseFloat(layout.height) / 100).toBeCloseTo(1235 * scale);
    [729, 998, 1268, 1537, 1806].forEach((x, i) => {
      const edge = left + i * (card + gap);
      const expected = width / 2 + (x - 1280) * scale;
      expect(Math.abs(edge - expected)).toBeLessThan(1);
      expect(Math.abs(edge + card - (expected + 260 * scale))).toBeLessThan(1);
    });
  },
);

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
