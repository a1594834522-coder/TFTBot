import { describe, expect, it } from 'vitest';
import { leaderboardStrip, leaderboardTextFrame, LeaderboardIdentity, type LeaderboardWord } from '../src/recognition/leaderboard';

const players = [
  { id: 'a#1', name: '林北丶', health: 81 },
  { id: 'b#2', name: '妖residue', health: 81 },
];

function frame(faces: Array<{ y: number; shade: number; rim?: 'low-health' | 'eliminated' }>) {
  const width = 1920, height = 1080;
  const strip = leaderboardStrip(width, height);
  const pixels = Buffer.alloc(strip.width * strip.height * 4);
  for (const { y, shade, rim } of faces) {
    const centerX = width - height * .036;
    for (let py = y - 33; py <= y + 33; py++) for (let x = Math.floor(centerX) - 33; x <= centerX + 33; x++) {
      const distance = Math.hypot(x - centerX, py - y);
      const offset = ((py - strip.y) * strip.width + x - strip.x) * 4;
      if (distance < 20) pixels.set([shade, shade, rim === 'low-health' ? 220 : shade, 255], offset);
      else if (!rim && distance >= 21 && distance <= 26) pixels.set([21, 49, 226, 255], offset);
      else if (rim && distance >= 28 && distance <= 31) pixels.set([40, 116, 145, 255], offset);
    }
  }
  return { width, height, strip, pixels };
}

function word(value: ReturnType<typeof frame>, text: string, y: number, health = false): LeaderboardWord {
  return { text, y: y - value.strip.y - 5, x: value.width - value.strip.x - (health ? 91 : 160), width: 25, height: 10 };
}

describe('opponent portrait binding', () => {
  it('learns live identity, handles tied health and tracks the correct portrait after reorder', () => {
    const resolver = new LeaderboardIdentity();
    const first = frame([{ y: 300, shade: 45 }, { y: 400, shade: 180 }]);
    const evidence = [word(first, '林北、', 300), word(first, '女residue', 400), word(first, '81', 400, true)];
    expect(resolver.read(evidence, first, players, 'a').map(p => p.id)).toEqual(['a#1']);
    expect(resolver.read(evidence, first, players, 'a').map(p => p.id)).toEqual(['a#1', 'b#2']);
    const swapped = frame([{ y: 300, shade: 180 }, { y: 400, shade: 45 }]);
    const fast=resolver.track(swapped,players,'a');
    expect(fast.map(row=>row.id)).toEqual(['b#2','a#1']);
    expect(resolver.track(frame([{y:300,shade:45},{y:400,shade:45}]),players,'a')).toEqual([]);
    expect(resolver.track(swapped,players,'another lobby')).toEqual([]);
    const result = resolver.read([], swapped, players, 'a');
    expect(result.find(row => row.id === 'a#1')!.y).toBeGreaterThan(result.find(row => row.id === 'b#2')!.y);
    expect(resolver.read([], frame([]), players, 'a')).toEqual([]);
    expect(resolver.read([], swapped, players.slice(0, 1), 'a').map(row => row.id)).toEqual(['a#1']);
    expect(resolver.read([], swapped, players, 'new-game')).toEqual([]);
  });

  it('uses a name strip only when the opponent portrait ring is visible', () => {
    const hidden = frame([]);
    const wordBehindPanel = word(hidden, '林北', 300);
    expect(leaderboardTextFrame(hidden)).toBeNull();
    expect(new LeaderboardIdentity().read([wordBehindPanel], hidden, players, 'a')).toEqual([]);
    const visible = frame([{ y: 300, shade: 45 }]);
    const atlas = leaderboardTextFrame(visible)!;
    expect(atlas.map([{text:'林北',x:24,y:30,width:60,height:10}], 2)[0])
      .toMatchObject({text:'林北',x:12,width:30,height:5});
  });

  it('locates the small gold rim when the red health arc is gone and skips eliminated portraits', () => {
    const visible = frame([{ y: 300, shade: 80, rim: 'low-health' }, { y: 400, shade: 180, rim: 'eliminated' }]);
    expect(leaderboardTextFrame(visible)).not.toBeNull();
    const words = [word(visible, '林北', 300), word(visible, '妖residue', 400)];
    expect(new LeaderboardIdentity().read(words, visible, players, 'a').map(row => row.id)).toEqual(['a#1']);
  });

  it('resolves the one remaining portrait only after two complete, consistent observations', () => {
    const resolver = new LeaderboardIdentity();
    const visible = frame([{ y: 300, shade: 40 }, { y: 400, shade: 100 }, { y: 500, shade: 200 }]);
    const fullRoster = [...players, { id: 'c#3', name: '第三位', health: 81 }];
    const words = [word(visible, '林北', 300), word(visible, '妖residue', 400)];
    expect(resolver.read(words, visible, fullRoster, 'a').map(p => p.id)).toEqual(['a#1', 'b#2']);
    expect(resolver.read(words, visible, fullRoster, 'a').map(p => p.id)).toEqual(['a#1', 'b#2', 'c#3']);
  });
});
