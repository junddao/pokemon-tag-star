'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { TagWithScore } from '@/lib/data';
import Segmented from './Segmented';
import { bossOptions, bossWeaknesses, recommendAgainstBoss, topThree, type Recommendation } from '@/lib/boss-recommendations';
import { moveOf } from '@/lib/battle/moves';
import { SPECIES_TYPES } from '@/lib/pokemon-types';
import { useOwned } from '@/lib/store';

export default function BossRecommender({ tags, stages, movesByTag }: {
  tags: TagWithScore[];
  stages: number[];
  movesByTag: Record<string, string>;
}) {
  const [stage, setStage] = useState<number | 'all'>(stages[stages.length - 1] ?? 'all');
  const [picked, setPicked] = useState('');
  const bosses = useMemo(() => bossOptions(tags, stage), [tags, stage]);
  // 탄을 바꾸면 고른 보스가 목록에서 사라질 수 있다. 상태를 되돌리는 대신 매번 유효한 값을 고른다.
  const boss = bosses.find((option) => option.name === picked) ?? bosses[0];
  const bossName = boss?.name ?? '';
  const { owned } = useOwned();
  const recommendations = useMemo(
    () => recommendAgainstBoss(tags, bossName, owned, movesByTag),
    [tags, bossName, owned, movesByTag],
  );
  const top = useMemo(() => topThree(recommendations), [recommendations]);
  const bossTypes = SPECIES_TYPES[bossName] ?? [];
  const weaknesses = bossWeaknesses(bossTypes);
  const bossMove = boss ? movesByTag[boss.no] : '';
  const bossMoveType = moveOf(bossMove)?.type;
  const ownedCount = top.filter((item) => item.owned).length;

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">보스 상대 3마리 추천</h1>
        <p className="mt-2 text-sm text-violet-200/60">상대할 ★5·★6 포켓몬을 고르면, 타입 상성이 좋은 내 태그를 먼저 보여줘요.</p>
      </header>

      <section className="rounded-2xl border border-violet-300/20 bg-violet-400/[0.07] p-5">
        <Segmented
          options={[{ key: 'all' as const, label: '전체' }, ...stages.map((s) => ({ key: s, label: `${s}탄` }))]}
          value={stage}
          onChange={setStage}
        />
        <label htmlFor="boss-pokemon" className="mt-4 block text-sm font-bold text-violet-100">상대할 보스</label>
        <select
          id="boss-pokemon"
          value={bossName}
          onChange={(event) => setPicked(event.target.value)}
          className="mt-3 w-full rounded-xl border border-white/15 bg-[#181326] px-3 py-3 text-base text-white outline-none focus:border-violet-300 sm:max-w-sm"
        >
          {bosses.map((boss) => <option key={boss.no} value={boss.name}>{boss.name} · {boss.rarityLabel}</option>)}
        </select>
        {boss && (
          <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-3 text-xs text-violet-200/65">
            <div>
              <dt>보스 타입</dt>
              <dd className="mt-1 font-bold text-violet-100">{bossTypes.join(' / ')}</dd>
            </div>
            {bossMoveType && (
              <div>
                <dt>보스 기본 기술</dt>
                <dd className="mt-1 font-bold text-violet-100">{bossMove} · {bossMoveType}</dd>
              </div>
            )}
            <div>
              <dt>약점</dt>
              <dd className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-bold text-violet-100">
                {weaknesses.map(({ type, multiplier }) => (
                  <span key={type} className={multiplier === 4 ? 'text-amber-200' : undefined}>{type} {multiplier}배</span>
                ))}
              </dd>
            </div>
          </dl>
        )}
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-bold">추천 3마리</h2>
          <span className="text-xs text-violet-200/55">내 보유 태그 {ownedCount}마리</span>
        </div>
        {top.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-3">
            {top.map((item, index) => <RecommendationCard key={item.tag.no} item={item} rank={index + 1} />)}
          </div>
        ) : <p className="rounded-2xl border border-white/10 p-6 text-sm text-violet-200/60">추천 가능한 태그가 없어요.</p>}
        <p className="mt-3 text-xs leading-relaxed text-violet-200/50">
          내 보유 태그를 먼저 추천하고, 부족한 자리는 다른 태그로 채워요. 상성은 태그의 기본 기술과 보스의 기본 타입을 기준으로 계산해요.
        </p>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-bold">상성 좋은 태그 전체 <span className="text-sm font-normal text-violet-200/50">{recommendations.length}개</span></h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {recommendations.map((item) => <RecommendationRow key={item.tag.no} item={item} />)}
        </div>
        <p className="mt-4 text-xs text-violet-200/50">보유 태그는 도감의 상세 화면에서 ☆ 버튼으로 등록할 수 있어요.</p>
      </section>
    </div>
  );
}

function RecommendationCard({ item, rank }: { item: Recommendation; rank: number }) {
  return (
    <Link href={`/dex/${encodeURIComponent(item.tag.no)}`} className="overflow-hidden rounded-2xl border border-violet-300/20 bg-white/[0.05] transition hover:border-violet-300/50 hover:bg-white/[0.08]">
      <div className="relative aspect-[300/169] bg-black/25">
        <Image src={item.tag.images.thumb} alt={item.tag.name} fill sizes="(max-width: 640px) 100vw, 33vw" className="object-contain p-3" />
      </div>
      <div className="space-y-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-amber-200">#{rank} 추천</span>
          {item.owned && <span className="rounded-full bg-emerald-300/15 px-2 py-0.5 text-[11px] font-bold text-emerald-200">★ 보유 중</span>}
        </div>
        <p className="font-bold">{item.tag.name} <span className="font-mono text-xs font-normal text-violet-200/50">{item.tag.no}</span></p>
        <p className="text-xs text-violet-200/70">{item.move} · {item.attackType} · {item.multiplier}배</p>
      </div>
    </Link>
  );
}

function RecommendationRow({ item }: { item: Recommendation }) {
  return (
    <Link href={`/dex/${encodeURIComponent(item.tag.no)}`} className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-2 transition hover:bg-white/[0.08]">
      <div className="relative h-14 w-20 shrink-0">
        <Image src={item.tag.images.thumb} alt="" fill sizes="80px" className="object-contain" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold">{item.tag.name} <span className="font-mono text-[10px] font-normal text-violet-200/45">{item.tag.no}</span></p>
        <p className="text-xs text-violet-200/60">{item.move} · {item.attackType} · {item.multiplier}배</p>
      </div>
      {item.owned && <span className="shrink-0 text-xs font-bold text-emerald-200">★ 보유</span>}
    </Link>
  );
}
