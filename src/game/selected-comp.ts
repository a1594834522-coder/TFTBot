import { allComps, sourceOfComp } from './comps-sources';
import { CURRENT_SET } from './current-season';
import { normalizeShopHero } from './shop-mechanics';
export interface SelectedComp { key: string; name: string; units: string[]; highlightedUnits?:string[] }
export const highlightedCompUnits=(comp:SelectedComp|null):string[]=>comp?.highlightedUnits??comp?.units??[];
const normalizeUnits=(ids:string[])=>[...new Set(ids.map(normalizeShopHero))];
export function resolveSelectedComp(key: string | null): SelectedComp | null {
  if (key === null || !key) return null;
  const c = allComps({set:CURRENT_SET}).find(c=>`${sourceOfComp(c)}:${c.id}`===key);
  if (!c) throw new Error('当前赛季没有此阵容');
  const units=normalizeUnits(c.units.map(u=>u.character_id));
  return {key,name:c.name,units,highlightedUnits:units};
}
