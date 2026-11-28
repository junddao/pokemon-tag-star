import type { TagWithScore } from './data.ts';
import type { Tag } from './types.ts';
import type { Basket } from './store.ts';
import { moveOf } from './battle/moves.ts';
import { SPECIES_TYPES, TYPE_NAMES, typeEffectiveness, type PokemonType } from './pokemon-types.ts';

/**
 * 보스로 고를 수 있는 ★5·★6 태그. 탄으로 먼저 거른 뒤 이름으로 합친다.
 * 같은 포켓몬이 여러 탄에 나오면 사용자가 고른 탄의 태그가 먼저다.
 */
export function bossOptions<T extends Tag>(tags: T[], stage: number | 'all'): T[] {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    if (tag.rarity < 5 || !SPECIES_TYPES[tag.name]) return false;
    if (stage !== 'all' && tag.stage !== stage) return false;
    if (seen.has(tag.name)) return false;
    seen.add(tag.name);
    return true;
  });
}

export interface Recommendation {
  tag: TagWithScore;
  move: string;
  attackType: PokemonType;
  multiplier: number;
  owned: boolean;
}

export function bossWeaknesses(defenders: readonly PokemonType[]) {
  return TYPE_NAMES.map((type) => ({ type, multiplier: typeEffectiveness(type, defenders) }))
    .filter(({ multiplier }) => multiplier > 1)
    .sort((a, b) => b.multiplier - a.multiplier);
}

/** 보스 이름을 기준으로 보유 태그를 먼저 정렬한다. 같은 포켓몬은 추천 3마리에 한 번만 넣는다. */
export function recommendAgainstBoss(
  tags: TagWithScore[], bossName: string, owned: Basket, movesByTag: Readonly<Record<string, string>>,
): Recommendation[] {
  const defenders = SPECIES_TYPES[bossName];
  if (!defenders) return [];

  return tags.flatMap((tag) => {
    if (tag.name === bossName) return [];
    const move = movesByTag[tag.no];
    const attack = moveOf(move);
    if (!attack) return [];
    const multiplier = typeEffectiveness(attack.type, defenders);
    if (multiplier <= 1) return [];
    return [{ tag, move, attackType: attack.type, multiplier, owned: (owned[tag.no] ?? 0) > 0 }];
  }).sort((a, b) =>
    Number(b.owned) - Number(a.owned)
    || b.multiplier - a.multiplier
    || b.tag.rarity - a.tag.rarity
    || b.tag.score.tp - a.tag.score.tp
    || a.tag.no.localeCompare(b.tag.no)
  );
}

export function topThree(recommendations: Recommendation[]): Recommendation[] {
  const seen = new Set<string>();
  return recommendations.filter(({ tag }) => {
    if (seen.has(tag.name)) return false;
    seen.add(tag.name);
    return true;
  }).slice(0, 3);
}
