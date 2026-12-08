import {expect,it} from 'vitest';
import {readClientBoard,clientFightPhase,combineClientBoard,clientLogIdentity} from '../src/desktop/client-board';
import {battleRequest} from '../src/game/battle-forecast';
import {liveTracker} from '../src/game/live-tracker';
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
  const battle=battleRequest(status,50000)!;
  expect(battle.targets).toHaveLength(7);
  expect(battle.targets.some(p=>p.id==='P4#CN')).toBe(false);
  expect(battle.local.units[0]).toMatchObject({id:'DA_Varus19',star:2,items:['DA_Evenshroud']});
  expect(battleRequest(status,92000)).toBeNull();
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
it('同局已核对玩家用整份棋盘和备战席覆盖旧棋盘，战斗模型只接收上场棋子',()=>{
  const at=Date.now(),file=readClientBoard(fixture(),log,at,1)!;
  const native=structuredClone(file);
  native.transport='original-native';
  const me=native.tracker!.snapshot!.players.find(p=>p.isLocal)!;
  me.coverage='full';me.placements=[{name:'DA_Gnar19',level:1,area:'board'},{name:'DA_Varus19',level:2,area:'bench'}];
  const merged=combineClientBoard(file,native);
  expect(merged.tracker?.snapshot?.ownedByName).toEqual({DA_Gnar19:1,DA_Varus19:24});
  expect(battleRequest(merged,at)?.local.units.map(u=>u.id)).toEqual(['DA_Gnar19']);
  expect(liveTracker(merged,[],at)).toMatchObject({benches:1,alive:8,complete:false});
});
it('相同八位玩家连续开局时拒绝上一局的备战席',()=>{
  const at=Date.now(),current=readClientBoard(fixture(),log,at,1)!;
  const previous=structuredClone(current);
  previous.matchId='122';
  for(const player of previous.tracker!.snapshot!.players)player.coverage='full';
  expect(liveTracker(combineClientBoard(current,previous),[],at)).toMatchObject({complete:false,benches:0});
});
it('中途重连缺 tft_roster 时，用客户端身份按索引合并原生棋盘与备战席',()=>{
  const at=Date.now(),file=readClientBoard(fixture(),log,at,1)!;
  const native=structuredClone(file);
  native.transport='original-native';
  native.tracker={revision:1,snapshot:null};
  native.cards.scoreboardPlayers=Array.from({length:8},(_,index)=>({index,champions:[
    {name:'DA_Varus19',level:2,area:'board' as const},
    {name:'DA_Zoe19',level:1,area:'bench' as const,num:1},
  ]}));
  const merged=combineClientBoard(file,native);
  expect(merged.message).toContain('备战席');
  expect(merged.tracker?.snapshot?.players.every(p=>p.coverage==='full')).toBe(true);
  expect(merged.tracker?.snapshot?.ownedByName).toEqual({DA_Varus19:24,DA_Zoe19:8});
  expect(liveTracker(merged,[],at)).toMatchObject({benches:8,alive:8});
});
it('增量扫描日志：新片段没有身份行时沿用之前读到的本方 ID 和对局 ID',()=>{
  const [first,second]=log.split('\n');
  const identity=clientLogIdentity('noise\n'+second,clientLogIdentity(first));
  expect(identity).toEqual({local:'P4#CN',game:'123'});
  expect(readClientBoard(fixture(),identity,1000,1)).not.toBeNull();
  expect(clientLogIdentity('unrelated line',identity)).toEqual(identity);
});
