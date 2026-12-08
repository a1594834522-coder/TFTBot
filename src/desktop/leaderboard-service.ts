import { nativeImage } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { freshReader } from '../game/shop-availability';
import { LeaderboardIdentity, leaderboardTextFrame, type LeaderboardWord } from '../recognition/leaderboard';
import type { ReaderStatus } from '../recognition/status';

interface Reply { id: number; window?: string | null; bounds?:ReaderStatus['gameBounds']; words?: LeaderboardWord[]; error?: string;
  strip?:{window:string;width:number;height:number;x:number;y:number;at:number;png:string} }

export function createLeaderboardService(
  snapshot: () => ReaderStatus,
  changed: () => void,
  diagnostic: (detail: string) => void,
) {
  let worker: ChildProcessWithoutNullStreams | null = null;
  const pending = new Map<number,(reply:Reply|null)=>void>();
  let stopped = false, busy = false, serial = 0, retryAt = 0, lastOcr = 0;
  // Consecutive helper failures without a single reply. After a few, the helper is
  // treated as unavailable so the HUD falls back to the native window bounds.
  let failures = 0, replied = false;
  let foreground: string | null = null, foregroundAt = 0;
  let bounds:ReaderStatus['gameBounds']=null;
  let state: ReaderStatus['opponentVision'] = undefined;
  const identity = new LeaderboardIdentity();
  let lastDiagnostic = '';
  // The tracker runs at 4 Hz; only push when rows move, plus a keep-alive well
  // inside the renderer's 6 s freshness window.
  let pushedRows = '', pushedAt = 0;
  function publishRows(next: NonNullable<ReaderStatus['opponentVision']>) {
    state = next;
    const signature = `${next.round}|${JSON.stringify(next.rows)}`;
    if (signature === pushedRows && next.at - pushedAt < 2000) return;
    pushedRows = signature; pushedAt = next.at; changed();
  }
  function report(value:string){
    if(value!==lastDiagnostic){lastDiagnostic=value;diagnostic(value);}
  }

  function clear(handle: string | null) {
    const wasVisible = handle !== foreground || !!state;
    foreground = handle;
    state = undefined; pushedRows = '';
    if (wasVisible) changed();
  }
  function startWorker() {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // The script ships unsigned next to the app; without Bypass a Restricted/AllSigned
    // policy or the downloaded-file mark blocks it and the helper never answers.
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'leaderboard-reader.ps1')], {
      windowsHide: true,
    });
    worker = child; replied = false;
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', text => diagnostic(String(text).trim().slice(0, 1000)));
    createInterface({ input: child.stdout }).on('line', line => {
      if (worker !== child) return;
      try {
        const reply = JSON.parse(line) as Reply;
        if (!replied) { replied = true; failures = 0; }
        pending.get(reply.id)?.(reply);
      } catch { /* An invalid line cannot update the HUD. */ }
    });
    function disconnected() {
      if (worker !== child) return;
      worker = null;
      for(const finish of pending.values())finish(null);
      if (!replied) failures++;
      retryAt = Date.now() + [3000, 5000, 10000, 30000][Math.min(Math.max(failures - 1, 0), 3)];
      if (!stopped) clear(null);
    }
    child.once('error', error => { diagnostic(error.message); disconnected(); });
    child.once('exit', disconnected);
    return child;
  }

  function ask(request: { action: 'foreground' | 'recognize' | 'strip'; png?: string }) {
    const child = worker ?? startWorker();
    const id = ++serial;
    // The first reply waits for Add-Type/WinRT start-up; OCR can be slow on weak CPUs.
    // Killing the shared helper on a slow OCR would also blank the foreground check.
    const limit = !replied ? 15000 : request.action === 'recognize' ? 8000 : 3200;
    return new Promise<Reply | null>(resolve => {
      const timer = setTimeout(() => { if (request.action === 'recognize' && replied) finish(null); else { child.kill(); finish(null); } }, limit);
      function finish(reply: Reply | null) {
        clearTimeout(timer);
        pending.delete(id);
        resolve(reply);
      }
      pending.set(id,finish);
      child.stdin.write(JSON.stringify({ ...request, id }) + '\n', error => {
        if (error) { child.kill(); finish(null); }
      });
    });
  }

  let checkingWindow=false;
  async function checkForeground(){
    if(checkingWindow || stopped || Date.now()<retryAt)return;
    checkingWindow=true;
    try {
      const result = await ask({ action: 'foreground' });
      if (stopped) return;
      const handle = typeof result?.window === 'string' && /^\d+$/.test(result.window) ? result.window : null;
      foregroundAt = Date.now();
      bounds = handle ? result?.bounds ?? null : null;
      if (handle !== foreground) clear(handle);
    }finally{checkingWindow=false;}
  }
  async function run() {
    if (busy || stopped || Date.now() < retryAt) return;
    busy = true;
    try {
      const handle=foreground;
      const current = snapshot(), bounds = current.gameBounds;
      if (!handle || !bounds || !freshReader(current)) {
        if (state) { state = undefined; pushedRows = ''; changed(); }
        return;
      }
      const players = current.tracker?.snapshot?.players ?? [];
      if (!players.some(p => p.isLocal && p.health > 0)) return;
      const enemies = players.filter(player => !player.isLocal && player.health > 0)
        .map(player => ({ id: player.name, name: player.summoner, health: player.health }));
      if (!enemies.length) return;
      const started=Date.now(),capture=await ask({action:'strip'});
      const data=capture?.strip;
      if(stopped || !data || data.window!==handle || foreground!==handle){
        if(capture?.error)report(capture.error);
        if(state){state=undefined;pushedRows='';changed();}return;
      }
      const {width,height,at:capturedAt}=data;
      const cropped=nativeImage.createFromBuffer(Buffer.from(data.png,'base64'));
      if(cropped.isEmpty())return;
      const strip={...cropped.getSize(),x:data.x,y:data.y};
      const frame = { width, height, strip, pixels: cropped.toBitmap() };
      const captured=Date.now();
      const lobby = (value: ReaderStatus) => (value.tracker?.snapshot?.players ?? []).map(p => p.name).sort().join('|');
      const lobbyKey=handle+'|'+lobby(current);
      const tracked=identity.track(frame,enemies,lobbyKey);
      publishRows({round:current.cards.round??null,at:capturedAt,rows:tracked,candidates:[],message:'对手头像定位'});
      if(captured-lastOcr<(tracked.length===enemies.length?3500:700))return;
      lastOcr=captured;
      const textFrame = leaderboardTextFrame(frame);
      if (!textFrame) {
        report('游戏画面未定位到对手头像');
        if (state) { state = undefined; pushedRows = ''; changed(); }
        return;
      }
      const enlargement = Math.max(2, Math.ceil(2160 / height));
      const readable = nativeImage.createFromBitmap(textFrame.pixels, { width: textFrame.width, height: textFrame.height })
        .resize({ width: textFrame.width * enlargement, height: textFrame.height * enlargement, quality: 'best' });
      const ocrStart=Date.now();
      const text = await ask({ action: 'recognize', png: readable.toPNG().toString('base64') });
      const ocrMs=Date.now()-ocrStart;
      if (stopped || foreground !== handle) return;
      const verified = await ask({ action: 'foreground' });
      if (stopped) return;
      if (verified?.window !== handle) { clear(null); return; }
      foregroundAt = Date.now();
      const latest = snapshot();
      if (latest.cards.round !== current.cards.round || lobby(latest) !== lobby(current)) return;
      if (text?.error) diagnostic(text.error);
      const words = text?.words ? textFrame.map(text.words, enlargement) : undefined;
      const rows = words ? identity.read(words, frame, enemies,
        lobbyKey) : [];
      report(`匹配 ${rows.length}/${enemies.length}，抓图解码 ${captured-started}ms，OCR 往返 ${ocrMs}ms`);
      publishRows({ round: current.cards.round ?? null, at: capturedAt, rows, candidates: [], message: '对手头像定位' });
    } catch (error) {
      diagnostic(String(error));
      if (state) { state = undefined; pushedRows = ''; changed(); }
    } finally { busy = false; }
  }

  const timer = setInterval(() => {void checkForeground();void run();}, 250);
  void checkForeground();
  return {
    /** False once the helper repeatedly failed to start (e.g. blocked PowerShell). */
    available: () => failures < 3,
    foreground: () => foreground !== null && Date.now() - foregroundAt < 3500,
    bounds:()=>foreground!==null && Date.now()-foregroundAt<3500 ? bounds : null,
    state: () => state && Date.now() - state.at < 1500 ? state : undefined,
    dispose() {
      stopped = true;
      clearInterval(timer);
      for(const finish of pending.values())finish(null);
      worker?.kill();
    },
  };
}
