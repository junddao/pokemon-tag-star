import { describe, expect, it } from 'vitest';
import { buildPriceSnapshot, isUsableListing, matchVariant, median, parseBunjangSearch, searchQueries } from '../src/lib/parse-prices.ts';

// 번개장터 검색에서 실제로 관측된 오염 사례들
const OTHER_NAMES = ['가이오가', '그란돈', '잠만보', '코라이돈', '피카츄', '뮤츠'];
const ctx = { name: '가이오가', otherNames: OTHER_NAMES };

describe('매물 필터', () => {
  it('단품 매물은 통과시킨다', () => {
    expect(isUsableListing('포켓몬 태그스타 2탄 가이오가', ctx)).toBe(true);
    expect(isUsableListing('포켓몬스터 포켓몬 태그스타 2탄 6성 가이오가 게임 슈퍼', ctx)).toBe(true);
  });

  it('다른 포켓몬이 함께 적힌 묶음을 거른다', () => {
    expect(isUsableListing('포켓몬태그스타6성 그란돈,가이오가', ctx)).toBe(false);
    expect(isUsableListing('포켓몬 태그스타 2탄 가이오가,그란돈6성', ctx)).toBe(false);
    expect(isUsableListing('포켓몬 태그스타2탄 가이오가 ,잠만보 6성 일괄택포', ctx)).toBe(false);
  });

  it('다른 게임 상품을 거른다', () => {
    expect(isUsableListing('포켓몬카드 일본판 메자스타 스페셜 태그 3종(가이오가/라우드본/웨이니발)', ctx)).toBe(false);
  });

  it('수량이 붙은 제목을 거른다', () => {
    expect(isUsableListing('포켓몬 태그스타 가이오가 3장', ctx)).toBe(false);
    expect(isUsableListing('포켓몬 태그스타2탄 가이오가 5종', ctx)).toBe(false);
  });

  it('찾는 포켓몬이 없으면 거른다', () => {
    expect(isUsableListing('포켓몬 태그스타 2탄 피카츄', ctx)).toBe(false);
  });
});

describe('중앙값', () => {
  it('이상치에 끌려가지 않는다', () => {
    // 평균이라면 500000 하나에 무너진다
    expect(median([30000, 32000, 35000, 500000])).toBe(33500);
  });

  it('빈 배열은 null', () => {
    expect(median([])).toBeNull();
  });
});

const tag = { no: '1-2-001', name: '가이오가', stage: 2, rarity: 6 } as const;
const now = '2026-12-14T00:00:00.000Z';
const listing = (pid: string, price: number, name = '태그스타 가이오가') => ({ pid, price, name });

describe('매물 식별', () => {
  const variants = [
    { no: '1-1-019', stage: 1, rarity: 5, name: '피카츄' },
    { no: '1-1-042', stage: 1, rarity: 3, name: '피카츄' },
    { no: '1-2-004', stage: 2, rarity: 6, name: '피카츄' },
    { no: '1-3-019', stage: 3, rarity: 5, name: '피카츄' },
  ] as const;
  it('이름별 검색어는 두 개만 만든다', () => {
    expect(searchQueries([...variants]).map((q) => q.query)).toEqual(['포켓몬 태그스타 피카츄', '태그스타 피카츄']);
  });
  it('같은 이름은 탄과 등급 또는 태그 번호로 한 종류만 선택한다', () => {
    expect(matchVariant('태그스타 1탄 피카츄', variants)).toBeUndefined();
    expect(matchVariant('태그스타 5성 피카츄', variants)).toBeUndefined();
    expect(matchVariant('태그스타 1탄 ★5 피카츄', variants)).toBe('1-1-019');
    expect(matchVariant('태그스타 2탄 5성 피카츄', variants)).toBeUndefined();
    expect(matchVariant('태그스타 피카츄 1-3-019', variants)).toBe('1-3-019');
    expect(matchVariant('태그스타 6성 피카츄', variants)).toBe('1-2-004');
    expect(matchVariant('태그스타 3탄 가이오가', [tag])).toBeUndefined();
  });
  it('포켓몬 카드와 교환·구매글, 다른 이름과 섞인 매물을 제외한다', () => {
    for (const t of ['포켓몬카드 가이오가 태그올스타즈', '태그스타 가이오가 교환', '태그스타 가이오가 구매글',
      '태그스타 가이오가 삽니다', '태그스타 가이오가 등~', '태그스타 가이오가 스페셜', '태그스타 가이오가 뮤']) {
      expect(isUsableListing(t, { ...ctx, otherNames: [...OTHER_NAMES, '뮤'] })).toBe(false);
    }
    expect(isUsableListing('태그스타 뮤츠', { name: '뮤', otherNames: ['뮤', '뮤츠'] })).toBe(false);
    expect(isUsableListing('태그스타 뮤츠', { name: '뮤츠', otherNames: ['뮤', '뮤츠'] })).toBe(true);
  });
});

describe('최근 30일 시세 집계', () => {
  it('반복 수집과 검색어 중복을 제거하고 마지막 가격만 반영한다', () => {
    const searches = [
      { name: tag.name, listings: [listing('1', 30000), listing('2', 40000)] },
      { name: tag.name, listings: [listing('1', 30000), listing('3', 35000)] },
    ];
    const { prices, history } = buildPriceSnapshot([tag], searches, [], now);
    expect(prices[0]).toMatchObject({ samples: 3, median: 35000 });
    expect(history).toHaveLength(3);
    const next = buildPriceSnapshot([tag], [{ name: tag.name, listings: [listing('1', 50000)] }],
      history, '2026-12-15T00:00:00Z');
    expect(next.prices[0]).toMatchObject({ samples: 3, median: 40000, min: 35000 });
    expect(next.history).toHaveLength(3);
  });
  it('30일 지난 매물은 지우고 소수 표본은 참고가로만 남긴다', () => {
    const prior = [
      { pid: '1', no: tag.no, price: 10000, seenAt: '2026-11-14T00:00:00Z' },
      { pid: '2', no: tag.no, price: 20000, seenAt: '2026-11-14T00:00:01Z' },
    ];
    const { prices, history } = buildPriceSnapshot([tag], [{ name: tag.name, listings: [listing('3', 30000)] }], prior, now);
    expect(history.map((h) => h.pid)).toEqual(['2', '3']);
    expect(prices[0]).toMatchObject({ samples: 2, median: null, referenceKrw: 25000 });
  });
  it('고가·저가 오입력과 묶음을 빼고 등급별 기준을 적용한다', () => {
    const listings = [listing('1', 10), listing('2', 9999999), listing('3', 3000),
      listing('4', 5000), listing('5', 4000), listing('6', 30000, '태그스타 가이오가 2장')];
    const { prices } = buildPriceSnapshot([{ ...tag, rarity: 5 }], [{ name: tag.name, listings }], [], now);
    expect(prices[0]).toMatchObject({ samples: 3, median: null, referenceKrw: 4000 });
  });
});

// 번개장터 검색 v8 응답. 2026-10 에 find_v2.json 이 사라지면서 이 모양으로 바뀌었다.
describe('번개장터 응답 읽기', () => {
  const body = (items: unknown[]) => ({
    data: { responses: { mainGrid: { searchResponse: { data: items, totalCount: items.length } } } },
  });

  it('판매 중인 매물의 제목과 가격을 뽑는다', () => {
    expect(parseBunjangSearch(body([
      { pid: 1, name: '포켓몬 태그스타 뮤츠', price: 30000, status: 'SELLING', ad: false },
      { pid: 2, name: '포켓몬 태그스타 6성 뮤츠', price: 25000, status: 'SELLING', ad: false },
    ]))).toEqual([
      { pid: '1', name: '포켓몬 태그스타 뮤츠', price: 30000 },
      { pid: '2', name: '포켓몬 태그스타 6성 뮤츠', price: 25000 },
    ]);
  });

  it('광고와 판매 종료 매물을 거른다', () => {
    expect(parseBunjangSearch(body([
      { pid: 1, name: '광고 뮤츠', price: 30000, status: 'SELLING', ad: true },
      { pid: 2, name: '팔린 뮤츠', price: 25000, status: 'SOLD_OUT', ad: false },
      { pid: 3, name: '파는 뮤츠', price: 20000, status: 'SELLING', ad: false },
    ]))).toEqual([{ pid: '3', name: '파는 뮤츠', price: 20000 }]);
  });

  it('정상적인 빈 목록과 형식 오류를 구분한다', () => {
    expect(parseBunjangSearch(body([]))).toEqual([]);
    expect(() => parseBunjangSearch({})).toThrow();
    expect(() => parseBunjangSearch(body([{ status: 'SELLING', name: '뮤', price: 10000 }]))).toThrow();
  });
});
