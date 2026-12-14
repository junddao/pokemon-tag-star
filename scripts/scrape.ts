/**
 * 공식 사이트와 중고 시세를 하루 한 번 수집해 public/data/*.json 을 만든다.
 *
 * 남의 사이트에 의존하므로 "언젠가 깨진다"를 전제로 짰다.
 * 공식 목록이 비거나 급감하면 해당 목록의 직전 데이터를 유지하고 시세는 계속 갱신한다.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type BrowserContext } from 'playwright';
import type { Meta } from '../src/lib/data.ts';
import { parsePlacePage, parseStagePage, parseTagDetail } from '../src/lib/parse-official.ts';
import { buildPriceSnapshot, parseBunjangSearch, searchQueries, type PriceObservation } from '../src/lib/parse-prices.ts';
import { reuseLocalImages } from '../src/lib/images.ts';
import { buildScores } from '../src/lib/scoring.ts';
import type { Place, PriceStat, ScrapeRun, Tag } from '../src/lib/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DATA = path.join(ROOT, 'public', 'data');
const IMAGE_DIR = path.join(ROOT, 'public', 'tags');
const RUN_LOG = path.join(ROOT, 'data', 'scrape-runs.json');

const PRICE_HISTORY = path.join(ROOT, 'data', 'price-history.json');

const BASE = 'https://pokemontagstar.co.kr';
const OFFICIAL_WWW = 'https://www.pokemontagstar.co.kr';
const REQUEST_TIMEOUT = 15_000;
// 번개장터 검색. 2026-10 에 find_v2.json 이 사라져 웹앱이 쓰는 v8 로 옮겼다.
// size 는 무시되고 한 번에 60건까지 준다. 태그 하나당 검색이라 그걸로 충분하다.
const BUNJANG = 'https://api.bunjang.co.kr/api/search/v8/web/search';
const BUNJANG_POLICY = 'pw.product.keyword';
const STAGE_CATEGORIES = [[1, 1], [4, 2], [5, 3]] as const; // [공식 cate, 탄 번호]
// HTTP 헤더는 Latin-1 만 담을 수 있으므로 ASCII 로만 적는다.
const UA = 'pokestar-fansite/1.0 (non-commercial fan site; fetches once per day)';

const args = new Set(process.argv.slice(2));
const SKIP_PRICES = args.has('--no-prices');
const SKIP_IMAGES = args.has('--no-images');
const USE_BROWSER = args.has('--browser');
let browser: Browser | undefined;
let officialContext: BrowserContext | undefined;

const notes: string[] = [];
const startedAt = new Date().toISOString();

class AccessDenied extends Error {}

async function request(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    ...init,
    headers: { 'User-Agent': UA, ...(init?.headers ?? {}) },
  });
  if (res.status === 403) throw new AccessDenied(`HTTP 403 ${url}`);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
}

/** 지도 SDK 등이 DOM 생성을 막아도 목록은 원본 HTML에 있다. 중간 안내 페이지 이후의 문서도 검사한다. */
async function readOfficialDocument<T>(url: string, parse: (html: string) => T): Promise<T> {
  if (!officialContext) {
    const response = await request(url);
    return parse(await response.text());
  }

  const page = await officialContext.newPage();
  const pathname = new URL(url).pathname;
  let result: T | undefined;
  let lastResponse = '목록 문서 응답 없음';
  try {
    const [document] = await Promise.all([
      page.waitForResponse(async (response) => {
        if (!response.request().isNavigationRequest() || response.frame() !== page.mainFrame()) return false;
        if (new URL(response.url()).pathname !== pathname) return false;
        const status = `HTTP ${response.status()} ${pathname}`;
        lastResponse = status;
        if (response.status() === 403) return true;
        if (!response.ok()) return false;
        let html: string;
        try {
          html = await response.text();
        } catch {
          // 바로 다음 문서로 이동하면 Chromium이 이전 응답 본문을 폐기한다.
          return false;
        }
        try {
          result = parse(html);
          return true;
        } catch (error) {
          const title = html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1].trim().replace(/\s+/g, ' ').slice(0, 100);
          lastResponse = `${status} (${html.length}자, 제목: ${title || '없음'}) — ${String(error)}`;
          return false;
        }
      }),
      page.goto(url, { waitUntil: 'commit' }),
    ]);
    if (document.status() === 403) throw new AccessDenied(`HTTP 403 ${pathname}`);
    if (result === undefined) throw new Error('목록 데이터 없음');
    return result;
  } catch (error) {
    if (error instanceof AccessDenied) throw error;
    throw new Error(`${lastResponse} — ${String(error)}`, { cause: error });
  } finally {
    await page.close();
  }
}

/** 빈 페이지도 HTTP 200으로 올 수 있으므로 파싱과 검증까지 다시 시도한다. */
async function getOfficialPage<T>(label: string, route: string, parse: (html: string) => T): Promise<T> {
  const attempts = [
    { base: BASE, wait: 0 },
    { base: OFFICIAL_WWW, wait: 3_000 },
    { base: BASE, wait: 10_000 },
  ];
  for (const [i, { base, wait }] of attempts.entries()) {
    if (wait) await delay(wait);
    try {
      return await readOfficialDocument(base + route, parse);
    } catch (error) {
      if (error instanceof AccessDenied) throw error;
      const message = `${label} ${i + 1}/${attempts.length} (${base}${route}): ${String(error)}`;
      notes.push(message);
      if (i === attempts.length - 1) throw new Error(message, { cause: error });
      console.warn(message);
    }
  }
  throw new Error(`${label} 수집 실패`);
}

/** 상세 팝업과 이미지는 목록을 연 브라우저 세션에서 가져온다. */
async function officialResource(url: string, method = 'GET'): Promise<{ bytes: Buffer; type: string }> {
  if (!officialContext) {
    const res = await request(url, { method });
    return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') ?? '' };
  }
  const res = await officialContext.request.fetch(url, { method, timeout: REQUEST_TIMEOUT });
  try {
    if (!res.ok()) throw new Error(`${res.status()} ${url}`);
    return { bytes: await res.body(), type: res.headers()['content-type'] ?? '' };
  } finally {
    await res.dispose();
  }
}

/** 동시 요청 수를 묶어 상대 서버를 두드리지 않는다. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

async function collectTags(previous: Tag[]): Promise<Tag[]> {
  const byNo = new Map<string, Tag>();
  for (const [cate, stage] of STAGE_CATEGORIES) {
    const isStageTag = (tag: Tag) => tag.stage === stage && tag.rarity > 0;
    const previousCount = previous.filter(isStageTag).length;
    const { stageLabel, tags } = await getOfficialPage(`${stage}탄 태그`, `/kr/sub/stage.php?cate=${cate}`, (html) => {
      const page = parseStagePage(html);
      guard(`${stage}탄 태그`, page.tags.filter(isStageTag).length, previousCount);
      return page;
    });
    notes.push(`stage cate=${cate} "${stageLabel}" → ${tags.length}개`);
    for (const tag of tags) {
      if (!byNo.has(tag.no)) byNo.set(tag.no, tag);
      else if (tag.rarity > 0) throw new Error(`태그 번호 중복: ${tag.no}`);
    }
  }
  const tags = [...byNo.values()];
  const previousImages = new Map(previous.map((tag) => [tag.no, tag.images]));

  // 상세 팝업에서 앞/뒷면을 채운다.
  await mapLimit(tags, 4, async (tag) => {
    try {
      const { bytes } = await officialResource(`${BASE}/kr/sub/stage_pop_view.php?idx=${tag.sourceIdx}`, 'POST');
      const { front, back } = parseTagDetail(bytes.toString('utf8'));
      tag.images.front = front;
      tag.images.back = back;
      if (!front || !back) notes.push(`상세 이미지 누락: ${tag.no}`);
    } catch {
      notes.push(`상세 실패: ${tag.no}`);
    }
    const old = previousImages.get(tag.no);
    tag.images.front ??= old?.front ?? null;
    tag.images.back ??= old?.back ?? null;
  });

  return tags.sort(compareTags);
}

function compareTags(a: Tag, b: Tag): number {
  if (a.stage !== b.stage) return a.stage - b.stage;
  if (a.rarity !== b.rarity) return b.rarity - a.rarity;
  return a.no.localeCompare(b.no);
}

async function collectPlaces(previousCount: number): Promise<Place[]> {
  const places = await getOfficialPage('설치장소', '/kr/sub/place.php', (html) => {
    const parsed = parsePlacePage(html);
    guard('설치장소', parsed.length, previousCount);
    return parsed;
  });
  notes.push(`place → ${places.length}곳`);
  return places;
}

async function refreshList<T>(label: string, previous: T[], collect: () => Promise<T[]>) {
  try {
    const items = await collect();
    guard(label, items.length, previous.length);
    return { items, refreshed: true };
  } catch (error) {
    const message = `${label} 갱신 실패 — 기존 ${previous.length}건 유지`;
    notes.push(`${message}. ${String(error)}`);
    console.warn(`::warning::${message}`);
    console.warn(error);
    return { items: previous, refreshed: false };
  }
}

async function collectPrices(tags: Tag[]) {
  const previous = await readJson<PriceObservation[]>(PRICE_HISTORY, []);
  const queries = searchQueries(tags);
  const failures: string[] = [];
  const searches = await mapLimit(queries, 3, async ({ name, query }) => {
    const url = `${BUNJANG}?q=${encodeURIComponent(query)}&policyKey=${BUNJANG_POLICY}&size=60`;
    try {
      const res = await request(url, { headers: { Accept: 'application/json' } });
      return { name, listings: parseBunjangSearch(await res.json()) };
    } catch (error) {
      failures.push(`${query} — ${String(error)}`);
      return { name, listings: [] };
    }
  });
  if (failures.length) {
    const message = `시세 검색 실패 ${failures.length}/${queries.length}건`;
    notes.push(message, ...failures.slice(0, 3));
    console.warn(`::warning::${message} — ${failures[0]}`);
  }
  if (failures.length === queries.length) throw new Error('번개장터 검색 전체 실패. 직전 시세를 유지합니다.');
  const now = new Date().toISOString();
  const snapshot = buildPriceSnapshot(tags, searches, previous, now);
  const fresh = snapshot.history.filter((item) => item.seenAt === now).length;
  if (!fresh) throw new Error('유효한 신규 관측 0건. 직전 시세를 유지합니다.');
  notes.push(`시세 검색 ${queries.length}건, 이번 관측 ${fresh}건, 최근 30일 고유 매물 ${snapshot.history.length}건`);
  return snapshot;
}

/** 공식 이미지를 내려받아 보관한다. 이미 있으면 건너뛰므로 매일 돌려도 싸다. */
async function downloadImages(tags: Tag[]): Promise<void> {
  await fs.mkdir(IMAGE_DIR, { recursive: true });
  const jobs: { url: string; file: string; apply: (local: string) => void }[] = [];

  for (const tag of tags) {
    const safe = tag.no.replace(/[^\w-]/g, '_');
    for (const kind of ['thumb', 'front', 'back'] as const) {
      const url = tag.images[kind];
      if (!url || url.startsWith('/')) continue;
      const ext = path.extname(new URL(url).pathname) || '.png';
      const file = `${safe}-${kind}${ext}`;
      jobs.push({ url, file, apply: (local) => { tag.images[kind] = local; } });
    }
  }

  await mapLimit(jobs, 6, async (job) => {
    const dest = path.join(IMAGE_DIR, job.file);
    try {
      await fs.access(dest);
    } catch {
      try {
        const { bytes, type } = await officialResource(job.url);
        if (!type.startsWith('image/')) throw new Error(`예상하지 못한 이미지 응답: ${type}`);
        await fs.writeFile(dest, bytes);
      } catch {
        notes.push(`이미지 실패: ${job.file}`);
        return;
      }
    }
    job.apply(`/tags/${job.file}`);
  });
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/**
 * 스냅샷 가드. 이게 없으면 공식 사이트 개편 하루 만에 도감이 빈 화면이 된다.
 */
function guard(label: string, incoming: number, previous: number): void {
  if (incoming === 0) throw new Error(`${label} 수집 0건`);
  if (previous > 0 && incoming < previous * 0.8) {
    throw new Error(`${label} 급감 (${previous} → ${incoming}) — 파서가 깨졌을 가능성이 높다`);
  }
}

async function main(): Promise<void> {
  if (USE_BROWSER) {
    browser = await chromium.launch();
    officialContext = await browser.newContext();
    officialContext.setDefaultTimeout(REQUEST_TIMEOUT);
  }
  await fs.mkdir(PUBLIC_DATA, { recursive: true });
  await fs.mkdir(path.dirname(RUN_LOG), { recursive: true });

  const prevTags = await readJson<Tag[]>(path.join(PUBLIC_DATA, 'tags.json'), []);
  const prevPlaces = await readJson<Place[]>(path.join(PUBLIC_DATA, 'places.json'), []);

  const previousMeta = await readJson<Partial<Meta>>(path.join(PUBLIC_DATA, 'meta.json'), {});
  // 같은 브라우저 세션의 첫 페이지 이동이 끝난 뒤 다음 목록을 요청한다.
  const tagResult = await refreshList('태그', prevTags, () => collectTags(prevTags));
  const tags = tagResult.items;
  if (!tags.length) throw new Error('시세를 조회할 태그 목록이 없습니다.');
  const placesTask = refreshList('설치장소', prevPlaces, () => collectPlaces(prevPlaces.length));

  if (tagResult.refreshed) {
    if (SKIP_IMAGES) reuseLocalImages(tags, prevTags);
    else await downloadImages(tags);
  }

  const [placeResult, snapshot] = await Promise.all([
    placesTask,
    SKIP_PRICES ? null : collectPrices(tags),
  ]);
  const places = placeResult.items;
  const prices = snapshot?.prices ?? await readJson<PriceStat[]>(path.join(PUBLIC_DATA, 'prices.json'), []);

  const priceMap = new Map(prices.map((p) => [p.no, p]));
  const scores = buildScores(tags, priceMap);
  const priced = scores.filter((s) => s.confidence === 'market').length;

  const references = scores.filter((s) => s.referenceKrw != null).length;
  const updatedAt = new Date().toISOString();
  await Promise.all([
    tagResult.refreshed && write('tags.json', tags),
    placeResult.refreshed && write('places.json', places),
    snapshot && fs.writeFile(PRICE_HISTORY, JSON.stringify(snapshot.history, null, 2) + '\n'),
    write('prices.json', prices),
    write('scores.json', scores),
    write('meta.json', {
      updatedAt,
      placesUpdatedAt: placeResult.refreshed ? updatedAt : previousMeta.placesUpdatedAt ?? previousMeta.updatedAt ?? '',
      counts: { tags: tags.length, places: places.length, pricedTags: priced, referenceTags: references },
      source: BASE,
    }),
  ]);

  await appendRun({
    startedAt,
    finishedAt: new Date().toISOString(),
    ok: true,
    tags: tags.length,
    places: places.length,
    pricedTags: priced,
    notes,
  });

  console.log(`완료 — 태그 ${tags.length} / 매장 ${places.length} / 매물 시세 ${priced} / 표본 부족 참고가 ${references}`);
}

async function write(name: string, data: unknown): Promise<void> {
  await fs.writeFile(path.join(PUBLIC_DATA, name), JSON.stringify(data, null, 2) + '\n');
}

async function appendRun(run: ScrapeRun): Promise<void> {
  const history = await readJson<ScrapeRun[]>(RUN_LOG, []);
  history.unshift(run);
  await fs.writeFile(RUN_LOG, JSON.stringify(history.slice(0, 30), null, 2) + '\n');
}

main().finally(async () => {
  await browser?.close();
}).catch(async (err) => {
  const message = err instanceof Error ? err.message : String(err);
  notes.push(`중단: ${message}`);
  await appendRun({
    startedAt,
    finishedAt: new Date().toISOString(),
    ok: false,
    tags: 0,
    places: 0,
    pricedTags: 0,
    notes,
  });
  console.error('실패 —', message);
  process.exit(1);
});
