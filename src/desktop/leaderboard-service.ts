import { nativeImage } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { freshReader } from '../game/reader-freshness';
import { LeaderboardIdentity, leaderboardTextFrame, portraitRows, type LeaderboardWord } from '../recognition/leaderboard';
import type { ReaderStatus } from '../recognition/status';
import type { RerollResult } from './auto-reroll';

interface Reply { id: number; window?: string | null; bounds?:ReaderStatus['gameBounds']; words?: LeaderboardWord[]; error?: string; reroll?: RerollResult;
  strip?:{window:string;width:number;height:number;x:number;y:number;at:number;png:string} }

function channel() {
  return { worker: null as ChildProcessWithoutNullStreams | null, pending: new Map<number,(reply:Reply|null)=>void>(),
    failures: 0, retryAt: 0, replied: false };
}
const pollMs = 250;
function freshCapture(at: number) {
  const age = Date.now() - at;
  return age >= 0 && age < 1500;
}

export function createLeaderboardService(
  snapshot: () => ReaderStatus,
  changed: () => void,
  diagnostic: (detail: string) => void,
) {
  // The script processes lines serially. Start a second copy only when OCR is needed.
  const screen = channel(), ocr = channel();
  let stopped = false, capturing = false, serial = 0, lastOcr = -Infinity;
  let generation = 0, frameId = 0;
  let foreground: string | null = null, foregroundAt = 0;
  let bounds:ReaderStatus['gameBounds']=null;
  let state: ReaderStatus['opponentVision'] = undefined;
  const identity = new LeaderboardIdentity();
  let lastDiagnostic = '';
  // The tracker runs at 4 Hz; only push when rows move, plus a keep-alive well
  // inside the renderer's 6 s freshness window.
  let pushedRows = '', pushedAt = 0;
  function publishRows(next: NonNullable<ReaderStatus['opponentVision']>, verifyRoster?: string) {
    if (!next.rows.length) {
      if (state) { state = undefined; pushedRows = ''; changed(); }
      return;
    }
    const signature = `${next.round}|${JSON.stringify(next.rows)}`;
    const push = signature !== pushedRows || next.at - pushedAt >= 2000;
    // Recheck changed locations after the asynchronous capture. A steady frame
    // should not require cloning the entire native reader snapshot twice.
    if (push && verifyRoster && roster(snapshot())?.key !== verifyRoster) { clear(foreground); return; }
    state = next;
    if (!push) return;
    pushedRows = signature; pushedAt = next.at; changed();
  }
  function report(value:string){
    if(value!==lastDiagnostic){lastDiagnostic=value;diagnostic(value);}
  }

  function clear(handle: string | null) {
    const wasVisible = handle !== foreground || !!state;
    generation++;
    lastOcr = -Infinity;
    foreground = handle;
    state = undefined; pushedRows = '';
    if (wasVisible) changed();
  }
  function backoff(target: ReturnType<typeof channel>) {
    target.retryAt = Date.now() + [3000, 5000, 10000, 30000][Math.min(Math.max(target.failures - 1, 0), 3)];
  }
  function disconnect(target: ReturnType<typeof channel>, child: ChildProcessWithoutNullStreams) {
    if (target.worker !== child) return;
    target.worker = null;
    for (const finish of target.pending.values()) finish(null);
    if (!target.replied) target.failures++;
    backoff(target);
    if (!stopped && target === screen) clear(null);
  }
  function startWorker(target: ReturnType<typeof channel>) {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // The script ships unsigned next to the app; without Bypass a Restricted/AllSigned
    // policy or the downloaded-file mark blocks it and the helper never answers.
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'leaderboard-reader.ps1')], {
      windowsHide: true,
    });
    target.worker = child; target.replied = false;
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', text => diagnostic(String(text).trim().slice(0, 1000)));
    createInterface({ input: child.stdout }).on('line', line => {
      if (target.worker !== child) return;
      try {
        const reply = JSON.parse(line) as Reply;
        const finish = target.pending.get(reply.id);
        if (!finish) return;
        target.replied = true;
        if (target === ocr && reply.error) {
          target.failures++;
          backoff(target);
        } else target.failures = 0;
        finish(reply);
      } catch { /* An invalid line cannot update the HUD. */ }
    });
    child.once('error', error => { diagnostic(error.message); disconnect(target, child); });
    child.once('exit', () => disconnect(target, child));
    return child;
  }

  function ask(request: { action: 'foreground' | 'recognize' | 'strip'; png?: string }
    | { action: 'reroll'; window: string; expires: number }) {
    const target = request.action === 'recognize' ? ocr : screen;
    const child = target.worker ?? startWorker(target);
    const id = ++serial;
    const limit = target === ocr ? 8000 : target.replied ? 3200 : 15000;
    return new Promise<Reply | null>(resolve => {
      function abort() {
        if (!target.pending.has(id)) return;
        // Do not let the next tick write to a timed-out child while awaiting exit.
        disconnect(target, child);
        child.kill();
      }
      const timer = setTimeout(abort, limit);
      function finish(reply: Reply | null) {
        clearTimeout(timer);
        target.pending.delete(id);
        resolve(reply);
      }
      target.pending.set(id, finish);
      child.stdin.write(JSON.stringify({ ...request, id }) + '\n', error => {
        if (error) abort();
      });
    });
  }

  let checkingWindow = false;
  async function checkForeground(capture = false) {
    if (checkingWindow || stopped || Date.now() < screen.retryAt) return;
    checkingWindow = true;
    try {
      const result = await ask({ action: 'foreground' });
      if (stopped) return;
      const handle = typeof result?.window === 'string' && /^\d+$/.test(result.window) ? result.window : null;
      foregroundAt = Date.now();
      bounds = handle ? result?.bounds ?? null : null;
      if (handle !== foreground) clear(handle);
      if (capture && handle && !capturing) void run(handle);
    } finally { checkingWindow = false; }
  }

  function roster(current: ReaderStatus) {
    if (!current.gameBounds || !freshReader(current)) return null;
    const players = current.tracker?.snapshot?.players ?? [];
    if (!players.some(p => p.isLocal && p.health > 0)) return null;
    const enemies = players.filter(player => !player.isLocal && player.health > 0)
      .map(player => ({ id: player.name, name: player.summoner, health: player.health }));
    if (!enemies.length) return null;
    const lobby = [foreground, current.matchId, ...players.map(p => p.name).sort()].join('|');
    const round = current.cards.round ?? null;
    const key = JSON.stringify([lobby, round, enemies]);
    return { lobby, round, enemies, key };
  }

  async function run(handle: string) {
    const epoch = generation;
    const active = () => !stopped && epoch === generation && foreground === handle;
    let id = frameId;
    try {
      const current = roster(snapshot());
      if (!current) { clear(handle); return; }
      const { lobby, round, enemies } = current;
      const started = Date.now();
      // Before the first binding, a strip has no consumer while OCR is unavailable.
      const canOcr = !ocr.pending.size && started >= ocr.retryAt && started - lastOcr >= 700;
      if (!canOcr && !identity.canTrack(enemies, lobby)) {
        if (state) clear(handle);
        return;
      }
      id = ++frameId;
      capturing = true;
      const capture = await ask({ action: 'strip' }).finally(() => { capturing = false; });
      if (!active()) return;
      const data = capture?.strip;
      if (!data || data.window !== handle || !freshCapture(data.at)) {
        if (capture?.error) report(capture.error);
        clear(handle);
        return;
      }
      const { width, height, at: capturedAt } = data;
      const cropped = nativeImage.createFromBuffer(Buffer.from(data.png, 'base64'));
      if (cropped.isEmpty()) { clear(handle); return; }
      const strip = { ...cropped.getSize(), x: data.x, y: data.y };
      const frame = { width, height, strip, pixels: cropped.toBitmap() };
      const captured = Date.now();
      const centers = portraitRows(frame);
      const tracked = identity.track(frame, enemies, lobby, centers);
      const vision = { round, at: capturedAt, candidates: [], message: '对手头像定位' };
      publishRows({ ...vision, rows: tracked }, current.key);
      if (!active() || !canOcr || (tracked.length === enemies.length && captured - lastOcr < 3500)) return;
      lastOcr = captured;
      const textFrame = leaderboardTextFrame(frame, centers);
      if (!textFrame) {
        report('游戏画面未定位到对手头像');
        return;
      }
      const enlargement = Math.max(2, Math.ceil(2160 / height));
      const readable = nativeImage.createFromBitmap(textFrame.pixels, { width: textFrame.width, height: textFrame.height })
        .resize({ width: textFrame.width * enlargement, height: textFrame.height * enlargement, quality: 'best' });
      const ocrStart = Date.now();
      const text = await ask({ action: 'recognize', png: readable.toPNG().toString('base64') });
      const ocrMs = Date.now() - ocrStart;
      if (!active() || !text || !freshCapture(capturedAt)) return;
      if (text.error) { report(text.error); return; }
      if (!text.words) return;
      const verified = await ask({ action: 'foreground' });
      if (!active()) return;
      if (verified?.window !== handle) { clear(null); return; }
      foregroundAt = Date.now();
      if (!freshCapture(capturedAt) || roster(snapshot())?.key !== current.key) return;
      // A slow OCR can teach us the face, but only the latest frame can place it.
      const rows = identity.read(textFrame.map(text.words, enlargement), frame, enemies, lobby, centers);
      report(`匹配 ${rows.length}/${enemies.length}，抓图解码 ${captured-started}ms，OCR 往返 ${ocrMs}ms`);
      if (id === frameId && Date.now() - capturedAt < pollMs) publishRows({ ...vision, rows });
    } catch (error) {
      diagnostic(String(error));
      if (active() && id === frameId) clear(handle);
    }
  }

  const timer = setInterval(() => { void checkForeground(true); }, pollMs);
  void checkForeground();
  return {
    async pressD(): Promise<RerollResult> {
      if (stopped || !screen.worker || !foreground || Date.now() - foregroundAt >= 3500) return 'failed';
      // Only foreground/capture requests share the input pipe. Never queue
      // behind those, but a stalled OCR worker cannot delay the shop.
      if (screen.pending.size) return 'busy';
      const result = await ask({ action: 'reroll', window: foreground, expires: Date.now() + 100 });
      return result?.reroll ?? 'failed';
    },
    /** False once the helper repeatedly failed to start (e.g. blocked PowerShell). */
    available: () => screen.failures < 3,
    foreground: () => foreground !== null && Date.now() - foregroundAt < 3500,
    bounds:()=>foreground!==null && Date.now()-foregroundAt<3500 ? bounds : null,
    state: () => state && freshCapture(state.at) ? state : undefined,
    dispose() {
      stopped = true;
      clearInterval(timer);
      for (const target of [screen, ocr]) {
        for (const finish of target.pending.values()) finish(null);
        target.worker?.kill();
      }
    },
  };
}
