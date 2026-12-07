import {expect,it} from 'vitest';
import {createOriginalRecognition} from '../src/recognition/original-events';

const packet=(key:string,value:unknown)=>JSON.stringify({type:'info',category:'game_info',key,value:typeof value==='string'?value:JSON.stringify(value)});

it('新版全场快照保留副本数与棋盘/备战席位置，数字字符串也接受',()=>{
  const r=createOriginalRecognition();
  r.accept(packet('tft_roster',[{index:0,summoner:'本方',tag_line:'T',health:100,localplayer:'1'}]));
  r.accept(packet('tft_board',{cell_1:{name:'DA_Zoe19',level:2}}));
  r.accept(packet('tft_bench',{}));
  expect(r.acceptScoreboard({players:[{index:'0',champions:[{id:'DA_Zoe19',level:'2',location:'1'}]}]})).toBeNull();
  expect(r.tracker().snapshot?.ownedByName).toEqual({'DA_Zoe19':3});
  // 身份校准后以原生副本数为准：同一张一星牌被 GEP 记成 3 张时不再按星级重算。
  expect(r.acceptScoreboard({players:[{index:0,champions:[{id:'DA_Zoe19',level:'1',location:2,copies:3}]}]})).toBeNull();
  expect(r.tracker().snapshot?.ownedByName).toEqual({'DA_Zoe19':3});
  expect(r.tracker().snapshot?.players[0].placements?.[0]).toMatchObject({name:'DA_Zoe19',area:'bench',num:3});
});

it('缺少位置字段的全场快照仍按星级折算副本数，不臆造棋盘/备战席',()=>{
  const r=createOriginalRecognition();
  r.accept(packet('tft_roster',[{index:2,summoner:'本方',tag_line:'T',health:100,localplayer:'1'}]));
  r.accept(packet('tft_board',{cell_1:{name:'DA_Zoe19',level:2}}));
  r.accept(packet('tft_bench',{}));
  expect(r.acceptScoreboard({players:[{index:2,champions:[{id:'DA_Zoe19',level:2}]}]})).toBeNull();
  expect(r.tracker().snapshot?.ownedByName).toEqual({'DA_Zoe19':3});
  expect(r.tracker().snapshot?.players[0].placements?.[0].area).toBeUndefined();
});
