import data from '../../data/unit-popularity.json';
import {CURRENT_SET} from './current-season';

/** Precomputed by `node scripts/unit-popularity.mjs` after every MetaTFT sync:
 * games-weighted comp appearance, highest first. Keeping it in a ~2 KB file
 * avoids pulling the 1.4 MB comps bundle into the live tracker window. */
export function unitPopularity(set=CURRENT_SET){
  const rates=new Map<string,number>();
  if(data.set!==set)return rates;
  data.order.forEach((id,index)=>rates.set(id,data.order.length-index));
  return rates;
}
