import { expect, it } from 'vitest';
import { createOriginalRecognition } from '../src/recognition/original-events';
import { overlayModel } from '../src/game/overlay-model';
import type { ReaderStatus } from '../src/recognition/status';

// Contract examples, not recorded gameplay.
it('读取独立牌池事件、折算星级，并遵守暂停、清空和过期状态', () => {
  let now = 1000;
  const reader = createOriginalRecognition(() => now);
  const send = (cardTracker: unknown) => reader.accept(JSON.stringify({
    type: 'info', category: 'game_info', key: 'players_info',
    value: JSON.stringify([{ cardTracker }]),
  }));
  const model = () => {
    const status: ReaderStatus = {
      transport: 'original-native', phase: 'receiving', message: '',
      frames: 1, lastFrameAt: now, testMode: false,
      cards: reader.view(), tracker: reader.tracker(),
    };
    return overlayModel(status, now);
  };
  const pool = [{ name: 'DA_Varus19', level: 2 }, { name: 'DA_Varus19', level: 1 }];
  expect(send({ pool, poolComplete: true })).toBe(true);
  expect(model().complete).toBe(true);
  expect(model().pool.find(p => p.champion === 'DA_Varus19')?.owned).toBe(4);
  expect(reader.tracker().snapshot).toBeNull();
  now += 12001;
  expect(model().complete).toBe(false);
  send({ pool, poolComplete: true, poolPaused: true });
  expect(model().complete).toBe(false);
  send({ pool, poolComplete: false });
  expect(model().complete).toBe(false);
  send({ pool: [], poolComplete: true });
  expect(model().complete).toBe(true);
  expect(model().pool.every(p => p.owned === 0)).toBe(true);
  reader.reset();
  expect(model().complete).toBe(false);
});
