import SEOUL_DONGS from '../../data/seoul_dong.json';
import { prisma } from '../db';

export type Point = { lat: number; lng: number };
export type Dong = { gu: string; name: string } & Point;
export type ResolvedLocation = { ok: true; label: string; point: Point } | { ok: false; candidates: string[] };

// "역삼1동"→"역삼동", "성수1가1동"→"성수동", "종로1·2·3·4가동"→"종로동"
const baseName = (name: string) => name.replace(/\d+가/g, '').replace(/[\d·]+/g, '');

// 사람들이 흔히 쓰는 법정동 이름 → 행정동 이름. 좌표표는 행정동 기준이다.
// ponytail: 자주 틀리는 것만 손으로 둔다. 늘어나면 법정동-행정동 매핑 표를 받아 쓴다.
const ALIASES: Record<string, string> = { 여의도동: '여의동', 여의도: '여의동' };

const mean = (ds: Point[]): Point => ({
  lat: ds.reduce((s, d) => s + d.lat, 0) / ds.length,
  lng: ds.reduce((s, d) => s + d.lng, 0) / ds.length,
});

export function resolveLocation(text: string, dongs: Dong[] = SEOUL_DONGS as Dong[]): ResolvedLocation {
  let q = text.replace(/\s/g, '').replace(/^서울(특별시|시)?/, '');
  const gu = [...new Set(dongs.map((d) => d.gu))].find((g) => q.startsWith(g));
  let pool = dongs;
  if (gu) {
    pool = dongs.filter((d) => d.gu === gu);
    q = q.slice(gu.length);
    if (q === '') return { ok: true, label: gu, point: mean(pool) };
  }
  q = ALIASES[q] ?? q;
  const hits = pool.filter((d) => d.name === q || baseName(d.name) === q);
  if (hits.length === 0) return { ok: false, candidates: [] };
  const gus = [...new Set(hits.map((d) => d.gu))];
  if (gus.length > 1) return { ok: false, candidates: gus.map((g) => `${g} ${q}`) };
  return { ok: true, label: `${gus[0]} ${q}`, point: mean(hits) };
}

export function haversineKm(a: Point, b: Point): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export async function nearbyBranches(p: Point) {
  const branches = await prisma.branch.findMany();
  return branches
    .map((b) => ({ branchId: b.id, name: b.name, address: b.address, distanceKm: Number(haversineKm(p, b).toFixed(1)) }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
}
