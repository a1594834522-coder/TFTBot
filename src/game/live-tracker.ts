import type { ReaderStatus } from '../recognition/status';
import { overlayModel } from './overlay-model';
import { normalizeShopHero, shopCatalog } from './shop-mechanics';
import { dataset } from './tft-data';
import { shopAvailability } from './shop-availability';

const names = new Map(shopCatalog.map(hero => {
  const champion = dataset.characterById(hero.character_id);
  const base = champion?.display_name ?? hero.character_id;
  const shared = shopCatalog.some(other => other.character_id !== hero.character_id && other.display_name === base);
  const origin = shared && champion?.trait_ids[0] ? dataset.trait(champion.trait_ids[0])?.display_name : undefined;
  return [hero.character_id, origin ? `${base} · ${origin}` : base];
}));

/** How much of a unit's pool other players hold: none (free), a third (contested) or
 * two thirds (heavy), both rounded down to whole copies (4-cost pool 10 → 3 / 6).
 * The tracker shows free and light alike (pale green); null when the lobby
 * holdings are incomplete, so missing data never shows as uncontested. */
export type ContestLevel = 'free' | 'light' | 'contested' | 'heavy';
export function contestLevel(othersCopies: number, pool: number): ContestLevel {
  if (othersCopies <= 0) return 'free';
  if (othersCopies >= Math.max(1, Math.floor(pool * 2 / 3))) return 'heavy';
  if (othersCopies >= Math.max(1, Math.floor(pool / 3))) return 'contested';
  return 'light';
}

export function liveTracker(status: ReaderStatus | null, pinned: string[], now = Date.now()) {
  const model = overlayModel(status, now);
  const players = model.fresh ? status?.tracker?.snapshot?.players.filter(p => p.health > 0) ?? [] : [];
  const hasHoldings = model.complete || players.some(player => player.placements !== undefined);
  const rosters = players.map(player => {
    const owned = new Map<string, number>();
    for (const champion of player.champions) {
      const id = normalizeShopHero(champion.name);
      owned.set(id, (owned.get(id) ?? 0) + champion.copies);
    }
    return { player, owned };
  });
  const rows = model.pool.map(row => {
    const id = row.champion;
    const holders = rosters.flatMap(({ player, owned }) => {
      const copies = owned.get(id);
      return copies ? [{ id: player.name, name: player.summoner, local: !!player.isLocal, copies }] : [];
    });
    const own = holders.find(holder => holder.local)?.copies ?? 0;
    const tracked = pinned.includes(id);
    const others = holders.reduce((sum, holder) => sum + (holder.local ? 0 : holder.copies), 0);
    return {
      id, name: names.get(id) ?? id, cost: row.cost ?? 0,
      pool: row.pool, others, contest: model.complete && row.pool > 0 ? contestLevel(others, row.pool) : null,
      remaining: model.complete ? row.remaining : undefined,
      taken: hasHoldings ? row.owned : undefined,
      availability: shopAvailability(status, id, now), own, holders, tracked,
    };
  });
  const focus = rows.filter(card => card.tracked || card.own === 2 || card.own === 8)
    .sort((a, b) => Number(b.tracked) - Number(a.tracked) || b.own - a.own || b.cost - a.cost)
    .slice(0, 6);
  const error = status?.phase === 'error' ? status.message
    : !model.complete && status?.scoreboard?.phase === 'error' ? status.scoreboard.message : null;
  const boardOnly = status?.transport === 'client-stats' && model.fresh;
  const benches = players.filter(p=>p.coverage==='full').length;
  return { complete: model.complete, hasHoldings, rows, focus, error, boardOnly, benches, alive:players.length };
}
