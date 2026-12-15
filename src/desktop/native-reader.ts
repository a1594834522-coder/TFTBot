import { utilityProcess, type UtilityProcess } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from 'node:process';
import type { RatedAugment } from '../game/metatft-augments';
import { createOriginalRecognition, ORIGINAL_TFT_CHANNEL, SCOREBOARD_TTL_MS } from '../recognition/original-events';
import type { ReaderStatus } from '../recognition/status';
import { prepareOriginalAssets } from './original-assets';

/** A read-only subscriber. Loading/injecting the original game provider is a separate prerequisite. */
export function createNativeReader(onChange: (status: ReaderStatus) => void, options: { channel?: string; testMode?: boolean; cacheRoot: string; onShop?: () => void; onPacket?: (payload: Uint8Array, accepted: boolean) => void; onNativeLog?: (message: string) => void }) {
  const reducer = createOriginalRecognition(Date.now, options.onShop);
  let process: UtilityProcess | null = null;
  let disposed = false;
  let lastFrameAt: number | null = null;
  let frames = 0, scoreboardFrames = 0;
  let scoreboardStatus = '';
  let scoreboardProcess:UtilityProcess|null=null;
  let scoreboardGeneration=0,scoreboardCrashes=0;
  let scoreboardRetry:ReturnType<typeof setTimeout>|null=null;
  let scoreboardExpiry:ReturnType<typeof setTimeout>|null=null;
  let scoreboard:NonNullable<ReaderStatus['scoreboard']>={phase:'stopped',message:'全场记牌尚未启动',frames:0,lastFrameAt:null};
  let gameBounds: ReaderStatus['gameBounds'] = null;
  let nativeWindowAt: number | undefined;
  let phase: ReaderStatus['phase'] = 'stopped';
  let message = '未连接原版采集';
  let closing: Promise<void> = Promise.resolve();
  let generation = 0;
  /** Overlapping starts share one asset preparation instead of writing the same cache files twice. */
  let preparing: Promise<string> | null = null;
  // Auto-recovery: restart a crashed or silent collector with backoff while the
  // user still wants it running. `stop()` clears `wanted`.
  let wanted = false, crashes = 0, restartTimer: ReturnType<typeof setTimeout> | null = null;
  let heard = 0, watchdog: ReturnType<typeof setInterval> | null = null, stableTimer: ReturnType<typeof setTimeout> | null = null;
  // Frame bursts (rerolls, board rebuilds) are coalesced into one push per window.
  const PUBLISH_INTERVAL = 100;
  let publishTimer: ReturnType<typeof setTimeout> | null = null, publishedAt = 0;
  /** New kernels inject libowgameevents.dll; error 126 means the cached plugin set is incomplete. */
  const dependencyHint = (detail: string) => /GEP 加载失败|error 126|错误 126/i.test(detail)
    ? `${detail}；新版 GEP 依赖 libowgameevents.dll（旧版为 libowgameevents64.dll），请确认 Amumu 插件包完整后重连`
    : detail;
  const snapshot = (): ReaderStatus => {
    if(scoreboard.phase==='receiving' && scoreboard.lastFrameAt!==null && Date.now()-scoreboard.lastFrameAt>SCOREBOARD_TTL_MS)scoreboard={...scoreboard,phase:'waiting',message:'全场快照已过期，等待更新'};
    return { phase, message, transport: 'original-native', testMode: !!options.testMode, frames, lastFrameAt,
      cards: reducer.view(), scoreboard: { ...scoreboard }, tracker: reducer.tracker(),
      gameBounds: gameBounds && { ...gameBounds }, nativeWindowAt: gameBounds ? nativeWindowAt : undefined };
  };
  /** Lifecycle changes go out immediately; data updates go through `publishSoon`. */
  const publish = () => {
    if (publishTimer) { clearTimeout(publishTimer); publishTimer = null; }
    if (!disposed) { publishedAt = Date.now(); onChange(snapshot()); }
  };
  const publishSoon = () => {
    if (publishTimer || disposed) return;
    publishTimer = setTimeout(() => { publishTimer = null; publish(); }, Math.max(0, publishedAt + PUBLISH_INTERVAL - Date.now()));
  };
  function clearRecovery() {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
  }
  function scheduleRestart(reason: string) {
    if (disposed || !wanted || restartTimer) return;
    // Each restart relaunches the native service; stop after repeated failures.
    if (crashes >= 5) { message = `${reason}，多次自动重连失败，请手动重新连接采集`; publish(); return; }
    const delay = [1000, 3000, 10000, 30000][Math.min(crashes++, 3)];
    options.onNativeLog?.(`native-reader-restart ${reason}; retry in ${delay}ms`);
    message = `${reason}，${Math.round(delay / 1000)} 秒后自动重连`; publish();
    restartTimer = setTimeout(() => { restartTimer = null; if (!disposed && wanted) void start(); }, delay);
  }
  function clearScoreboard(){
    if(scoreboardExpiry){clearTimeout(scoreboardExpiry);scoreboardExpiry=null;}
    reducer.clearScoreboard();
  }
  // A silent feed has no next event to withdraw stale holdings from the HUD.
  function scheduleExpiry(){
    if(scoreboardExpiry)return;
    const at=reducer.scoreboardFrameAt();
    if(at===null)return;
    scoreboardExpiry=setTimeout(()=>{
      scoreboardExpiry=null;
      const next=reducer.scoreboardFrameAt();
      if(next===null)return;
      if(Date.now()-next<=SCOREBOARD_TTL_MS){scheduleExpiry();return;}
      clearScoreboard();publish();
    },Math.max(0,at+SCOREBOARD_TTL_MS+1-Date.now()));
  }
  function stopScoreboard(){
    if(scoreboardRetry){clearTimeout(scoreboardRetry);scoreboardRetry=null;}
    scoreboardGeneration++;const child=scoreboardProcess;scoreboardProcess=null;
    if(child){
      const timer=setTimeout(()=>child.kill(),2000);
      child.once('exit',()=>clearTimeout(timer));
      try{child.postMessage('stop');}catch{clearTimeout(timer);child.kill();}
    }
    clearScoreboard();scoreboard={phase:'stopped',message:'全场记牌已停止',frames:0,lastFrameAt:null};
  }
  function startScoreboard(file:string,worker:UtilityProcess,pid:number){
    stopScoreboard();const epoch=scoreboardGeneration;
    scoreboard={phase:'waiting',message:'正在启动独立记牌进程',frames:0,lastFrameAt:null};publish();
    const channelFile=Number.isSafeInteger(pid)&&pid>0?path.join(options.cacheRoot,`scoreboard-channel-${pid}.txt`):'';
    const calibrationFile=Number.isSafeInteger(pid)&&pid>0?path.join(options.cacheRoot,`scoreboard-calibration-${pid}.json`):'';
    let savedCalibration='';
    if(calibrationFile)void fs.readFile(calibrationFile,'utf8').then(text=>{
      if(disposed||epoch!==scoreboardGeneration||process!==worker)return;
      const record=JSON.parse(text);
      if(Date.now()-record.at<12*60*60*1000 && record.at<=Date.now()){reducer.restoreScoreboardCalibration(record.value);savedCalibration=JSON.stringify(reducer.scoreboardCalibration());}
    }).catch(()=>{});
    const child=utilityProcess.fork(path.join(__dirname,'scoreboard-worker.cjs'),[file,channelFile],{serviceName:'TFTBot scoreboard reader',stdio:'pipe'});scoreboardProcess=child;
    child.on('message',event=>{
      if(disposed||scoreboardProcess!==child||epoch!==scoreboardGeneration||process!==worker)return;
      if(event?.type==='invoke'){worker.postMessage({type:'scoreboard-invoke',id:`${epoch}:${event.id}`,method:event.method,value:event.value});return;}
      if(event?.type==='scoreboard-frame'){
        scoreboardFrames++;if(scoreboardFrames<=2)options.onNativeLog?.(`scoreboard-frame ${JSON.stringify(event.value).slice(0,24000)}`);
        const error=reducer.acceptScoreboard(event.value);
        scheduleExpiry();
        if(error){scoreboard={...scoreboard,phase:'waiting',message:error};}
        else {
          scoreboardCrashes=0;
          scoreboard={phase:'receiving',message:'正在接收全场持牌（已核对本方持牌）',frames:scoreboard.frames+1,lastFrameAt:reducer.scoreboardFrameAt()};
          const value=reducer.scoreboardCalibration(),text=JSON.stringify(value);
          if(calibrationFile && value && text!==savedCalibration){savedCalibration=text;void fs.writeFile(calibrationFile,JSON.stringify({at:Date.now(),value}),'utf8').catch(error=>options.onNativeLog?.(`scoreboard-calibration-cache ${error.message}`));}
        }
      }else if(event?.type==='scoreboard-status'){
        if(event.phase!=='receiving'){
          if(event.phase==='error'||event.phase==='stopped')clearScoreboard();
          const detail=String(event.message);
          scoreboard={...scoreboard,phase:event.phase,message:detail.includes('UE5 object walker initialization failed')?'原版记分板模块初始化失败；全场持牌尚不可用':detail};
        }
        const next=`scoreboard-status ${event.phase}: ${event.message}`;
        if(next!==scoreboardStatus){scoreboardStatus=next;options.onNativeLog?.(next);}
        if(event.phase==='receiving')return; // The frame already scheduled a push.
      }else return;
      publishSoon();
    });
    child.on('exit',code=>{
      if(scoreboardProcess!==child)return;scoreboardProcess=null;clearScoreboard();
      // Same game process and collector: restart the scoreboard reader with backoff.
      const delay=[1000,3000,10000,30000][Math.min(scoreboardCrashes++,3)];
      scoreboard={...scoreboard,phase:'error',message:`全场记牌进程已退出 (${code})，${Math.round(delay/1000)} 秒后重试`};publish();
      options.onNativeLog?.(`scoreboard-restart exit ${code}; retry in ${delay}ms`);
      scoreboardRetry=setTimeout(()=>{scoreboardRetry=null;if(!disposed&&process===worker&&epoch===scoreboardGeneration)startScoreboard(file,worker,pid);},delay);
    });
  }
  function stop() {
    wanted = false; crashes = 0; clearRecovery();
    stopScoreboard();
    generation++;
    const previous = process; process = null;
    if (previous) closing = new Promise<void>(resolve => {
      const timeout = setTimeout(() => { previous.kill(); resolve(); }, 2000);
      previous.once('exit', () => { clearTimeout(timeout); resolve(); });
      try { previous.postMessage('stop'); } catch { previous.kill(); clearTimeout(timeout); resolve(); }
    });
    gameBounds = null; reducer.reset(); frames = 0; lastFrameAt = null; phase = 'stopped'; message = '采集连接已停止'; publish();
  }
  async function start(): Promise<ReaderStatus> {
      if (disposed) return snapshot();
      if (process && phase === 'error') stop();
      wanted = true;
      if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
      // A newer start supersedes an in-flight one (generation check below), so a
      // stop()+start() during start-up can no longer leave the reader stopped.
      const epoch = ++generation;
      try {
        await closing;
        if (disposed || epoch !== generation || process) return snapshot();
        const override = options.testMode ? undefined : env.TFTBOT_AMUMU_RESOURCES?.trim();
        const resources = override ? path.resolve(override) : 'E:/amumu/resources';
        const host = path.join(resources, 'win64');
        const nativeFile = path.join(host, 'node-native.node');
        const serviceFile = path.join(host, 'amumu.exe');
        await fs.access(nativeFile);
        const pluginFile = options.testMode ? '' : await (preparing ??= prepareOriginalAssets(options.cacheRoot, resources).finally(() => { preparing = null; }));
        if (pluginFile) {
          await Promise.all([serviceFile, path.join(host, 'overlay_x64.dll'), path.join(host, 'overlay-helper_x64.exe')].map(file => fs.access(file)));
        }
        if (disposed || epoch !== generation) return snapshot();
        if (pluginFile) options.onNativeLog?.(`原版采集组件目录 ${resources}；插件缓存 ${path.dirname(pluginFile)}`);
        phase = 'waiting'; message = '正在启动原版原生采集服务'; publish();
        const worker = utilityProcess.fork(path.join(__dirname, 'native-reader-worker.cjs'), [nativeFile, options.channel ?? ORIGINAL_TFT_CHANNEL, pluginFile, serviceFile], { serviceName: 'TFTBot native reader', stdio: 'pipe' });
        process = worker; heard = Date.now();
        if (pluginFile) watchdog = setInterval(() => {
          // window-bounds arrives every 500 ms; 20 s of silence means a hung native call.
          if (process === worker && Date.now() - heard > 20000) { options.onNativeLog?.('native-reader-watchdog no heartbeat for 20s'); worker.kill(); }
        }, 5000);
        stableTimer = setTimeout(() => { if (process === worker) crashes = 0; }, 60000);
        // Provider readiness is per game process, independent of GEP event IPC reconnects.
        let source:{file:string;pid:number}|null=null;
        worker.on('message', event => {
          if (process !== worker) return;
          heard = Date.now();
          if(event?.type==='scoreboard-ready'){
            source={file:String(event.file),pid:Number(event.pid)};
            scoreboardCrashes=0;startScoreboard(source.file,worker,source.pid);
          }
          else if(event?.type==='scoreboard-stop'){source=null;stopScoreboard();publish();}
          else if(event?.type==='scoreboard-invoke-result'){
            const [epoch,id]=String(event.id).split(':');
            if(Number(epoch)===scoreboardGeneration)scoreboardProcess?.postMessage({...event,type:'invoke-result',id:Number(id)});
          }
          else if (event?.type === 'provider-log') { const message=String(event.message);console.log('[native-overlay]',message);options.onNativeLog?.(message); }
          else if (event?.type === 'window-bounds') {
            const b = event.bounds, next = b && ['x','y','width','height'].every(k => Number.isFinite(b[k])) && b.width > 0 && b.height > 0 ? {x:b.x,y:b.y,width:b.width,height:b.height} : null;
            nativeWindowAt = next ? heard : undefined;
            if (JSON.stringify(next) !== JSON.stringify(gameBounds)) { gameBounds = next; publishSoon(); }
          }
          else if (event?.type === 'frame' && event.payload instanceof Uint8Array) {
            const accepted = reducer.accept(event.payload); options.onPacket?.(event.payload, accepted);
            if (!accepted) return;
            const entering = phase !== 'receiving';
            frames++; lastFrameAt = Date.now(); phase = 'receiving'; message = options.testMode ? '协议测试数据 · 非真实对局' : '正在接收原版 GEP 事件';
            if (entering) publish(); else publishSoon();
          } else if (event?.type === 'connect') {
            phase = 'connected'; message = '原生 IPC 已连接，等待商店/海克斯事件';
            if(source && !scoreboardProcess && !scoreboardRetry)startScoreboard(source.file,worker,source.pid);
            else publish();
          }
          else if (event?.type === 'disconnect') { stopScoreboard(); gameBounds = null; reducer.reset(); lastFrameAt = null; phase = 'waiting'; message = '原版采集已断开，等待重连'; publish(); }
          else if (event?.type === 'error') { source=null;stopScoreboard(); gameBounds = null; reducer.reset(); lastFrameAt = null; phase = 'error'; message = dependencyHint(String(event.message)); publish(); }
          else if (event?.type === 'provider-status') {
            if (event.reset || event.error) { source=null;stopScoreboard();gameBounds = null; reducer.reset(); lastFrameAt = null; }
            if (phase === 'error' && !event.error) return;
            if (event.error) phase = 'error';
            else if(event.reset)phase='waiting';
            message = dependencyHint(String(event.message)); console.log('[native-provider]', message); publish();
          }
        });
        worker.on('exit', code => {
          if (process !== worker) return;
          clearRecovery(); stopScoreboard(); process = null; gameBounds = null; reducer.reset(); lastFrameAt = null; phase = 'error'; message = `原生采集进程已退出 (${code})`; publish();
          scheduleRestart(`原生采集进程已退出 (${code})`);
        });
        return snapshot();
      } catch (error) { if (!disposed && epoch === generation) { phase = 'error'; message = (error as Error).message; publish(); } return snapshot(); }
  }
  return {
    snapshot,
    start,
    stop,
    setAugmentTiers(augments: readonly RatedAugment[]) { reducer.setAugmentTiers(augments); publish(); },
    async dispose() { disposed = true; stop(); await closing; },
  };
}
