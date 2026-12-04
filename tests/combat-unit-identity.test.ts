import {describe,it,expect} from 'vitest';
import {combatHeroId,combatFormName} from '../src/game/combat-unit-identity';
import {normalizeShopHero} from '../src/game/shop-mechanics';
import {createOriginalRecognition} from '../src/recognition/original-events';
const form='TFT19_Seraphine',base='DA_Seraphine19_Indie';
describe('pool identity and actual combat form',()=>{
  it('uses one pool identity but retains the form and Chinese trait label for battle',()=>{
    expect(normalizeShopHero(form)).toBe(base);expect(combatHeroId(form)).toBe(form);expect(combatFormName(form)).toBe('明日新星');
    expect(combatHeroId('DA_Elise19_Spider')).toBe('DA_Elise19');expect(combatHeroId('TFT19_Nidalee_Cougar')).toBe('DA_Nidalee19');
  });
  it('retains the raw native shop form before canonical display and pool normalization',()=>{
    const reader=createOriginalRecognition();reader.accept(JSON.stringify({type:'info',category:'game_info',key:'tft_shop',value:JSON.stringify([form,'Sold','Sold','Sold','Sold'].map(name=>({name})))}));
    const view=reader.view();expect(view.shop[0]).toMatchObject({id:base,combatId:form,known:true});
  });
});
