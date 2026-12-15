import { describe, expect, it, vi } from 'vitest';
import * as roster from '../src/game/roster';
import live from './fixtures/native-scoreboard-s19.json';
import { createOriginalRecognition, decodeOriginalInfo } from '../src/recognition/original-events';
import { dataset } from '../src/game/tft-data';
import { bundledAugmentTiers } from '../src/game/metatft-augments';

// Synthetic packets matching recovered contracts; these are not claimed as live game captures.
const packet = (key: string, value: unknown) => JSON.stringify({ type: 'info', category: 'game_info', key, value: typeof value === 'string' ? value : JSON.stringify(value) });
const heroes = dataset.characters.slice(0, 5).map(c => ({ name: c.character_id }));
const choices = Object.fromEntries(bundledAugmentTiers.augments.slice(0, 3).map((a, i) => [`augment_${i + 1}`, { name: a.id }]));
describe('原版原生识别协议的 TS 接入', () => {
  it('商店帧立即回调，缺槽和显式 Sold 即使外观相同也不能合并', () => {
    const ready:boolean[]=[];
    const reader=createOriginalRecognition(Date.now,()=>ready.push(reader.view().shopReady));
    const offer={slot_1:heroes[0],slot_2:heroes[1],slot_3:heroes[2],slot_4:heroes[3]};
    const sold={...offer,slot_5:{name:'Sold'}};
    for(const value of [offer,sold,sold,offer])reader.accept(packet('tft_shop',value));
    expect(ready).toEqual([false,true,true,false]);
  });
  it('八人持牌在连续读和商店更新时只聚合一次，隔离读者，过期后重新聚合', () => {
    let time = 0;
    const reader = createOriginalRecognition(() => time);
    reader.accept(packet('tft_roster', live.roster));
    reader.accept(packet('tft_board', live.board));
    reader.accept(packet('tft_bench', live.bench));
    const build = vi.spyOn(roster, 'buildSnapshot');
    try {
      expect(reader.acceptScoreboard(live.frame)).toBeNull();
      const first = reader.tracker().snapshot!;
      const expected = structuredClone(first);
      first.players[0].champions[0].items.push('污染');
      first.players[0].champions[0].levels.length = 0;
      first.players[0].placements![0].name = '污染';
      first.ownedByName['污染'] = 1;
      const rows = reader.view().scoreboardPlayers!;
      rows[0].champions[0].name = '污染';
      expect(reader.view().scoreboardPlayers![0].champions[0].name).toBe(live.frame.players[0].champions[0].id);
      for (let i = 0; i < 10; i++) {
        reader.accept(packet('tft_shop', heroes));
        expect(reader.tracker().snapshot).toEqual(expected);
        expect(reader.tracker().snapshot).toEqual(expected);
      }
      expect(build).toHaveBeenCalledTimes(1);
      time = 12001;
      expect(reader.tracker().snapshot?.players.filter(p => p.coverage === 'full')).toHaveLength(1);
      expect(build).toHaveBeenCalledTimes(2);
    } finally { build.mockRestore(); }
  });
  it('同名棋子合并装备不改写原始明细，消费者不能污染下次读取', () => {
    const reader = createOriginalRecognition();
    reader.accept(packet('tft_roster', [{summoner:'甲',health:100}]));
    reader.accept(packet('players_info', [{summoner:'甲',champions:[
      {name:'甲',level:1,items:['A'],extra:{value:1}}, {name:'甲',level:1,items:['B']},
    ]}]));
    const player = reader.tracker().snapshot!.players[0];
    expect(player.champions[0].items).toEqual(['A','B']);
    player.champions[0].items.push('污染');
    (player.placements![0].extra as {value:number}).value = 2;
    reader.accept(packet('tft_roster', [{summoner:'甲',health:95}]));
    const next = reader.tracker().snapshot!.players[0];
    expect(next.champions[0].items).toEqual(['A','B']);
    expect(next.placements![0]).toMatchObject({items:['A'],extra:{value:1}});
  });
  it('接受真实协议形式的 UTF-8 字节流，商店保留槽位并映射当前英雄中文名', () => {
    const reader = createOriginalRecognition();
    expect(reader.accept(new TextEncoder().encode(packet('tft_shop', heroes)))).toBe(true);
    expect(reader.view().shopReady).toBe(true);
    expect(reader.view().shop.map(c => c?.name)).toEqual(dataset.characters.slice(0, 5).map(c => c.display_name));
  });
  it('海克斯三选一通过 ID 关联中文名和 MetaTFT 评级', () => {
    const reader = createOriginalRecognition(); reader.accept(packet('tft_augments', choices));
    expect(reader.view().augmentsReady).toBe(true);
    expect(reader.view().augments.map(c => c?.rating)).toEqual(bundledAugmentTiers.augments.slice(0, 3).map(a => a.rating));
    // Official Chinese names can be Latin (e.g. “Drop II”); require the localized name, never a raw ID.
    expect(reader.view().augments.map(c => c?.name)).toEqual(bundledAugmentTiers.augments.slice(0, 3).map(a => a.name));
    expect(reader.view().augments.every(c => c!.name && !/^(?:DA_|TFT)/.test(c!.name) && c!.name !== '名称待更新')).toBe(true);
  });
  it('未识别 ID、历史英雄和不完整槽位不能被当作可决策状态', () => {
    const reader = createOriginalRecognition(); reader.accept(packet('tft_shop', [{ name: 'TFT18_Tristana' }, ...heroes.slice(1)]));
    expect(reader.view().shopReady).toBe(false);
    expect(reader.view().shop[0]).toMatchObject({ known: false, name: '未识别英雄' });
    reader.accept(packet('tft_augments', { ...choices, augment_2: { name: 'unknown' } }));
    expect(reader.view().augmentsReady).toBe(false);
  });
  it('应用新评级时立即更新当前卡片，重连后继续使用新快照', () => {
    const reader = createOriginalRecognition();
    reader.accept(packet('tft_augments', choices));
    const updated = bundledAugmentTiers.augments.slice(0, 3).map((card, i) => ({ ...card, rating: (['D', 'C', 'B'] as const)[i] }));
    reader.setAugmentTiers(updated);
    expect(reader.view().augments.map(card => [card?.id, card?.rating])).toEqual(updated.map(card => [card.id, card.rating]));
    expect(reader.view().augmentsReady).toBe(true);
    reader.reset();
    reader.accept(packet('tft_augments', choices));
    expect(reader.view().augments.map(card => card?.rating)).toEqual(['D', 'C', 'B']);
  });
  it('选择后和空帧清理旧海克斯，断开后清理全部状态', () => {
    const reader = createOriginalRecognition(); reader.accept(packet('tft_augments', choices));
    reader.accept(packet('tft_picked_augment', bundledAugmentTiers.augments[0].id));
    expect(reader.view().pickedAugment?.known).toBe(true);
    expect(reader.view().augments).toEqual([]);
    reader.accept(packet('tft_augments', {}));
    expect(reader.view().augments).toEqual([null, null, null]);
    reader.reset(); expect(reader.view().pickedAugment).toBeNull();
  });
  it('坏 JSON、错误类别和超出五槽的商店不覆盖上一有效帧', () => {
    const reader = createOriginalRecognition(); reader.accept(packet('tft_shop', heroes)); const before = reader.view();
    for (const bad of ['{bad', JSON.stringify({ type: 'info', category: 'other', key: 'tft_shop', value: '[]' }), packet('tft_shop', [...heroes, heroes[0]])]) expect(reader.accept(bad)).toBe(false);
    expect(reader.view()).toEqual(before);
    expect(decodeOriginalInfo(new Uint8Array([0xff]))).toBeNull();
  });
});
