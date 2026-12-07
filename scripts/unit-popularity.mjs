#!/usr/bin/env node
/** Precompute MetaTFT hero order once per sync, so the tracker does not bundle
 * the 1.4 MB comps file. The order is games-weighted appearance across comps. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function buildUnitPopularity(root) {
  const file = path.join(root, 'data', 'metatft-comps.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const set = Object.keys(raw.sets ?? {})
    .map(Number).filter(Number.isFinite).sort((a, b) => b - a)[0];
  const comps = raw.sets?.[String(set)] ?? [];
  const weights = new Map();
  let total = 0;
  for (const comp of comps) {
    const games = Number(comp.games) || 0;
    total += games;
    for (const unit of comp.units ?? []) {
      if (!unit?.character_id) continue;
      weights.set(unit.character_id, (weights.get(unit.character_id) ?? 0) + games);
    }
  }
  const order = [...weights.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
  const payload = {
    set,
    source: 'data/metatft-comps.json (games-weighted comp presence)',
    generatedAt: new Date().toISOString(),
    order,
  };
  fs.writeFileSync(path.join(root, 'data', 'unit-popularity.json'), JSON.stringify(payload, null, 2) + '\n');
  return { set, units: order.length, comps: comps.length, games: total };
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const root = path.resolve(import.meta.dirname, '..');
  console.log(JSON.stringify(buildUnitPopularity(root)));
}
