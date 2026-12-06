import { desktopCapturer, nativeImage } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { freshReader } from '../game/shop-availability';
import { LeaderboardIdentity, leaderboardStrip, leaderboardTextFrame, type LeaderboardWord } from '../recognition/leaderboard';
import type { ReaderStatus } from '../recognition/status';

interface Reply { id: number; window?: string | null; words?: LeaderboardWord[]; error?: string }

export function createLeaderboardService(
  snapshot: () => ReaderStatus,
  changed: () => void,
  diagnostic: (detail: string) => void,
) {
  let worker: ChildProcessWithoutNullStreams | null = null;
  let pending: { id: number; finish: (reply: Reply | null) => void } | null = null;
  let stopped = false, busy = false, serial = 0, retryAt = 0, lastImage = 0;
  let foreground: string | null = null, foregroundAt = 0;
  let state: ReaderStatus['opponentVision'] = undefined;
  const identity = new LeaderboardIdentity();

  function clear(handle: string | null) {
    const wasVisible = foreground !== null || !!state;
    foreground = handle;
    state = undefined;
    if (wasVisible) changed();
  }
  function startWorker() {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'leaderboard-reader.ps1')], {
      windowsHide: true,
    });
    worker = child;
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', text => diagnostic(String(text).trim().slice(0, 1000)));
    createInterface({ input: child.stdout }).on('line', line => {
      if (worker !== child) return;
      try {
        const reply = JSON.parse(line) as Reply;
        if (pending?.id === reply.id) pending.finish(reply);
      } catch { /* An invalid line cannot update the HUD. */ }
    });
    function disconnected() {
      if (worker !== child) return;
      worker = null;
      pending?.finish(null);
      retryAt = Date.now() + 3000;
      if (!stopped) clear(null);
    }
    child.once('error', error => { diagnostic(error.message); disconnected(); });
    child.once('exit', disconnected);
    return child;
  }

  function ask(request: { action: 'foreground' | 'recognize'; png?: string }) {
    const child = worker ?? startWorker();
    const id = ++serial;
    return new Promise<Reply | null>(resolve => {
      const timer = setTimeout(() => { child.kill(); finish(null); }, 3200);
      function finish(reply: Reply | null) {
        clearTimeout(timer);
        if (pending?.id === id) pending = null;
        resolve(reply);
      }
      pending = { id, finish };
      child.stdin.write(JSON.stringify({ ...request, id }) + '\n', error => {
        if (error) { child.kill(); finish(null); }
      });
    });
  }

  async function run() {
    if (busy || stopped || Date.now() < retryAt) return;
    busy = true;
    try {
      const result = await ask({ action: 'foreground' });
      if (stopped) return;
      const handle = typeof result?.window === 'string' && /^\d+$/.test(result.window) ? result.window : null;
      foregroundAt = Date.now();
      if (handle !== foreground) { clear(handle); changed(); }
      const current = snapshot(), bounds = current.gameBounds;
      if (!handle || !bounds || !freshReader(current)) {
        if (state) { state = undefined; changed(); }
        return;
      }
      if (Date.now() - lastImage < 850) return;
      lastImage = Date.now();
      const players = current.tracker?.snapshot?.players ?? [];
      if (!players.some(p => p.isLocal && p.health > 0)) return;
      const enemies = players.filter(player => !player.isLocal && player.health > 0)
        .map(player => ({ id: player.name, name: player.summoner, health: player.health }));
      if (!enemies.length) return;
      const scale = Math.min(1, 1440 / bounds.height, 3200 / bounds.width);
      const size = { width: Math.round(bounds.width * scale), height: Math.round(bounds.height * scale) };
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: size, fetchWindowIcons: false });
      const image = sources.find(source => source.id.split(':')[1] === handle && source.name.trim() === 'TFT')?.thumbnail;
      if (!image || image.isEmpty()) return;
      const { width, height } = image.getSize();
      if (height < 480 || Math.abs(width / height - bounds.width / bounds.height) > .035) return;
      const strip = leaderboardStrip(width, height);
      const cropped = image.crop(strip);
      const frame = { width, height, strip, pixels: cropped.toBitmap() };
      const textFrame = leaderboardTextFrame(frame);
      if (!textFrame) {
        if (state) { state = undefined; changed(); }
        return;
      }
      const enlargement = Math.max(2, Math.ceil(2160 / height));
      const readable = nativeImage.createFromBitmap(textFrame.pixels, { width: textFrame.width, height: textFrame.height })
        .resize({ width: textFrame.width * enlargement, height: textFrame.height * enlargement, quality: 'best' });
      const text = await ask({ action: 'recognize', png: readable.toPNG().toString('base64') });
      if (stopped || foreground !== handle) return;
      const verified = await ask({ action: 'foreground' });
      if (stopped) return;
      if (verified?.window !== handle) { clear(null); return; }
      foregroundAt = Date.now();
      const latest = snapshot();
      const lobby = (value: ReaderStatus) => (value.tracker?.snapshot?.players ?? []).map(p => p.name).sort().join('|');
      if (latest.cards.round !== current.cards.round || lobby(latest) !== lobby(current)) return;
      if (text?.error) diagnostic(text.error);
      const words = text?.words ? textFrame.map(text.words, enlargement) : undefined;
      const rows = words ? identity.read(words, frame, enemies,
        handle + '|' + lobby(current)) : [];
      state = { round: current.cards.round ?? null, at: lastImage, rows, candidates: [], message: '对手头像定位' };
      changed();
    } catch (error) {
      diagnostic(String(error));
      if (state) { state = undefined; changed(); }
    } finally { busy = false; }
  }

  const timer = setInterval(() => void run(), 300);
  void run();
  return {
    foreground: () => foreground !== null && Date.now() - foregroundAt < 3500,
    state: () => state && Date.now() - state.at < 2600 ? state : undefined,
    dispose() {
      stopped = true;
      clearInterval(timer);
      pending?.finish(null);
      worker?.kill();
    },
  };
}
