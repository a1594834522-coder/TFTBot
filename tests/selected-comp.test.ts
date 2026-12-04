import { it,expect } from 'vitest';
import { resolveSelectedComp } from '../src/game/selected-comp';
import { highlightedCompUnits } from '../src/game/selected-comp';
import { allComps, sourceOfComp } from '../src/game/comps-sources';
import { CURRENT_SET } from '../src/game/current-season';
import { shopOverlayLayout } from '../src/game/shop-overlay-layout';
it('选定当前 MetaTFT 阵容，去重共享形态并拒绝过期键',()=>{
  const c=allComps({set:CURRENT_SET,source:'metatft'})[0];
  const selected=resolveSelectedComp(`${sourceOfComp(c)}:${c.id}`)!;
  expect(selected.name).toBe(c.name);expect(selected.units.length).toBeGreaterThan(0);expect(new Set(selected.units).size).toBe(selected.units.length);
  expect(highlightedCompUnits(selected)).toEqual(selected.units);
  expect(resolveSelectedComp(null)).toBeNull();expect(()=>resolveSelectedComp('metatft:old-season')).toThrow();
});
it('商店高亮沿用原版 16:9 与 4:3 比例',()=>{
  expect(shopOverlayLayout(1920,1080)).toMatchObject({left:'28.9%',width:'52%'});
  expect(shopOverlayLayout(1600,1200)).toMatchObject({left:'16.8%',width:'69%'});
});
