import {EventEmitter} from 'node:events';
import {expect,it,vi} from 'vitest';
import * as model from '../src/decision/battle-model';
import * as encoding from '../src/game/battle-model-encoding';
import {readClientBoard} from '../src/desktop/client-board';
import {battleRequest,type BattleForecast} from '../src/game/battle-forecast';
import fixture from './fixtures/client-board-s19.json';

it('checks only changed opponent boards and matches the full model across consecutive frames',async()=>{
  const runtime=await model.loadBattleModel('data/metatft-model');
  const port=Object.assign(new EventEmitter(),{postMessage:vi.fn()});
  const previous=process.parentPort;
  try{
    Object.assign(process,{parentPort:port});
    vi.spyOn(model,'loadBattleModel').mockResolvedValue(runtime);
    await import('../src/desktop/battle-worker');
    const status=readClientBoard(fixture,{game:'123',local:'Player7#TEST'},1000,1)!;
    const request=battleRequest(status,1000)!;
    const run=()=>{
      port.emit('message',{data:{type:'evaluate',id:port.postMessage.mock.calls.length,request:structuredClone(request)}});
      return port.postMessage.mock.calls.at(-1)![0].forecast as BattleForecast;
    };
    const encode=vi.spyOn(encoding,'encodeBattleBoard');
    const first=run();
    expect(first.opponents).toHaveLength(4);
    expect(first.coverage).toBe(1);
    request.local.units[0].star=3;
    request.targets[0].gaps.push('上次装备快照');
    encode.mockClear();
    const second=run();
    expect.soft(encode.mock.calls.filter(([, ,side])=>side==='opponent')).toHaveLength(0);
    expect(second.opponents[0].gaps).toContain('上次装备快照');
    const full=runtime.predictBatch(request.targets.map(t=>({player:request.local,opponent:t.board!})));
    full.forEach((p,i)=>expect(second.opponents[i].winRate).toBeCloseTo(p.winRate,5));
    request.targets[0].board!.units[0].items=['unknown'];
    encode.mockClear();
    const third=run();
    expect.soft(encode.mock.calls.filter(([, ,side])=>side==='opponent')).toHaveLength(1);
    expect(third.opponents[0].winRate).toBeNull();
    expect(third.opponents[0].gaps).toContain('模型特征未覆盖');
    expect(third.coverage).toBe(.75);
    expect(third.opponents.slice(1)).toEqual(second.opponents.slice(1));
  }finally{
    vi.restoreAllMocks();
    if(previous)process.parentPort=previous;else Reflect.deleteProperty(process,'parentPort');
    runtime.dispose();
  }
});
