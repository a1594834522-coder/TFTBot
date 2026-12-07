import {expect,it} from 'vitest';
import data from '../data/unit-popularity.json';
import {unitPopularity} from '../src/game/unit-popularity';
import {CURRENT_SET} from '../src/game/current-season';

it('预计算的 MetaTFT 出场率顺序与当前赛季一致且保持轻量',()=>{
  expect(data.set).toBe(CURRENT_SET);
  expect(data.order.length).toBeGreaterThan(20);
  expect(new Set(data.order).size).toBe(data.order.length);
  expect(JSON.stringify(data).length).toBeLessThan(20000);
  const rates=unitPopularity();
  expect(rates.size).toBe(data.order.length);
  const first=rates.get(data.order[0])!,last=rates.get(data.order[data.order.length-1])!;
  expect(first).toBeGreaterThan(last);
  expect(unitPopularity(CURRENT_SET+1).size).toBe(0);
});
