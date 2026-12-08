import {expect,it} from 'vitest';
import {readClientBoard,clientFightPhase,combineClientBoard,clientLogIdentity} from '../src/desktop/client-board';
import {battleRequest,previousEquipmentSnapshot} from '../src/game/battle-forecast';
import {liveTracker} from '../src/game/live-tracker';
import {createOriginalRecognition} from '../src/recognition/original-events';
import realBoard from './fixtures/client-board-s19.json';

const log="RGIOPIdentity: Received an updated game name/tag line: P4#CN\nRGIOPRms: Received RMS message ID '' for resource 'teambuilder/v1/tbdGameDtoV1/tft' service 'teambuilder' payload '{\"gameId\":123}'";
function fixture(){
  return {gameId:123,statsBlock:{setCoreName:'TFTSet19',players:Array.from({length:8},(_,i)=>({
    riotIdGameName:'P'+i,riotIdTagLine:'CN',health:100,
    boardPieces:[{championName:'DA_Varus19',starLevel:2,itemNames:['DA_Evenshroud']}],
  }))}};
}
it('同局八人场上统计用于模型，同时保留备战席缺失和快照时间',()=>{
  const status=readClientBoard(fixture(),log,1000,2)!;
  expect(status.tracker?.snapshot?.ownedByName.DA_Varus19).toBe(24);
  expect(liveTracker(status,[],50000)).toMatchObject({complete:false,boardOnly:true});
  const battle=battleRequest(status,25000)!;
  expect(battle.targets).toHaveLength(7);
  expect(battle.targets.some(p=>p.id==='P4#CN')).toBe(false);
  expect(battle.local.units[0]).toMatchObject({id:'DA_Varus19',star:2,items:['DA_Evenshroud']});
  expect(battleRequest(status,32000)?.targets[0].gaps).toContain(previousEquipmentSnapshot);
  expect(battleRequest(status,92000)).toBeNull();
});
it('新观测立即更新本方和单个对手，其他对手保留带标记的完整装备快照',()=>{
  const client=readClientBoard(fixture(),log,1000,1)!;
  const now=111000;
  const native={...client,transport:'original-native' as const,lastFrameAt:now,fight:{active:false,at:41000}};
  native.cards.battleBoards={
    local:{at:now,units:[{name:'DA_Varus19',level:2,items:['DA_InfinityEdge']}]},
    opponents:{'P0#CN':{at:now,units:[{name:'DA_Varus19',level:2,items:['DA_InfinityEdge']}]}},
  };
  const request=battleRequest(native,now)!;
  expect(request.local.units[0].items).toEqual(['DA_InfinityEdge']);
  const observed=request.targets.find(t=>t.id==='P0#CN')!;
  expect(observed.board?.units[0].items).toEqual(['DA_InfinityEdge']);
  expect(observed.gaps).not.toContain(previousEquipmentSnapshot);
  const carried=request.targets.find(t=>t.id==='P1#CN')!;
  expect(carried.board?.units[0].items).toEqual(['DA_Evenshroud']);
  expect(carried.gaps).toContain(previousEquipmentSnapshot);
  const refreshed=readClientBoard(fixture(),log,now,2)!;
  const duringCombat=battleRequest({...native,clientBattle:refreshed.clientBattle,fight:{active:true,at:now}},now)!;
  expect(duringCombat.targets.every(t=>t.board && !t.gaps.includes(previousEquipmentSnapshot))).toBe(true);
  const expiredAt=121001;
  const expired=battleRequest({...native,lastFrameAt:expiredAt,tracker:{revision:1,snapshot:{...native.tracker!.snapshot!,
    players:native.tracker!.snapshot!.players.map(p=>({...p,placements:p.placements?.map(({items,...card})=>card)}))}}},expiredAt)!;
  expect(expired.targets.find(t=>t.id==='P1#CN')?.board).toBeNull();
});
it('拒绝其他对局、赛季、重复玩家和无法核对本方的快照',()=>{
  const value=fixture();
  expect(readClientBoard(value,log.replace('123','124'),1000,1)).toBeNull();
  expect(readClientBoard(value,log.replace('P4#CN','P8#CN'),1000,1)).toBeNull();
  value.statsBlock.setCoreName='TFTSet18';
  expect(readClientBoard(value,log,1000,1)).toBeNull();
  value.statsBlock.setCoreName='TFTSet19';value.statsBlock.players[1]=value.statsBlock.players[0];
  expect(readClientBoard(value,log,1000,1)).toBeNull();
});
it('回放 12 月 7 日 S19 实战场上快照，淘汰玩家不进入预测',()=>{
  const status=readClientBoard(realBoard,log.replace('P4#CN','Player7#TEST'),1000,1)!;
  const players=status.tracker!.snapshot!.players;
  expect(players.flatMap(p=>p.placements)).toHaveLength(38);
  expect(battleRequest(status,1100)?.targets).toHaveLength(4);
  expect(players.every(p=>p.coverage==='partial')).toBe(true);
});
it('从客户端时间戳识别离开备战和离开战斗',()=>{
  const line=(phase:string)=>`[2026.12.07-12.42.01:883][773]TFT: [Client] TFTPerformanceSubsystem: Scheduled phase garbage collection - time since last GC start: [31.5] / Phase[ETFTPhaseType::${phase}]`;
  expect(clientFightPhase(line('PlanningDeparture'))).toEqual({active:true,at:Date.UTC(2026,11,7,12,42,1,883)});
  expect(clientFightPhase(line('PlanningDeparture')+'\n'+line('CombatDeparture'))?.active).toBe(false);
});
it('记牌保留原生全场持牌，胜率使用同一份客户端棋盘中的双方装备',()=>{
  const at=Date.now(),file=readClientBoard(fixture(),log,at,1)!;
  const native=structuredClone(file);
  native.transport='original-native';
  delete native.clientBattle;
  const me=native.tracker!.snapshot!.players.find(p=>p.isLocal)!;
  me.coverage='full';me.placements=[{name:'DA_Gnar19',level:1,area:'board'},{name:'DA_Varus19',level:2,area:'bench'}];
  const merged=combineClientBoard(file,native);
  expect(merged.tracker?.snapshot?.ownedByName).toEqual({DA_Gnar19:1,DA_Varus19:24});
  const battle=battleRequest(merged,at)!;
  expect(battle.local.units).toEqual([{id:'DA_Varus19',star:2,items:['DA_Evenshroud']}]);
  expect(battle.targets.every(target=>target.board?.units[0].items[0]==='DA_Evenshroud')).toBe(true);
  expect(liveTracker(merged,[],at)).toMatchObject({benches:1,alive:8,complete:false});
  for(const player of native.tracker!.snapshot!.players)player.coverage='full';
  const allNative=combineClientBoard(file,native);
  expect(allNative.transport).toBe('original-native');
  expect(allNative.tracker).toBe(native.tracker);
  expect(battleRequest(allNative,at)?.targets.every(target=>target.board?.units[0].items[0]==='DA_Evenshroud')).toBe(true);
});
it('相同八位玩家连续开局时拒绝上一局的备战席',()=>{
  const at=Date.now(),current=readClientBoard(fixture(),log,at,1)!;
  const previous=structuredClone(current);
  previous.matchId='122';
  for(const player of previous.tracker!.snapshot!.players)player.coverage='full';
  expect(liveTracker(combineClientBoard(current,previous),[],at)).toMatchObject({complete:false,benches:0});
});
it('中途重连缺 tft_roster 时通过唯一棋盘关联备战席，重复棋盘保留部分覆盖',()=>{
  const at=Date.now(),data=fixture();
  const ids=['DA_Annie19','DA_Elise19','DA_Gnar19','DA_Jax19','DA_Ziggs19','DA_Kayn19','DA_Lulu19','DA_Olaf19'];
  data.statsBlock.players.forEach((player,index)=>{
    player.boardPieces=[{championName:ids[index],starLevel:2,itemNames:[]}];
  });
  const file=readClientBoard(data,log,at,1)!;
  const native=structuredClone(file);
  native.transport='original-native';
  native.tracker={revision:1,snapshot:null};
  native.cards.scoreboardPlayers=Array.from({length:8},(_,index)=>({index,champions:[
    {name:ids[7-index],level:2,area:'board' as const},
    {name:'DA_Zoe19',level:1,area:'bench' as const,num:index+1},
  ]}));
  const merged=combineClientBoard(file,native);
  expect(merged.message).toContain('备战席');
  expect(merged.tracker?.snapshot?.players.every(p=>p.coverage==='full')).toBe(true);
  expect(merged.tracker?.snapshot?.players.find(p=>p.isLocal)?.placements).toMatchObject([{name:'DA_Ziggs19'},{name:'DA_Zoe19',num:4}]);
  expect(liveTracker(merged,[],at)).toMatchObject({benches:8,alive:8});
  native.cards.scoreboardPlayers[4].champions[0].name='DA_Ziggs19';
  const ambiguous=combineClientBoard(file,native);
  expect(ambiguous.tracker?.snapshot?.players.find(p=>p.isLocal)).toMatchObject({coverage:'partial',placements:[{name:'DA_Ziggs19'}]});
  expect(liveTracker(ambiguous,[],at)).toMatchObject({benches:6,complete:false});
});
it('增量扫描日志：新片段没有身份行时沿用之前读到的本方 ID 和对局 ID',()=>{
  const [first,second]=log.split('\n');
  const identity=clientLogIdentity('noise\n'+second,clientLogIdentity(first));
  expect(identity).toEqual({local:'P4#CN',game:'123'});
  expect(readClientBoard(fixture(),identity,1000,1)).not.toBeNull();
  expect(clientLogIdentity('unrelated line',identity)).toEqual(identity);
});


it('回退到客户端棋盘时保留原生三选一，刷新和选定仍可更新显示',()=>{
  const at=Date.now(),client=readClientBoard(fixture(),log,at,1)!;
  const reader=createOriginalRecognition();
  const accept=(key:string,value:unknown)=>reader.accept(JSON.stringify({type:'info',category:'game_info',key,value:JSON.stringify(value)}));
  const native=()=>({...client,transport:'original-native' as const,tracker:reader.tracker(),cards:reader.view()});
  const choices={augment_1:{name:'DA_CursedCrown'},augment_2:{name:'DA_GiantAndMighty'},augment_3:{name:'DA_SoulAwakening'}};
  expect(accept('tft_augments',choices)).toBe(true);
  let merged=combineClientBoard(client,native());
  expect(merged.transport).toBe('client-stats');
  expect(merged.tracker).toBe(client.tracker);
  expect(merged.cards.augments.map(card=>card?.id)).toEqual(Object.values(choices).map(card=>card.name));
  expect(merged.cards.augmentsReady).toBe(true);

  expect(accept('tft_augments',{...choices,augment_1:{name:'DA_Min_Max'}})).toBe(true);
  merged=combineClientBoard(client,native());
  expect(merged.cards.augments[0]?.id).toBe('DA_Min_Max');
  expect(combineClientBoard(client,{...native(),matchId:'122'}).cards.augments).toEqual([]);
  expect(combineClientBoard(client,{...native(),lastFrameAt:at-16_000}).cards.augments).toEqual([]);

  expect(accept('tft_picked_augment',{slot_1:{name:'DA_GiantAndMighty'}})).toBe(true);
  expect(combineClientBoard(client,native()).cards.augments).toEqual([]);
});
