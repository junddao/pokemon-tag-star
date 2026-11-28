import type { Metadata } from 'next';
import BossRecommender from '@/components/BossRecommender';
import { getStats, getTagsWithScores } from '@/lib/data';

export const metadata: Metadata = {
  alternates: { canonical: '/boss/' },
  title: '포켓몬 태그스타 보스 공략 — 상성별 태그 추천',
  description: '스타더스트 1~3탄 ★5·★6 보스의 약점을 확인하고, 효과가 좋은 기술을 쓰는 보유 태그를 찾아보세요.',
};

export default function BossPage() {
  const tags = getTagsWithScores();
  const stages = [...new Set(tags.map((t) => t.stage))].sort((a, b) => a - b);
  const movesByTag = Object.fromEntries(getStats().map(({ no, move }) => [no, move]));
  return <BossRecommender tags={tags} stages={stages} movesByTag={movesByTag} />;
}
