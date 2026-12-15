import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {readClientBoard} from '../src/desktop/client-board';
import {createBattleService} from '../src/desktop/battle-service';
import {aggregateBattleForecast,type BattleRequest} from '../src/game/battle-forecast';
import fixture from './fixtures/client-board-s19.json';

const children=vi.hoisted(()=>[] as Array<EventEmitter & {postMessage:ReturnType<typeof vi.fn>;kill:ReturnType<typeof vi.fn>}>);
vi.mock('electron',()=>({utilityProcess:{fork(){
  const worker=Object.assign(new EventEmitter(),{postMessage:vi.fn(),kill:vi.fn()});
  children.push(worker);return worker;
}}}));
beforeEach(()=>{vi.useFakeTimers();children.length=0;});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});

function frame(star=2){
  const value=readClientBoard(fixture,{local:'Player7#TEST',game:'123'},Date.now(),1)!;
  value.cards.round='4-1';
  value.clientBattle!.boards['Player7#TEST'][0].level=star;
  return value;
}
function answer(worker=children[0],index=0){
  const {id,request}=worker.postMessage.mock.calls[index][0] as {id:number;request:BattleRequest};
  const rates=Object.fromEntries(request.targets.map(t=>[t.id,.75]));
  worker.emit('message',{type:'result',id,forecast:aggregateBattleForecast(request,rates,'test')});
}

it('redispatches A when its result was discarded during a brief change to B',()=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);
  service.update(frame(3));answer();
  expect(service.snapshot().phase).toBe('loading');
  service.update(frame());vi.advanceTimersByTime(120);
  expect(children[0].postMessage).toHaveBeenCalledTimes(2);
  answer(children[0],1);
  expect(service.snapshot()).toMatchObject({phase:'ready',coverage:1,winRate:.75});
  service.dispose();
});

it('invalidates an identical board on a new game and rejects the previous game response',()=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);answer();
  service.update({...frame(),matchId:'124'});answer();
  expect.soft(service.snapshot().phase).toBe('loading');
  vi.advanceTimersByTime(120);
  expect(children[0].postMessage).toHaveBeenCalledTimes(2);
  answer(children[0],1);
  expect(service.snapshot().opponents).toHaveLength(4);
  service.dispose();
});

it.each(['disconnect','expired combat','next round','eliminated'] as const)('drops old rates immediately on %s',reason=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);answer();
  const next=frame();
  if(reason==='disconnect'){next.phase='waiting';next.lastFrameAt=null;}
  if(reason==='expired combat'){next.lastFrameAt=Date.now()-121000;next.clientBattle!.at=next.lastFrameAt;next.fight={active:true,at:Date.now()};}
  if(reason==='next round'){next.cards.round='4-2';next.tracker=undefined;}
  if(reason==='eliminated')next.tracker!.snapshot!.players.find(p=>p.isLocal)!.health=0;
  service.update(next);answer();
  expect(service.snapshot()).toMatchObject({phase:'waiting',winRate:null,opponents:[]});
  service.dispose();
});

it('coalesces queued boards while a slow evaluation runs and sends the latest without another delay',()=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);
  const worker=children[0];
  for(const star of [1,2,3,1,2,3]){service.update(frame(star));vi.advanceTimersByTime(120);}
  expect.soft(worker.postMessage).toHaveBeenCalledTimes(1);
  answer();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  expect(worker.postMessage.mock.calls[1][0].request.local.units[0].star).toBe(3);
  answer(worker,1);
  expect(service.snapshot().opponents).toHaveLength(4);
  service.dispose();
});

it('does not keep a hung worker alive with a stream of changing boards',()=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);
  const worker=children[0];
  for(let i=0;i<30;i++){service.update(frame(i%2+1));vi.advanceTimersByTime(1000);}
  expect(worker.kill).toHaveBeenCalledTimes(1);
  worker.emit('exit',null);vi.advanceTimersByTime(500);
  expect(children[1].postMessage.mock.calls[0][0].request.local.units[0].star).toBe(2);
  service.dispose();
});

it('recovers a cleared result when the round changes back before the next dispatch',()=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);answer();
  const other=frame();other.cards.round='4-2';
  service.update(other);service.update(frame());vi.advanceTimersByTime(120);
  expect(children[0].postMessage).toHaveBeenCalledTimes(2);
  answer(children[0],1);
  expect(service.snapshot()).toMatchObject({phase:'ready',round:'4-1'});
  service.dispose();
});

it('publishes one loading state for a burst and preserves a transient same-round gap',()=>{
  const publish=vi.fn(),service=createBattleService(publish);
  for(const star of [1,2,3]){service.update(frame(star));vi.advanceTimersByTime(40);}
  expect.soft(publish).toHaveBeenCalledTimes(1);
  expect(children[0].postMessage).toHaveBeenCalledTimes(1);
  answer();
  service.update({...frame(),tracker:undefined});
  expect(service.snapshot().phase).toBe('ready');
  vi.advanceTimersByTime(5000);
  service.update({...frame(),tracker:undefined});
  expect(service.snapshot().phase).toBe('waiting');
  service.dispose();
});

it('does not restart an elapsed dispatch window when one more change arrives just before completion',()=>{
  const service=createBattleService(()=>{});
  service.update(frame());vi.advanceTimersByTime(120);
  service.update(frame(1));vi.advanceTimersByTime(130);
  service.update(frame(3));vi.advanceTimersByTime(10);
  answer();
  expect(children[0].postMessage).toHaveBeenCalledTimes(2);
  expect(children[0].postMessage.mock.calls[1][0].request.local.units[0].star).toBe(3);
  service.dispose();
});
