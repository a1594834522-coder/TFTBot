import type {ReaderStatus} from '../recognition/status';
import {normalizeShopHero,shopCatalog} from './shop-mechanics';
const costs=new Map(shopCatalog.map(h=>[h.character_id,h.cost]));
import {freshReader} from './reader-freshness';
export {freshReader};
function readyShop(status:ReaderStatus|null,now:number){
  return status&&freshReader(status,now)&&status.cards.shopReady&&status.cards.shop.length===5?status.cards:null;
}
/** Seeing a copy does not require knowing the whole lobby or the level. The
 * price is explicitly the normal unit price; native shop discounts are not read. */
function availability(cards:ReaderStatus['cards'],count:number,price:number){
  const gold=cards.gold,walletKnown=Number.isSafeInteger(gold)&&gold!>=0;
  return {count,price,affordableCount:walletKnown?Math.min(count,Math.floor(gold!/price)):null,
    missingGold:walletKnown?Math.max(0,price-gold!):null,hidden:cards.shopVisible===false};
}
export function shopAvailabilityIndex(status:ReaderStatus|null,now=Date.now()){
  const index=new Map<string,ReturnType<typeof availability>>();
  const cards=readyShop(status,now);
  if(!cards)return index;
  for(const card of cards.shop){
    if(!card?.known)continue;
    const id=normalizeShopHero(card.id),price=costs.get(id);
    if(price)index.set(id,availability(cards,(index.get(id)?.count??0)+1,price));
  }
  return index;
}
export function shopAvailability(status:ReaderStatus|null,id:string,now=Date.now()){
  const cards=readyShop(status,now);
  if(!cards)return null;
  const canonical=normalizeShopHero(id),price=costs.get(canonical);
  if(!price)return null;
  let count=0;
  for(const card of cards.shop)if(card?.known&&normalizeShopHero(card.id)===canonical)count++;
  return count?availability(cards,count,price):null;
}
