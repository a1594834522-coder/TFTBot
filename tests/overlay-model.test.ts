import {expect,it} from 'vitest';
import {createSSRApp,h} from 'vue';
import {renderToString} from 'vue/server-renderer';
import {overlayModel} from '../src/game/overlay-model';
import {contestLevel,liveTracker} from '../src/game/live-tracker';
import {estimateRoll} from '../src/game/roll-odds';
import {analyzePool} from '../src/game/cardTracker';
import {currentPool,normalizeShopHero,shopCatalog,tierOdds} from '../src/game/shop-mechanics';
import {buildSnapshot} from '../src/game/roster';
import {resolveSelectedComp} from '../src/game/selected-comp';
import type {ReaderStatus} from '../src/recognition/status';
import CompanionOverlay from '../src/desktop/CompanionOverlay.vue';
function status():ReaderStatus{return {phase:'receiving',message:'test',transport:'original-native',testMode:true,frames:1,lastFrameAt:Date.now(),cards:{shop:[],augments:[],pickedAugment:null,shopReady:true,augmentsReady:false,level:6},tracker:{revision:1,snapshot:buildSnapshot([{summoner:'A',health:100}],[{summoner:'A',champions:[{name:'DA_Annie19',level:2}]}])}};}
it('局内记牌可直接查全赛季英雄，提示差一张升星并合计其他玩家持牌',()=>{
  const s=status(),id='DA_Annie19';
  s.tracker!.snapshot=buildSnapshot(
    [{summoner:'本方',health:100,is_locale:true},{summoner:'对手',health:90},{summoner:'淘汰',health:0}],
    [{summoner:'本方',champions:[{name:id,level:1},{name:id,level:1}]},
      {summoner:'对手',champions:[{name:id,level:2}]},{summoner:'淘汰',champions:[{name:id,level:3}]}],
  );
  const view=liveTracker(s,['DA_Sona19']);
  expect(view.rows).toHaveLength(shopCatalog.length);
  expect(view.focus.map(card=>card.id)).toEqual(['DA_Sona19',id]);
  expect(view.rows.find(card=>card.id===id)).toMatchObject({
    own:2,others:3,taken:5,holders:[{name:'本方',copies:2},{name:'对手',copies:3}],
  });
  expect(liveTracker(s,[],s.lastFrameAt!+16000).rows.find(card=>card.id===id)).toMatchObject({
    own:0,holders:[],taken:undefined,
  });
});
it('记牌按他人持牌占牌池比例标色：不足 1/3 绿、1/3 橙、2/3 红（向下取整），数据不全不标',()=>{
  expect([0,1,7,8,15,16,25].map(n=>contestLevel(n,25))).toEqual(['free','light','light','contested','contested','heavy','heavy']);
  expect([0,2,3,5,6,10].map(n=>contestLevel(n,10))).toEqual(['free','light','contested','contested','heavy','heavy']);
  expect([9,10,19,20].map(n=>contestLevel(n,30))).toEqual(['light','contested','contested','heavy']);
  expect([5,6,11,12].map(n=>contestLevel(n,18))).toEqual(['light','contested','contested','heavy']);
  expect([2,3,5,6].map(n=>contestLevel(n,9))).toEqual(['light','contested','contested','heavy']);
  const s=status(),id='DA_Annie19';
  const lobby=(mine:{name:string;level:number}[],theirs:{name:string;level:number}[])=>buildSnapshot(
    [{summoner:'本方',health:100,is_locale:true},{summoner:'对手',health:90}],[{summoner:'本方',champions:mine},{summoner:'对手',champions:theirs}]);
  const row=()=>liveTracker(s,[]).rows.find(card=>card.id===id)!;
  s.tracker!.snapshot=lobby([{name:id,level:2}],[]);expect(row()).toMatchObject({own:3,others:0,pool:25,contest:'free'});
  s.tracker!.snapshot=lobby([],[{name:id,level:3}]);expect(row()).toMatchObject({others:9,contest:'contested'});
  s.tracker!.snapshot=lobby([],[{name:id,level:3},{name:id,level:3}]);expect(row()).toMatchObject({others:18,contest:'heavy'});
  expect(liveTracker(s,[],s.lastFrameAt!+16000).rows.find(card=>card.id===id)?.contest).toBeNull();
});

it('持牌不全时只计已见棋子，独立全场快照到达后改用其副本数',()=>{
  const s=status(),now=s.lastFrameAt!,id='DA_Annie19';
  s.tracker!.snapshot!.players[0].coverage='partial';
  const partial=liveTracker(s,[],now);
  expect(partial).toMatchObject({complete:false,hasHoldings:true});
  expect(partial.rows.find(card=>card.id===id)?.taken).toBe(3);
  s.cards.poolHoldings={at:now,units:[{name:id,level:3}]};
  const complete=liveTracker(s,[],now);
  expect(complete).toMatchObject({complete:true,hasHoldings:true});
  expect(complete.rows.find(card=>card.id===id)?.taken).toBe(9);
});
it('采集组件启动失败时保留主进程错误，即使独立记牌通道仍为停止状态',()=>{
  const s=status();
  s.phase='error';s.message='GEP 加载失败，错误 126';
  s.scoreboard={phase:'stopped',message:'全场记牌已停止',frames:0,lastFrameAt:null};
  expect(liveTracker(s,[])).toMatchObject({error:s.message,complete:false});
});
it('头像剩余数与全场牌池一致，金币使用真实等级；无等级不假设8级',()=>{
  const s=status(),m=overlayModel(s),card=m.card('DA_Annie19');
  expect(m.complete).toBe(true);expect(card.remaining).toBe(22);expect(card.result?.meanGold).toBeGreaterThan(0);
  s.cards.level=null;expect(overlayModel(s).card(card.id).result).toBeNull();
});
it('已有商店副本独立于全场/等级明细，金币按标准买价显示缺口，过期数据不能继续显示',()=>{
  const s=status(),now=s.lastFrameAt!;s.cards.shop=[{id:'DA_Annie19',known:true,name:'安妮'},{id:'DA_Annie19_HeroAugment_Override',known:true,name:'安妮'},null,null,null];s.cards.gold=1;s.cards.level=null;s.tracker!.snapshot!.players[0].coverage='partial';
  const card=overlayModel(s,now).card('DA_Annie19');expect(card.result?.meanGold).toBe(0);expect(card.remaining).toBeUndefined();
  expect(card.availability).toMatchObject({count:2,price:2,affordableCount:0,missingGold:1});
  s.cards.gold=5;expect(overlayModel(s,now).card(card.id).availability?.affordableCount).toBe(2);
  expect(overlayModel(s,now+15001).card(card.id)).toMatchObject({availability:null,result:null,remaining:undefined});
});
it('不从未确认商店或未知牌得出可买结论，断开后也不能保留旧剩余数',()=>{
  const s=status(),now=s.lastFrameAt!;s.cards.shop=[{id:'DA_Annie19',known:false,name:'未知'},null,null,null,null];expect(overlayModel(s,now).card('DA_Annie19').availability).toBeNull();
  s.cards.shop[0]={id:'DA_Annie19',known:true,name:'安妮'};s.cards.shopReady=false;expect(overlayModel(s,now).card('DA_Annie19').availability).toBeNull();
  s.phase='stopped';expect(overlayModel(s,now)).toMatchObject({fresh:false,complete:false});expect(overlayModel(s,now).card('DA_Annie19').result).toBeNull();
});
it('明细不完整和未知单位时不显示精确剩余数或金币',()=>{
  const s=status();s.tracker!.snapshot!.players[0].coverage='partial';
  expect(overlayModel(s).card('DA_Annie19')).toMatchObject({remaining:undefined,result:null});
  s.tracker!.snapshot!.players[0].coverage='full';s.tracker!.snapshot!.players[0].champions[0].name='unknown';
  expect(overlayModel(s).complete).toBe(false);expect(overlayModel(null).complete).toBe(false);
});
it('浮窗只显示所选阵容，不重复商店或常驻金币说明',async()=>{
  const comp=resolveSelectedComp('metatft:metatft:430:430005')!;
  const html=await renderToString(createSSRApp({render:()=>h(CompanionOverlay,{comp,status:status(),state:{visible:true,collapsed:false,locked:false}})}));
  expect((html.match(/data-overlay-unit=/g)??[]).length).toBe(comp.units.length);
  expect(html).not.toContain('data-mini-shop');expect(html).not.toContain('data-overlay-budget');expect(html).not.toContain('<footer');
});
it('7费英雄占5费档位：共用5费概率与5费档位剩余牌池',()=>{
  const s=status();s.cards.level=9;s.tracker!.snapshot=buildSnapshot([{summoner:'A',health:100}],[{summoner:'A',champions:[{name:'DA_Sona19',level:1},{name:'DA_Aphelios19',level:2}]}]);
  const sona=shopCatalog.find(h=>h.character_id==='DA_Sona19')!;expect(sona).toMatchObject({cost:7,tier:5});
  const rows=analyzePool(s.tracker!.snapshot!.ownedByName,shopCatalog,{pool:currentPool,normalizeName:normalizeShopHero});
  const tier5=rows.filter(r=>r.tier===5);expect(tier5.some(r=>r.cost===7)&&tier5.some(r=>r.cost===5)).toBe(true);
  expect(rows.find(r=>r.champion==='DA_Sona19')).toMatchObject({cost:7,tier:5,pool:9,remaining:8});
  const tierRemaining=tier5.reduce((n,r)=>n+r.remaining,0);expect(tierRemaining).toBe(tier5.length*9-4);
  const card=overlayModel(s).card('DA_Sona19');expect(card.cost).toBe(7);
  expect(card.result).toEqual(estimateRoll({tierProbability:tierOdds(9,5),remaining:8,tierRemaining}));
});
