import {it,expect} from 'vitest';
import {createSSRApp,h} from 'vue';
import {renderToString} from 'vue/server-renderer';
import BattleGameAnchors from '../src/desktop/BattleGameAnchors.vue';
import {emptyBattleForecast} from '../src/game/battle-forecast';
import type {ReaderStatus} from '../src/recognition/status';
it('keeps per-opponent predictions separate from a candidate-weighted headline and uses identified rows',async()=>{
  const status={cards:{round:'4-1'},opponentVision:{round:'4-1',at:Date.now(),message:'test',rows:[{id:'b',y:.25},{id:'a',y:.5}],candidates:['a']}} as ReaderStatus;
  const forecast={...emptyBattleForecast(),phase:'ready' as const,round:'4-1',weightSource:'vision' as const,winRate:.8,opponents:[{id:'a',name:'甲',weight:1,winRate:.8,gaps:[]},{id:'b',name:'乙',weight:0,winRate:.2,gaps:[]}]};
  const render=()=>renderToString(createSSRApp({render:()=>h(BattleGameAnchors,{status,forecast})}));
  const html=await render();expect(html).toContain('80%');expect(html).toContain('20%');expect(html).toContain('top:25%');
  forecast.weightSource='uniform' as any;forecast.winRate=.5;
  const fallback=await render();expect(fallback).not.toMatch(/<b\b[^>]*>50%<\/b>/);expect(fallback).toContain('20%');
});

it('shows a missing prediction and drops a stale avatar mapping in the game HUD',async()=>{
  const status: ReaderStatus={phase:'receiving',lastFrameAt:Date.now(),message:'test',transport:'original-native',testMode:true,frames:1,
    cards:{round:'4-1',shop:[],augments:[],pickedAugment:null,shopReady:false,augmentsReady:false},
    opponentVision:{round:'4-1',at:Date.now(),message:'test',rows:[{id:'a',x:.95,y:.4}],candidates:[]}};
  const render=()=>renderToString(createSSRApp({render:()=>h(BattleGameAnchors,{status,forecast:null,showHeadline:false})}));
  expect(await render()).toMatch(/data-player-winrate="a"[^>]*><b[^>]*>—/);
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
