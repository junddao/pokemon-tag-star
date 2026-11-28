import { describe, expect, it } from 'vitest';
import { bossOptions, bossWeaknesses, recommendAgainstBoss } from '../src/lib/boss-recommendations.ts';
import type { TagWithScore } from '../src/lib/data.ts';
import { SPECIES_TYPES } from '../src/lib/pokemon-types.ts';
import { rarityLabel } from '../src/lib/rarity.ts';
import type { Rarity, Tag } from '../src/lib/types.ts';

function tag(no: string, name: string, stage: number, rarity: Rarity): Tag {
  return {
    no, name, stage, stageLabel: `스타태그 스타더스트 ${stage}탄`,
    rarity, rarityLabel: rarityLabel(rarity), sourceIdx: 0,
    images: { thumb: '', front: null, back: null },
  };
}

describe('보스 목록', () => {
  it('탄을 지정하면 그 탄의 보스만 남긴다', () => {
    const tags = [tag('1-1-001', '뮤츠', 1, 6), tag('2-1-001', '가이오가', 2, 6)];
    expect(bossOptions(tags, 2).map((t) => t.name)).toEqual(['가이오가']);
  });

  it('같은 포켓몬이 두 탄에 있으면 고른 탄의 태그를 남긴다', () => {
    const tags = [tag('1-2-009', '피카츄', 1, 5), tag('2-2-004', '피카츄', 2, 5)];
    expect(bossOptions(tags, 2).map((t) => t.no)).toEqual(['2-2-004']);
  });

  it("'전체'는 같은 포켓몬을 한 번만 보여준다", () => {
    const tags = [tag('1-2-009', '피카츄', 1, 5), tag('2-2-004', '피카츄', 2, 5)];
    expect(bossOptions(tags, 'all').map((t) => t.no)).toEqual(['1-2-009']);
  });

  it('★4 이하와 타입을 모르는 포켓몬은 뺀다', () => {
    const tags = [tag('2-3-001', '잠만보', 2, 4), tag('2-1-099', '없는포켓몬', 2, 6)];
    expect(bossOptions(tags, 2)).toEqual([]);
  });
});

describe('3탄 보스 공략', () => {
  it('지가르데의 얼음 4배 약점을 먼저 표시한다', () => {
    expect(bossWeaknesses(SPECIES_TYPES['지가르데'])).toEqual([
      { type: '얼음', multiplier: 4 }, { type: '드래곤', multiplier: 2 }, { type: '페어리', multiplier: 2 },
    ]);
  });

  it('포켓몬 타입과 기술 타입이 다른 태그를 실제 기술로 추천하며 보유 태그를 우선한다', () => {
    const tags: TagWithScore[] = [
      tag('1-3-027', '드니꽁', 3, 3),
      tag('1-3-028', '빠모트', 3, 3),
      tag('1-3-009', '오롱털', 3, 6),
      tag('1-3-061', '오롱털', 3, 4),
    ].map((entry) => ({
      ...entry, score: { no: entry.no, tp: 0, confidence: 'estimated', priceKrw: null, samples: 0 },
    }));
    const recommendations = recommendAgainstBoss(tags, '지가르데', { '1-3-009': 1 }, {
      '1-3-027': '얼어붙은바람',
      '1-3-028': '손바닥치기',
      '1-3-009': '소울크래시',
      '1-3-061': '기습',
    });
    expect(recommendations.map(({ tag: entry, attackType, multiplier, owned }) => [
      entry.no, attackType, multiplier, owned,
    ])).toEqual([
      ['1-3-009', '페어리', 2, true],
      ['1-3-027', '얼음', 4, false],
    ]);
  });
});
