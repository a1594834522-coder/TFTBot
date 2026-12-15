import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { nativeImage } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLeaderboardService } from '../src/desktop/leaderboard-service';
import { createAutoReroll } from '../src/desktop/auto-reroll';
import { shopCatalog } from '../src/game/shop-mechanics';
import { leaderboardStrip } from '../src/recognition/leaderboard';
import type { ReaderStatus } from '../src/recognition/status';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:readline', () => ({ createInterface: ({ input }: { input: EventEmitter }) => input }));
vi.mock('electron', () => ({ nativeImage: {
  createFromBuffer: vi.fn(),
  createFromBitmap: () => ({ resize: () => ({ toPNG: () => Buffer.from('atlas') }) }),
} }));

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
const strip = leaderboardStrip(bounds.width, bounds.height);
function portrait(y: number) {
  const pixels = Buffer.alloc(strip.width * strip.height * 4);
  const center = bounds.width - bounds.height * .036;
  for (let dy = -26; dy <= 26; dy++) for (let dx = -26; dx <= 26; dx++) {
    const x = Math.round(center) + dx, radius = Math.hypot(x - center, dy);
    if (radius > 26) continue;
    const offset = ((y + dy - strip.y) * strip.width + x - strip.x) * 4;
    pixels.set(radius >= 21 ? [21, 49, 226, 255] : [80, 80, 80, 255], offset);
  }
  return pixels;
}
const top = portrait(300), bottom = portrait(500);
const words = [{ text: '林北', x: (strip.width - 160) * 2, y: 34, width: 50, height: 20 }];
type Request = { id: number; action: string; window?: string; expires?: number };
let service: ReturnType<typeof createLeaderboardService>;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100000); vi.clearAllMocks(); });
afterEach(() => { service.dispose(); vi.useRealTimers(); });

function setup(handle: string | null = '7') {
  const game = { handle, pixels: top, age: 0, hold: '', error: '', round: '3-1', health: 90, matchId: 'one' };
  const snapshot = vi.fn(() => ({
    phase: 'receiving', lastFrameAt: Date.now(), gameBounds: bounds,
    matchId: game.matchId, cards: { round: game.round },
    tracker: { snapshot: { players: [
      { name: 'me', isLocal: true, health: 100 },
      { name: 'a#1', summoner: '林北', health: game.health },
    ] } },
  } as ReaderStatus));
  vi.mocked(nativeImage.createFromBuffer).mockImplementation(() => ({
    isEmpty: () => false, getSize: () => strip, toBitmap: () => game.pixels,
  } as any));
  const requests: Request[] = [], children: Helper[] = [];
  // PowerShell reads one JSON line at a time. A held request stalls that process's entire queue.
  class Helper extends EventEmitter {
    stdout = new EventEmitter();
    stderr = { setEncoding: () => new EventEmitter() };
    kill = vi.fn(() => this.emit('exit', 1));
    queue: Request[] = [];
    stdin = Object.assign(new EventEmitter(), { write: (line: string) => {
      const request = JSON.parse(line);
      requests.push(request);
      this.queue.push(request);
      this.flush();
    } });
    flush() {
      while (this.queue.length && this.queue[0].action !== game.hold) {
        const { action, id } = this.queue.shift()!;
        const reply = action === 'foreground' ? { window: game.handle, bounds }
          : action === 'strip' ? { strip: { ...bounds, x: strip.x, y: strip.y,
            at: Date.now() - game.age, window: game.handle, png: 'YQ==' } }
          : action === 'reroll' ? { reroll: 'sent' } : game.error ? { error: game.error } : { words };
        this.stdout.emit('line', JSON.stringify({ id, ...reply }));
      }
    }
  }
  vi.mocked(spawn).mockImplementation(() => {
    const child = new Helper();
    children.push(child);
    return child as any;
  });
  const changed = vi.fn();
  service = createLeaderboardService(snapshot, changed, vi.fn());
  return { game, requests, snapshot, children, changed,
    release() { game.hold = ''; children.forEach(child => child.flush()); },
    count(action: string) { return requests.filter(request => request.action === action).length; },
  };
}

it('keeps 4 Hz foreground polling in the background without building reader snapshots', async () => {
  const { snapshot, count, game } = setup(null);
  await advance(10000);
  expect(count('foreground')).toBe(41);
  expect(count('strip')).toBe(0);
  expect(snapshot).toHaveBeenCalledTimes(0);
  game.handle = '7';
  await advance(250);
  expect(service.state()?.rows[0]?.id).toBe('a#1');
});

it('keeps shop checks and reroll responsive while the independent OCR worker is stalled', async () => {
  const { game, snapshot, count } = setup();
  game.hold = 'recognize';
  await advance(250);
  expect(count('recognize')).toBe(1);
  const [target, ...shop] = shopCatalog.slice(0, 6).map(c => ({ id: c.character_id, name: c.display_name, known: true }));
  const read = (): ReaderStatus => ({
    ...snapshot(), testMode: false, transport: 'original-native',
    cards: { shop, round: game.round, shopReady: true, gold: 10, augments: [], augmentsReady: false, pickedAugment: null },
  });
  const roll = createAutoReroll(read, service.foreground, service.pressD, vi.fn());
  roll.edit('target', target.id);
  roll.toggle();
  await advance(100);
  expect(count('reroll')).toBe(1);
  shop[0] = target;
  roll.onShop();
  await advance(3000);
  expect(roll.snapshot().phase).toBe('buying');
  expect(count('reroll')).toBe(1);
  roll.stop();
});

it('detects blur and return to the same window during OCR and discards its old reply', async () => {
  const { game, release, count } = setup();
  game.hold = 'recognize';
  await advance(250);
  expect(count('recognize')).toBe(1);
  game.handle = null;
  await advance(250);
  expect.soft(service.foreground()).toBe(false);
  expect.soft(service.state()).toBeUndefined();
  expect.soft(await service.pressD()).toBe('failed');
  expect(count('reroll')).toBe(0);
  game.handle = '7';
  game.pixels = bottom;
  await advance(250);
  expect(service.foreground()).toBe(true);
  release();
  await advance(0);
  expect(service.state()?.rows ?? []).toEqual([]);
  await advance(250);
  expect(service.state()?.rows[0]?.y).toBeGreaterThan(.45);
});

it('tracks the latest portrait while OCR is slow and never restores older coordinates', async () => {
  const { game, release, count } = setup();
  await advance(3500);
  expect(service.state()?.rows[0]?.y).toBeLessThan(.35);
  game.hold = 'recognize';
  await advance(250);
  expect(count('recognize')).toBe(2);
  game.pixels = bottom;
  await advance(500);
  expect.soft(service.state()?.rows[0]?.y).toBeGreaterThan(.45);
  release();
  await advance(0);
  expect(service.state()?.rows[0]?.y).toBeGreaterThan(.45);
});

it('uses a slow first OCR to learn the face but waits for a current frame to place it', async () => {
  const { game, release, count } = setup();
  game.hold = 'recognize';
  await advance(750);
  game.pixels = bottom;
  release();
  await advance(0);
  expect(service.state()).toBeUndefined();
  await advance(250);
  expect(service.state()?.rows[0]?.y).toBeGreaterThan(.45);
  expect(count('recognize')).toBe(1);
});

it.each([false, true])('isolates a hung OCR process and keeps input alive (delayed exit: %s)', async delayed => {
  const { game, count, children, requests } = setup();
  game.hold = 'recognize';
  await advance(250);
  if (delayed) children[1].kill.mockImplementation(() => true);
  await advance(8250);
  expect.soft(count('strip')).toBe(1); // No learned faces to track during first OCR.
  expect.soft(count('foreground')).toBe(35);
  expect.soft(count('recognize')).toBe(1);
  expect.soft(children[0].kill).not.toHaveBeenCalled();
  expect(service.foreground()).toBe(true);
  expect(await service.pressD()).toBe('sent');
  expect(requests.at(-1)).toMatchObject({ action: 'reroll', window: '7', expires: Date.now() + 100 });
  game.hold = '';
  await advance(3000);
  expect(service.state()?.rows[0]?.id).toBe('a#1');
});

it('rejects expired strips before decoding or learning any identity', async () => {
  const { game, count } = setup();
  game.age = 1600;
  await advance(250);
  expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
  expect(count('recognize')).toBe(0);
  game.age = 0;
  game.hold = 'recognize';
  await advance(250);
  expect(service.state()?.rows ?? []).toEqual([]);
});

it('clears eliminated rows immediately and rejects OCR from a previous match with the same names', async () => {
  const { game, release } = setup();
  game.hold = 'recognize';
  await advance(250);
  game.matchId = 'two';
  release();
  await advance(0);
  expect.soft(service.state()?.rows ?? []).toEqual([]);
  await advance(750);
  expect(service.state()?.rows[0]?.id).toBe('a#1');
  game.health = 0;
  await advance(250);
  expect(service.state()).toBeUndefined();
});

it('never queues D behind a capture and ignores late replies after disposal', async () => {
  const { game, release, count, changed } = setup();
  game.hold = 'strip';
  await advance(250);
  expect(await service.pressD()).toBe('busy');
  expect(count('reroll')).toBe(0);
  service.dispose();
  changed.mockClear();
  release();
  await advance(500);
  expect(changed).not.toHaveBeenCalled();
  expect(count('recognize')).toBe(0);
  expect(await service.pressD()).toBe('failed');
});

it('continues 4 Hz tracking of known faces when a refresh hangs', async () => {
  const { game, count, children } = setup();
  await advance(3500);
  game.hold = 'recognize';
  await advance(250);
  game.pixels = bottom;
  await advance(8250);
  expect(count('strip')).toBe(14 + 34);
  expect(count('recognize')).toBe(2);
  expect(children[1].kill).toHaveBeenCalledTimes(1);
  expect(service.state()?.rows[0]?.y).toBeGreaterThan(.45);
});

it('backs off after OCR is unavailable without affecting window detection or spamming empty rows', async () => {
  const { game, count, changed } = setup();
  game.error = 'Windows OCR is unavailable';
  await advance(3000);
  expect.soft(count('recognize')).toBe(1);
  expect.soft(count('strip')).toBe(1);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(service.foreground()).toBe(true);
  game.error = '';
  await advance(250);
  expect(service.state()?.rows[0]?.id).toBe('a#1');
});

it.each([50, 350])('rejects a strip delayed %i ms across a round change', async delay => {
  const { game, release, changed } = setup();
  await advance(250);
  expect(service.state()?.rows[0]?.id).toBe('a#1');
  const published: ReaderStatus['opponentVision'][] = [];
  changed.mockImplementation(() => published.push(service.state()));
  game.hold = 'strip';
  await advance(250);
  game.round = '3-2';
  game.pixels = bottom;
  await advance(delay);
  release();
  await advance(0);
  expect(published.filter(value => value?.round === '3-1')).toEqual([]);
  await advance(250);
  expect(service.state()).toMatchObject({ round: '3-2', rows: [{ id: 'a#1' }] });
});
