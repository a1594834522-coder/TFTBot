export const ORIGINAL_SCOREBOARD_CHANNEL='{CAB1E425-C0D0-407F-B6AF-CE68E4274079}';
export interface ScoreboardSession {stop():void}
export interface ScoreboardModule {start(channel:string,callback:(error:unknown,result:unknown)=>void):ScoreboardSession}
/** The original tgd page calls tft.start(channel, callback), then GEP.sgd(JSON channel). */
export function createScoreboardReader(options:{
  module:ScoreboardModule;
  invoke(method:string,value:unknown):Promise<{success:boolean;message:string}>;
  frame(value:unknown):void;
  status(phase:'waiting'|'receiving'|'error'|'stopped',message:string):void;
  delayMs?:number;
  retryMs?:number;
  channel?:string;
}) {
  // overlay_x64 keeps its first sgd connection for the lifetime of the game.
  // A new random channel after an assistant restart silently disconnects the reader.
  const channel=options.channel??ORIGINAL_SCOREBOARD_CHANNEL,retryMs=options.retryMs??6000;
  let disposed=false,receiving=false,generation=0,session:ScoreboardSession|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined,restart:ReturnType<typeof setTimeout>|undefined,attempts=0,restarts=0,lastError='';
  const report=(phase:Parameters<typeof options.status>[0],message:string)=>{if(!disposed)options.status(phase,message);};
  async function attach(epoch:number){
    if(disposed||epoch!==generation)return;
    try{
      const result=await options.invoke('sgd',channel);
      if(disposed||epoch!==generation||receiving)return;
      if(!result.success)throw new Error(result.message||'GEP 尚未准备好记分板通道');
      if(!lastError)report('waiting','全场记牌通道已连接，等待记分板快照');
    }catch(error){
      if(disposed||epoch!==generation||receiving)return;
      lastError=(error as Error)?.message??String(error);
      if(++attempts>=10){report('error',lastError);return;}
      timer=setTimeout(()=>attach(epoch),2000);
    }
  }
  /** tft.node reports "TFTScoreboardViewModel was not found" while the game is still
   * loading its scoreboard. Reopen the addon instead of losing benches for the match. */
  function failed(error:unknown){
    receiving=false;
    const message=(error as Error)?.message??String(error);
    if(message!==lastError){lastError=message;report('error',message);}
    if(disposed||restart||restarts>=4)return;
    restarts++;restart=setTimeout(()=>{restart=undefined;reopen();},retryMs);
  }
  function reopen(){
    if(disposed)return;
    generation++; // Invalidate callbacks before stop(), which can itself call back.
    if(timer)clearTimeout(timer);timer=undefined;
    try{session?.stop();}catch{}
    session=undefined;attempts=0;lastError='';
    report('waiting','正在重新连接原版全场记牌模块');
    start();
  }
  function start(){
    if(disposed)return;
    const epoch=generation;
    try{
      session=options.module.start(channel,(error,result)=>{
        if(disposed||epoch!==generation)return;
        if(error){failed(error);return;}
        if(!result)return;
        options.frame(result);
        // Forward empty frames to clear stale armies, but keep recovery pending.
        const rows=(result as {players?:unknown}).players;
        if(!Array.isArray(rows)||!rows.length)return;
        if(restart){clearTimeout(restart);restart=undefined;}
        if(attempts && timer){clearTimeout(timer);timer=undefined;attempts=0;}
        restarts=0;lastError='';
        if(!receiving){receiving=true;report('receiving','正在接收全场记分板持牌');}
      });
      timer=setTimeout(()=>attach(epoch),options.delayMs??1000);
    }catch(error){failed(error);}
  }
  report('waiting','正在连接原版全场记牌模块，首次建立索引需要等待');
  start();
  return {stop(){if(disposed)return;disposed=true;if(timer)clearTimeout(timer);if(restart)clearTimeout(restart);try{session?.stop();}finally{options.status('stopped','全场记牌通道已停止');}}};
}
