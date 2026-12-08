import {it,expect} from 'vitest';
import {createSSRApp,h} from 'vue';
import {renderToString} from 'vue/server-renderer';
import BattleGameAnchors from '../src/desktop/BattleGameAnchors.vue';
import {emptyBattleForecast,previousEquipmentSnapshot} from '../src/game/battle-forecast';
import {buildSnapshot} from '../src/game/roster';
import {shopCatalog} from '../src/game/shop-mechanics';
import type {ReaderStatus} from '../src/recognition/status';
it('keeps per-opponent predictions separate from a candidate-weighted headline and uses identified rows',async()=>{
  const status={cards:{round:'4-1'},opponentVision:{round:'4-1',at:Date.now(),message:'test',rows:[{id:'b',y:.25},{id:'a',y:.5}],candidates:['a']}} as ReaderStatus;
  const forecast={...emptyBattleForecast(),phase:'ready' as const,round:'4-1',weightSource:'vision' as const,winRate:.8,opponents:[{id:'a',name:'甲',weight:1,winRate:.8,gaps:[]},{id:'b',name:'乙',weight:0,winRate:.2,gaps:[previousEquipmentSnapshot]}]};
  const render=()=>renderToString(createSSRApp({render:()=>h(BattleGameAnchors,{status,forecast})}));
  const html=await render();expect(html).toContain('80%');expect(html).toContain('≈20%');expect(html).not.toContain('上次');expect(html).toContain('top:25%');
  forecast.weightSource='uniform' as any;forecast.winRate=.5;
  const fallback=await render();expect(fallback).not.toMatch(/<b\b[^>]*>50%<\/b>/);expect(fallback).toContain('20%');
});

it('shows a missing prediction and drops a stale avatar mapping in the game HUD',async()=>{
  const status: ReaderStatus={phase:'receiving',lastFrameAt:Date.now(),message:'test',transport:'original-native',testMode:true,frames:1,
    cards:{round:'4-1',shop:[],augments:[],pickedAugment:null,shopReady:false,augmentsReady:false},
    opponentVision:{round:'4-1',at:Date.now(),message:'test',rows:[{id:'a',x:.95,y:.4}],candidates:[]}};
  const render=()=>renderToString(createSSRApp({render:()=>h(BattleGameAnchors,{status,forecast:null,showHeadline:false})}));
  const html=await render();
  expect(html).toContain('data-player-winrate="a"');
  expect(html).toMatch(/<b class="win-rate"[^>]*>—<\/b>/);
  status.opponentVision!.at-=7000;
  expect(await render()).not.toContain('data-player-winrate');
});

it('places badges from the right edge in game-height units when the layer only covers the right strip',async()=>{
  const status: ReaderStatus={phase:'receiving',lastFrameAt:Date.now(),message:'test',transport:'original-native',testMode:true,frames:1,
    gameBounds:{x:0,y:0,width:1920,height:1080},
    cards:{round:'4-1',shop:[],augments:[],pickedAugment:null,shopReady:false,augmentsReady:false},
    opponentVision:{round:'4-1',at:Date.now(),message:'test',rows:[{id:'a',x:.94,y:.4}],candidates:[]}};
  const html=await renderToString(createSSRApp({render:()=>h(BattleGameAnchors,{status,forecast:null,showHeadline:false,rightStrip:true})}));
  // (1-.94) × 1920/1080 × 100vh = 10.667vh from the right edge, no left offset.
  expect(html).toContain('right:10.667vh');expect(html).not.toContain('left:94%');expect(html).toContain('top:40%');
});

it('warns per opponent at seven copies, turns red at eight, and clears verified finishes or sales',async()=>{
  const hero=(cost:number)=>shopCatalog.find(card=>card.cost===cost)!.character_id;
  const four=hero(4),five=hero(5),seven=hero(7);
  const copies=(name:string,count:number)=>[
    {name,level:2,area:'board' as const},{name,level:2,area:'bench' as const},
    ...Array.from({length:count-6},()=>({name,level:1,area:'bench' as const})),
  ];
  const roster=[{summoner:'local',health:100,is_locale:true},{summoner:'enemy',health:90},
    {summoner:'other',health:80},{summoner:'out',health:0}];
  const status:ReaderStatus={phase:'receiving',lastFrameAt:Date.now(),message:'test',transport:'original-native',testMode:true,frames:1,
    cards:{round:'4-3',shop:[],augments:[],pickedAugment:null,shopReady:false,augmentsReady:false},
    opponentVision:{round:'4-3',at:Date.now(),message:'test',candidates:[],rows:roster.map((p,i)=>({id:p.summoner+'#',x:.95,y:.2+i*.1}))}};
  const update=(champions:ReturnType<typeof copies>,coverage:'full'|'partial')=>{
    status.tracker={revision:1,snapshot:buildSnapshot(roster,[{summoner:'enemy',champions,coverage},
      {summoner:'local',champions:copies(four,8)},{summoner:'other',champions:copies(four,6)},{summoner:'out',champions:copies(five,8)}])};
  };
  const render=()=>renderToString(createSSRApp({render:()=>h(BattleGameAnchors,{status,forecast:null})}));
  update([...copies(four,7),...copies(five,8),...copies(seven,8)],'full');
  const html=await render();
  expect(html).toMatch(new RegExp(`class="[^"]*\\burgent\\b[^"]*" data-three-star-alert="${five}" data-copies="8"`));
  expect(html).toContain(`class="three-star-alert" data-three-star-alert="${four}" data-copies="7"`);
  expect(html.indexOf(`data-three-star-alert="${five}"`)).toBeLessThan(html.indexOf(`data-three-star-alert="${four}"`));
  expect(html.match(/data-three-star-alert=/g)).toHaveLength(2);
  expect(html).not.toContain(`data-three-star-alert="${seven}"`);
  update(copies(four,7),'partial');
  expect(await render()).toContain('≥7/9');
  update([...copies(four,6),{name:five,level:3,area:'board'}],'full');
  expect(await render()).not.toContain('data-three-star-alert');
});
