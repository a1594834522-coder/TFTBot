import type { ReaderStatus } from '../recognition/status';
import { analyzePool, type ShopTier } from './cardTracker';
import { currentPool, normalizeShopHero, shopCatalog, tierOdds } from './shop-mechanics';
import { estimateRoll } from './roll-odds';
import { dataset } from './tft-data';
import {freshReader,shopAvailability} from './shop-availability';
import { aggregateChampions } from './roster';
const SHOP_IDS=new Set(shopCatalog.map(h=>h.character_id));
export function overlayModel(status:ReaderStatus|null,now=Date.now()) {
  const snapshot=status?.tracker?.snapshot;
  const alive=snapshot?.players.filter(p=>p.health>0)??[];
  const fresh=freshReader(status,now);
  const holdings=status?.cards.poolHoldings;
  const poolReady=!!holdings && fresh && now>=holdings.at && now-holdings.at<=12000 &&
    holdings.units.every(c=>SHOP_IDS.has(normalizeShopHero(c.name)));
  const complete=poolReady || !!alive.length && fresh && alive.every(p=>p.placements!==undefined && p.coverage!=='partial' && p.champions.every(c=>SHOP_IDS.has(normalizeShopHero(c.name))));
  const owned=poolReady
    ? Object.fromEntries(aggregateChampions(holdings!.units.map(c=>({name:c.name,level:c.level}))).map(c=>[c.name,c.copies]))
    : snapshot?.ownedByName??{};
  const pool=analyzePool(owned,shopCatalog,{pool:currentPool,normalizeName:normalizeShopHero});
  const level=Number.isInteger(status?.cards.level)&&status!.cards.level!>=1&&status!.cards.level!<=11?status!.cards.level:null;
  return {complete,fresh,level,pool,card(id:string){
    const canonical=normalizeShopHero(id),hero=dataset.characterById(canonical);
    const row=pool.find(r=>r.champion===canonical);
    const availability=shopAvailability(status,canonical,now),ready=complete&&!!level&&!!row?.tier;
    const request=ready?{tierProbability:tierOdds(level!,row!.tier as ShopTier),remaining:row!.remaining,tierRemaining:pool.filter(r=>r.tier===row!.tier).reduce((sum,r)=>sum+r.remaining,0)}:null;
    const result=availability?estimateRoll({tierProbability:0,remaining:0,tierRemaining:0,inShop:true}):request?estimateRoll(request):null;
    return {id:canonical,name:hero?.display_name??'名称待更新',image:hero?.image_path,cost:hero?.cost??0,remaining:complete?row?.remaining:undefined,availability,result};
  }};
}
