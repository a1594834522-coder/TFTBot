import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import type {ReaderStatus} from '../src/recognition/status';
const state=vi.hoisted(()=>({children:[] as any[]}));
vi.mock('electron',async()=>{
  const {EventEmitter}=await import('node:events');
  return {utilityProcess:{fork:()=>{const child=new EventEmitter() as any;child.postMessage=vi.fn();child.kill=vi.fn();state.children.push(child);return child;}}};
});
// Scheduling is tested independently of board extraction: any round yields a request.
vi.mock('../src/game/battle-forecast',async original=>({...await original<typeof import('../src/game/battle-forecast')>(),
  battleRequest:(status:ReaderStatus)=>status.cards.round?{round:status.cards.round,local:{units:[],augments:[]},localGaps:status.cards.shopReady?['shop']:[],targets:[],weightSource:'uniform'}:null}));
import {createBattleService} from '../src/desktop/battle-service';
import {emptyBattleForecast} from '../src/game/battle-forecast';
const status=(round:string|null,extra:Partial<ReaderStatus['cards']>={}):ReaderStatus=>({phase:'receiving',message:'',transport:'original-native',testMode:false,frames:1,lastFrameAt:Date.now(),cards:{shop:[],augments:[],pickedAugment:null,shopReady:false,augmentsReady:false,round,...extra}});
const work=(child:any)=>child.postMessage.mock.calls.findLast((args:any[])=>args[0]?.type==='evaluate')[0];
beforeEach(()=>{vi.useFakeTimers();state.children=[];});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
describe('latest-state forecast service',()=>{
  it('keeps the pre-combat result through casualties and resumes dispatch on planning',()=>{
    const service=createBattleService(()=>{});
    service.update({...status('3-1'),matchId:'game'});
    vi.advanceTimersByTime(120);
    const worker=state.children[0],req=work(worker);
    worker.emit('message',{type:'result',id:req.id,forecast:{...emptyBattleForecast('pre-combat'),phase:'ready'}});
    service.update({...status('3-2'),matchId:'game',fight:{active:true,at:100}});
    vi.advanceTimersByTime(500);
    expect(service.snapshot().message).toBe('pre-combat');
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    service.update({...status('3-2'),matchId:'game',fight:{active:false,at:500}});
    vi.advanceTimersByTime(120);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    service.dispose();
  });
  it('dispatches the equipped frame immediately when it arrives after combat starts',()=>{
    const service=createBattleService(()=>{});
    service.update({...status('3-1'),matchId:'game'});
    vi.advanceTimersByTime(120);
    const child=state.children[0],start=Date.now();
    service.update({...status('3-2'),matchId:'game',fight:{active:true,at:start}});
    expect(child.postMessage).toHaveBeenCalledTimes(1);
    service.update({...status('3-2'),matchId:'game',fight:{active:true,at:start},clientBattle:{at:Date.now(),boards:{}}});
    vi.advanceTimersByTime(120);
    expect(work(child).request.round).toBe('3-2');
    expect(child.postMessage).toHaveBeenCalledTimes(2);
    service.dispose();
  });
  it('correlates stale and current results with their own dispatch clocks without allowing diagnostic failures to alter scheduling',()=>{
    const events:Record<string,unknown>[]=[],service=createBattleService(()=>{},e=>{events.push(e);});
    service.update(status('3-1'));vi.advanceTimersByTime(120);const child=state.children[0],first=work(child);
    vi.advanceTimersByTime(500);service.update(status('3-2'));vi.advanceTimersByTime(120);const second=work(child);
    expect(Object.keys(second).sort()).toEqual(['id','request','type']);
    child.emit('message',{type:'result',id:first.id,forecast:emptyBattleForecast('stale')});
    expect(events.find(e=>e.event==='result'&&e.id===first.id)).toMatchObject({accepted:false,elapsedMs:620,currentId:second.id});expect(service.snapshot().message).not.toBe('stale');
    child.emit('message',{type:'result',id:second.id,forecast:emptyBattleForecast('new')});expect(events.find(e=>e.event==='result'&&e.id===second.id)).toMatchObject({accepted:true,elapsedMs:0});
    expect(service.snapshot().message).toBe('new');
    service.dispose();const broken=createBattleService(()=>{},()=>{throw Error('diagnostic only');});expect(()=>{broken.update(status('3-1'));vi.advanceTimersByTime(120);}).not.toThrow();broken.dispose();
  });
  it('does not reschedule an unchanged request',()=>{
    const service=createBattleService(()=>{});service.update(status('3-1'));vi.advanceTimersByTime(120);service.update(status('3-1'));vi.advanceTimersByTime(120);
    expect(state.children[0].postMessage).toHaveBeenCalledTimes(1);service.dispose();
  });
  it('recovers a crashed child even if the game state itself has not changed',()=>{
    const service=createBattleService(()=>{});service.update(status('3-1'));vi.advanceTimersByTime(120);const first=state.children[0];
    first.emit('exit',1);expect(service.snapshot().phase).toBe('error');
    vi.advanceTimersByTime(499);expect(state.children).toHaveLength(1);vi.advanceTimersByTime(1);expect(state.children).toHaveLength(2);
    const next=work(state.children[1]);state.children[1].emit('message',{type:'result',id:next.id,forecast:{...emptyBattleForecast('ok'),phase:'ready'}});
    expect(service.snapshot()).toMatchObject({phase:'ready',message:'ok'});service.dispose();
  });
  it('keeps the previous result of the same round visible while recomputing',()=>{
    const pushes:any[]=[],service=createBattleService(v=>pushes.push(v));service.update(status('3-1'));vi.advanceTimersByTime(120);const child=state.children[0];
    child.emit('message',{type:'result',id:work(child).id,forecast:{...emptyBattleForecast('first'),phase:'ready',round:'3-1'}});
    service.update(status('3-1',{shopReady:true}));vi.advanceTimersByTime(120);
    expect(child.postMessage).toHaveBeenCalledTimes(2);expect(service.snapshot()).toMatchObject({phase:'ready',message:'first'});
    expect(pushes.some(p=>p.phase==='loading'&&pushes.indexOf(p)>pushes.findIndex(x=>x.message==='first'))).toBe(false);
    service.update(status('3-2'));expect(service.snapshot().phase).toBe('loading');service.dispose();
  });
  it('kills a hung worker and escalates the restart backoff until a real forecast arrives',()=>{
    const service=createBattleService(()=>{});service.update(status('3-1'));vi.advanceTimersByTime(120);
    const first=state.children[0];vi.advanceTimersByTime(29999);expect(first.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);expect(first.kill).toHaveBeenCalledTimes(1);first.emit('exit',null);
    vi.advanceTimersByTime(500);const second=state.children[1];
    second.emit('message',{type:'load-error',message:'EBUSY'});expect(second.kill).toHaveBeenCalled();
    second.emit('message',{type:'result',id:work(second).id,forecast:{...emptyBattleForecast('late error'),phase:'error'}});
    expect(service.snapshot().message).toContain('EBUSY');
    second.emit('exit',1);vi.advanceTimersByTime(1999);expect(state.children).toHaveLength(2);vi.advanceTimersByTime(1);expect(state.children).toHaveLength(3);
    const third=state.children[2];third.emit('message',{type:'result',id:work(third).id,forecast:{...emptyBattleForecast('ok'),phase:'ready'}});
    expect(service.snapshot().message).toBe('ok');third.emit('exit',1);vi.advanceTimersByTime(500);expect(state.children).toHaveLength(4);service.dispose();
  });
  it('rejects stale results and does not restart after disposal',()=>{
    const service=createBattleService(()=>{});service.update(status('3-1'));vi.advanceTimersByTime(120);const child=state.children[0],first=work(child);
    service.update(status('3-2'));child.emit('message',{type:'result',id:first.id,forecast:emptyBattleForecast('stale result')});
    expect(service.snapshot().message).not.toBe('stale result');service.dispose();child.emit('exit',1);vi.advanceTimersByTime(60000);expect(state.children).toHaveLength(1);
  });
});
