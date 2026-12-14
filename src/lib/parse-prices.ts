import type { PriceStat, Tag } from './types.ts';
import { MIN_SAMPLES_BY_RARITY } from './rarity.ts';

export interface RawListing {
  pid: string;
  name: string;
  price: number;
}

export interface PriceObservation {
  pid: string;
  no: string;
  price: number;
  seenAt: string;
}

const OTHER_PRODUCTS = /메자스타|가오레|트레타|슬리브|케이스|바인더|앨범|카드|태그올스타|태그팀|TCG|트레이너|스페셜|프로모|배포|체험판|트라이얼|일판|일본판|북미|영문판/i;
const NOT_FOR_SALE = /교환|삽니다|사요|구매|구해요|구합니다|매입|판매완료|판매종료|예약중/;
const BUNDLE = /피카츄.*따라큐|따라큐.*피카츄|모든|일괄|세트|묶음|벌크|모음|전부|통째|개별상이|각각|등등|외\d+|\d+(?:종|장|개|팩|매)|[+&]|등[~.]*$/;

export interface FilterContext {
  name: string;
  otherNames: string[];
}

function compact(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, '');
}

export function isUsableListing(title: string, ctx: FilterContext): boolean {
  const t = compact(title);
  const name = compact(ctx.name);
  if (!t.includes(name) || !/태그스타|스타태그|스타더스트/i.test(t)) return false;
  if (OTHER_PRODUCTS.test(t) || NOT_FOR_SALE.test(t) || BUNDLE.test(t)) return false;
  // 뮤츠 안의 뮤는 무시하지만, 뮤츠와 뮤가 따로 등장하면 묶음이다.
  const rest = t.replaceAll(name, '');
  return !ctx.otherNames.some((other) => {
    const n = compact(other);
    return n !== name && (n.includes(name) ? t.includes(n) : rest.includes(n));
  });
}

type Variant = Pick<Tag, 'name' | 'no' | 'stage' | 'rarity'>;

/** 이름이 같은 후보 중 제목의 번호·탄·등급과 모순되지 않는 태그 하나만 허용한다. */
export function matchVariant(title: string, variants: readonly Variant[]): string | undefined {
  const t = compact(title);
  const numbers = [...title.matchAll(/(?:R|\d+)-\d+-\d+/gi)].map((m) => m[0].toUpperCase());
  const stages = [...title.matchAll(/(\d+)\s*탄/g)].map((m) => Number(m[1]));
  const grades = [...t.matchAll(/([1-6])성|[★☆]([1-6])|([1-6])[★☆]/g)].map((m) => Number(m[1] ?? m[2] ?? m[3]));
  if (t.includes('슈퍼스타')) grades.push(6);
  if (t.includes('레귤러')) grades.push(0);
  if (t.replace('태그스타', '').includes('스타태그') && t.includes('태그스타') && !t.includes('슈퍼스타')) grades.push(5);
  const matches = variants.filter((v) => numbers.every((n) => n === v.no)
    && stages.every((s) => s === v.stage) && grades.every((g) => g === v.rarity));
  if (matches.length === 1) return matches[0].no;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

function summarize(tag: Variant, prices: number[], observedAt: string): PriceStat {
  const samples = prices.length;
  const middle = median(prices);
  const enough = samples >= MIN_SAMPLES_BY_RARITY[tag.rarity];
  return {
    no: tag.no, samples, observedAt,
    median: enough ? middle : null,
    ...(!enough && middle != null ? { referenceKrw: middle } : {}),
    min: samples ? Math.min(...prices) : null,
    max: samples ? Math.max(...prices) : null,
  };
}

export function searchQueries(tags: Variant[]) {
  return [...new Set(tags.map((tag) => tag.name))].flatMap((name) =>
    [`포켓몬 태그스타 ${name}`, `태그스타 ${name}`].map((query) => ({ name, query })));
}

export interface SearchResult {
  name: string;
  listings: RawListing[];
}

/** 같은 게시물을 여러 검색어와 여러 날짜에 걸쳐 한 번만 세고 마지막 가격만 남긴다. */
export function buildPriceSnapshot(
  tags: Variant[], searches: SearchResult[], previous: PriceObservation[], now: string,
) {
  const byName = Map.groupBy(tags, (t) => t.name);
  const otherNames = [...byName.keys()];
  const known = new Set(tags.map((tag) => tag.no));
  const cutoff = Date.parse(now) - 30 * 86_400_000;
  const unique = new Map<string, PriceObservation>();
  for (const item of previous) {
    if (known.has(item.no) && Date.parse(item.seenAt) > cutoff) unique.set(item.pid, item);
  }
  for (const { name, listings } of searches) {
    const variants = byName.get(name) ?? [];
    for (const { pid, name: title, price } of listings) {
      if (!(price >= 1000 && price <= 500_000) || !isUsableListing(title, { name, otherNames })) continue;
      const no = matchVariant(title, variants);
      if (no) unique.set(pid, { pid, no, price, seenAt: now });
    }
  }
  const history = [...unique.values()].sort((a, b) => a.pid.localeCompare(b.pid));
  const byNo = Map.groupBy(history, (item) => item.no);
  const prices = tags.map((tag) => summarize(tag, (byNo.get(tag.no) ?? []).map((item) => item.price), now));
  return { history, prices };
}

/** 광고와 판매가 끝난 매물은 제외한다. 구조가 바뀐 응답은 정상적인 빈 검색과 구분한다. */
export function parseBunjangSearch(json: unknown): RawListing[] {
  const items = (json as { data?: { responses?: { mainGrid?: { searchResponse?: { data?: unknown } } } } })
    ?.data?.responses?.mainGrid?.searchResponse?.data;
  if (!Array.isArray(items)) throw new Error('번개장터 검색 응답 형식 변경');
  return items.flatMap((item) => {
    if (item.ad === true || item.status !== 'SELLING') return [];
    if (typeof item.name !== 'string' || typeof item.price !== 'number' || !/^\d+$/.test(String(item.pid))) {
      throw new Error('번개장터 매물 번호 또는 가격 형식 변경');
    }
    return [{ pid: String(item.pid), name: item.name, price: item.price }];
  });
}
