import type { ReaderStatus } from '../recognition/status';
import { overlayModel } from './overlay-model';
import { normalizeShopHero, shopCatalog } from './shop-mechanics';
import { dataset } from './tft-data';
import { freshReader, shopAvailabilityIndex } from './shop-availability';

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

function holdings(status: ReaderStatus | null, now: number) {
  const model = overlayModel(status, now);
  const players = model.fresh ? status?.tracker?.snapshot?.players.filter(p => p.health > 0) ?? [] : [];
  const hasHoldings = model.complete || players.some(player => player.placements !== undefined);
  type Holder = { id: string; name: string; local: boolean; copies: number };
  const byHero = new Map<string, Holder[]>();
  for (const player of players) {
    const owned = new Map<string, number>();
    for (const champion of player.champions) {
      const id = normalizeShopHero(champion.name);
      owned.set(id, (owned.get(id) ?? 0) + champion.copies);
    }
    for (const [id, copies] of owned) {
      if (!copies) continue;
      const list = byHero.get(id) ?? [];
      list.push({ id: player.name, name: player.summoner, local: !!player.isLocal, copies });
      byHero.set(id, list);
    }
  }
  const rows = model.pool.map(row => {
    const id = row.champion;
    const holders = byHero.get(id) ?? [];
    const own = holders.find(holder => holder.local)?.copies ?? 0;
    const others = holders.reduce((sum, holder) => sum + (holder.local ? 0 : holder.copies), 0);
    return {
      id, name: names.get(id) ?? id, cost: row.cost ?? 0,
      pool: row.pool, others, contest: model.complete && row.pool > 0 ? contestLevel(others, row.pool) : null,
      remaining: model.complete ? row.remaining : undefined,
      taken: hasHoldings ? row.owned : undefined,
      own, holders,
    };
  });
  const error = status?.phase === 'error' ? status.message
    : !model.complete && status?.scoreboard?.phase === 'error' ? status.scoreboard.message : null;
  const boardOnly = status?.transport === 'client-stats' && model.fresh;
  const benches = players.filter(p=>p.coverage==='full').length;
  return { complete: model.complete, hasHoldings, rows, error, boardOnly, benches, alive:players.length };
}

// IPC snapshots are immutable clones. Revisions can change on identical scoreboards
// and coincide across reader sources. Compare only fields used by holdings/overlayModel.
function sameHoldings(a: ReaderStatus, b: ReaderStatus, before: number, now: number) {
  if (a.transport !== b.transport || a.phase !== b.phase || a.message !== b.message ||
      a.scoreboard?.phase !== b.scoreboard?.phase || a.scoreboard?.message !== b.scoreboard?.message ||
      freshReader(a, before) !== freshReader(b, now)) return false;
  const pool = (s: ReaderStatus, at: number) => {
    const p = s.cards.poolHoldings;
    return p && at >= p.at && at - p.at <= 12000 ? p.units : undefined;
  };
  const first = pool(a, before), second = pool(b, now);
  if (first?.length !== second?.length || first?.some((c, i) =>
    c.name !== second![i].name || c.level !== second![i].level)) return false;
  const x = a.tracker?.snapshot, y = b.tracker?.snapshot;
  if (!x || !y) return x === y;
  const ids = Object.keys(x.ownedByName);
  return ids.length === Object.keys(y.ownedByName).length && ids.every(id => x.ownedByName[id] === y.ownedByName[id])
    && x.players.length === y.players.length && x.players.every((p, i) => {
      const q = y.players[i];
      return p.name === q.name && p.summoner === q.summoner && p.isLocal === q.isLocal &&
        (p.health > 0) === (q.health > 0) && p.coverage === q.coverage &&
        (p.placements !== undefined) === (q.placements !== undefined) &&
        p.champions.length === q.champions.length && p.champions.every((c, j) =>
          c.name === q.champions[j].name && c.copies === q.champions[j].copies);
    });
}

export function createTrackerHoldings() {
  let previous: { status: ReaderStatus | null; now: number; value: ReturnType<typeof holdings> } | undefined;
  return (status: ReaderStatus | null, now: number) => {
    if (previous?.status && status && sameHoldings(previous.status, status, previous.now, now)) return previous.value;
    const value = holdings(status, now);
    previous = { status, now, value };
    return value;
  };
}

export function trackerBook(data: ReturnType<typeof holdings>, pinned: string[], shop?: ReturnType<typeof shopAvailabilityIndex>) {
  const rows = data.rows.map(card => ({ ...card, tracked: pinned.includes(card.id), availability: shop?.get(card.id) ?? null }));
  const focus = rows.filter(card => card.tracked || card.own === 2 || card.own === 8)
    .sort((a, b) => Number(b.tracked) - Number(a.tracked) || b.own - a.own || b.cost - a.cost)
    .slice(0, 6);
  return { ...data, rows, focus };
}

export function liveTracker(status: ReaderStatus | null, pinned: string[], now = Date.now()) {
  return trackerBook(holdings(status, now), pinned, shopAvailabilityIndex(status, now));
}
