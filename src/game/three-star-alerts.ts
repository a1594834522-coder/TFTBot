import type { RosterPlayer } from './roster';
import { normalizeShopHero, shopCatalog } from './shop-mechanics';

const eligible = new Map(shopCatalog.filter(hero => hero.cost === 4 || hero.cost === 5)
  .map(hero => [hero.character_id, hero.display_name]));

export function threeStarAlerts(player: RosterPlayer) {
  if (player.isLocal || player.health <= 0) return [];
  const holdings = new Map<string, { id: string; name: string; copies: number; completed: boolean }>();
  for (const champion of player.champions) {
    const id = normalizeShopHero(champion.name);
    const name = eligible.get(id);
    if (!name) continue;
    const row = holdings.get(id) ?? { id, name, copies: 0, completed: false };
    row.copies += champion.copies;
    row.completed ||= champion.levels.some(level => level >= 3);
    holdings.set(id, row);
  }
  return [...holdings.values()]
    .filter(row => row.copies >= 7 && !row.completed)
    .sort((a, b) => b.copies - a.copies || a.id.localeCompare(b.id))
    .map(({ id, name, copies }) => ({ id, name, copies, partial: player.coverage !== 'full' }));
}
