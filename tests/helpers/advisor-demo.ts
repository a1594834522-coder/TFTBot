import {buildSnapshot} from '../../src/game/roster';
import type {ReaderStatus} from '../../src/recognition/status';
export type AdvisorScenario='ap'|'ad'|'contested'|'partial';
/** Explicit synthetic assets for preview/regression; never used by the desktop reader. */
export function advisorDemo(scenario:AdvisorScenario):ReaderStatus {
  const magical=scenario==='ap'||scenario==='partial';
  const roster=Array.from({length:8},(_,i)=>({summoner:'示例玩家'+i,tag_line:'demo',health:80-i*5,index:i,is_locale:i===0}));
  const own=magical?[
    {name:'DA_Jax19',level:2,items:['DA_GuinsoosRageblade','DA_RabadonsDeathcap']},
    {name:'DA_Taric19',level:1,items:[]},{name:'DA_Nasus19',level:1,items:[]},{name:'DA_Varus19',level:1,items:[]},
  ]:[
    {name:'DA_Galio19',level:2,items:['DA_InfinityEdge','DA_LastWhisper']},
    {name:'DA_Syndra19',level:1,items:[]},{name:'DA_Nasus19',level:1,items:[]},{name:'DA_Braum19',level:1,items:[]},
  ];
  const players=roster.map((r,i)=>({summoner:r.summoner,tag_line:r.tag_line,is_locale:i===0,coverage:scenario==='partial'&&i===7?'partial' as const:'full' as const,champions:i===0?own:scenario==='contested'&&i===1?[{name:'DA_Galio19',level:3,items:[]},{name:'DA_Galio19',level:3,items:[]}]:[]}));
  const shop=['DA_Sett19','DA_Nasus19','DA_Kayn19','DA_Varus19','DA_Ashe19'].map(id=>({id,name:'示例英雄',known:true}));
  return {phase:'receiving',message:'阵容助手设计预览 · 示例数据',transport:'original-native',testMode:true,frames:1,lastFrameAt:Date.now(),cards:{shop,augments:[],pickedAugment:null,shopReady:true,augmentsReady:false,level:5,stage:2,round:'2-3'},tracker:{revision:1,snapshot:buildSnapshot(roster,players)}};
}
