import {utilityProcess,type UtilityProcess} from 'electron';
import path from 'node:path';
import type {ReaderStatus} from '../recognition/status';
import {battleRequest,freshClientBattle,emptyBattleForecast,type BattleForecast,type BattleRequest,type OpponentPrior} from '../game/battle-forecast';

/** Latest-state-only scheduling. Model work never blocks the native reader or UI event loop. */
export function createBattleService(publish:(forecast:BattleForecast)=>void,diagnostic?:(event:Record<string,unknown>)=>void){
  let child:UtilityProcess|null=null,current=emptyBattleForecast(),disposed=false;
  let request:BattleRequest|null=null,key='',sentKey='',serial=0,pendingId=0;
  let requestGame:string|undefined,requestAt=0;
  let crashes=0,retryAt=0,loadFailure='';
  let timer:ReturnType<typeof setTimeout>|null=null,watchdog:ReturnType<typeof setTimeout>|null=null;
  /** A warm inference takes a few ms; no answer within this window means a hung worker. */
  const HUNG_MS=30000;
  function clearWatchdog(){if(watchdog){clearTimeout(watchdog);watchdog=null;}}
  const started=new Map<number,number>();
  const trace=(event:string,data:Record<string,unknown>={})=>{try{diagnostic?.({event,...data});}catch{/* Diagnostics never stop forecast updates. */}};
  function set(value:BattleForecast){current=value;publish(structuredClone(current));}
  function spawn(){
    if(child||disposed)return;
    const worker=utilityProcess.fork(path.join(__dirname,'battle-worker.cjs'),[],{serviceName:'TFTBot battle model',stdio:'pipe'});child=worker;
    trace('worker-start');
    if(diagnostic)worker.stderr?.on('data',chunk=>trace('worker-stderr',{text:String(chunk).slice(0,16000)}));
    worker.on('message',message=>{
      if(disposed||child!==worker)return;
      if(message?.type==='result')trace('result',{id:message.id,currentId:pendingId,accepted:message.id===pendingId&&sentKey===key,elapsedMs:started.has(message.id)?Date.now()-started.get(message.id)!:null,phase:message.forecast?.phase});
      else trace('worker-message',{type:message?.type,id:message?.id,message:message?.message,version:message?.version});
      if(message?.type==='result'&&message.id===pendingId&&sentKey===key){
        // A "loading" answer only proves the process is alive; the real result follows.
        if(message.forecast?.phase!=='loading')clearWatchdog();
        // Only a real forecast proves recovery; error answers after a load failure must not reset the backoff.
        if(message.forecast?.phase==='ready'){crashes=0;retryAt=0;loadFailure='';}
        else if(loadFailure)return;
        set(message.forecast);
      }
      else if(message?.type==='load-error'){
        // Model IO can fail transiently (antivirus lock, slow disk): restart the worker with backoff.
        loadFailure='胜率模型加载失败：'+message.message;
        set({...emptyBattleForecast(loadFailure),phase:'error'});
        worker.kill();
      }
    });
    worker.on('exit',code=>{
      if(disposed||child!==worker)return;child=null;sentKey='';pendingId=++serial;clearWatchdog();
      retryAt=Date.now()+[500,2000,10000,30000][Math.min(crashes++,3)];
      trace('worker-exit',{code,retryAt});
      set({...emptyBattleForecast(loadFailure?`${loadFailure}，正在重试`:`计算进程已退出 (${code})，正在恢复`),phase:'error'});
      if(!timer&&request)timer=setTimeout(dispatch,retryAt-Date.now());
    });
  }
  function dispatch(){
    timer=null;if(disposed||!request)return;
    if(Date.now()<retryAt){timer=setTimeout(dispatch,retryAt-Date.now());return;}
    spawn();if(!child||key===sentKey)return;
    pendingId=++serial;sentKey=key;started.set(pendingId,Date.now());if(started.size>64)started.delete(started.keys().next().value!);
    trace('dispatch',{id:pendingId,round:request.round});
    if(!showingRound(request.round))set({...emptyBattleForecast('正在计算'),phase:'loading',round:request.round,weightSource:request.weightSource});
    child.postMessage({type:'evaluate',id:pendingId,request});
    clearWatchdog();const worker=child;
    watchdog=setTimeout(()=>{watchdog=null;if(child===worker&&!disposed){trace('worker-hung',{id:pendingId});worker.kill();}},HUNG_MS);
  }
  function idle(reason:string){sentKey='';pendingId=++serial;clearWatchdog();if(timer){clearTimeout(timer);timer=null;}set(emptyBattleForecast(reason));}
  /** Keep the previous numbers of the same round visible while the next board is computed; blanking
   * them on every bench move made the badges flicker to "—". */
  const showingRound=(round:string|null)=>current.phase==='ready'&&current.round===round;
  return {
    /** Start the worker ahead of the first board so model loading overlaps game start-up. */
    warm(){if(!disposed&&Date.now()>=retryAt)spawn();},
    snapshot:()=>structuredClone(current),
    update(status:ReaderStatus,prior?:OpponentPrior){
      if(disposed)return;
      if(status.phase==='receiving' && status.matchId && status.fight?.active && !freshClientBattle(status.clientBattle,Date.now())){
        if(request && requestGame===status.matchId)return;
        if(status.lastFrameAt===null || status.lastFrameAt>status.fight.at){
          if(key){key='';request=null;idle('等待下一次备战棋盘');}
          return;
        }
      }
      let next:BattleRequest|null;
      try{next=battleRequest(status,Date.now(),prior);}catch{next=null;}
      // Combat transitions briefly expose an empty/partial local army while the
      // planning board is being rebuilt. Holding the previous request for a few
      // seconds stops the win rate from swinging between ~5% and ~95%.
      if(next&&request&&requestGame===status.matchId&&request.round===next.round){
        const before=request.local.units.length,after=next.local.units.length,since=Date.now()-requestAt;
        if(after===0&&before>0&&since<5000){trace('hold-empty-local',{before,since});return;}
        if(after*2<before&&since<5000){trace('hold-shrink',{before,after,since});return;}
      }
      const nextKey=next?JSON.stringify(next):'';
      if(nextKey===key && requestGame===status.matchId)return;
      if(!next){
        // A transient null request (combat cleanup, scoreboard frame gap) must
        // not blank the visible percentages; expire the stale hold after 5 s.
        if(request&&Date.now()-requestAt<5000){trace('hold-missing');return;}
        key='';request=null;idle('等待场上棋盘');return;
      }
      trace('invalidate',{id:pendingId,round:next.round,hasBoard:true,localUnits:next.local.units.length,
        targets:next.targets.map(t=>[t.id,t.board?.units.length??null])});
      key=nextKey;request=next;requestGame=status.matchId;requestAt=Date.now();
      // A new round invalidates the visible numbers immediately; within a round the
      // last result stays until the new one arrives (a few ms later).
      if(!showingRound(next.round))set({...emptyBattleForecast('正在更新局面'),phase:'loading',round:next.round,weightSource:next.weightSource});
      if(!timer)timer=setTimeout(dispatch,120);
    },
    dispose(){disposed=true;clearWatchdog();if(timer)clearTimeout(timer);timer=null;if(child){const worker=child;child=null;try{worker.postMessage('stop');}catch{worker.kill();}const t=setTimeout(()=>worker.kill(),1500);worker.once('exit',()=>clearTimeout(t));}},
  };
}
