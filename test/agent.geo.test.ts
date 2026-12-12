import { resolveLocation, haversineKm, Dong } from '../src/agent/geo';

const DONGS: Dong[] = [
  { gu: '강남구', name: '역삼1동', lat: 37.495, lng: 127.033 },
  { gu: '강남구', name: '역삼2동', lat: 37.497, lng: 127.045 },
  { gu: '강남구', name: '신사동', lat: 37.524, lng: 127.023 },
  { gu: '관악구', name: '신사동', lat: 37.483, lng: 126.92 },
  { gu: '성동구', name: '성수1가1동', lat: 37.547, lng: 127.042 },
];

describe('resolveLocation', () => {
  it('역삼동 → 역삼1·2동 평균 좌표', () => {
    const r = resolveLocation('역삼동', DONGS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.label).toBe('강남구 역삼동');
      expect(r.point.lat).toBeCloseTo(37.496, 3);
    }
  });

  it('구가 다른 같은 이름은 후보를 돌려준다', () => {
    const r = resolveLocation('신사동', DONGS);
    expect(r).toEqual({ ok: false, candidates: ['강남구 신사동', '관악구 신사동'] });
  });

  it('구 이름을 붙이면 하나로 정해진다', () => {
    const r = resolveLocation('강남구 신사동', DONGS);
    expect(r.ok && r.label).toBe('강남구 신사동');
  });

  it('구 이름만 주면 구 평균', () => {
    const r = resolveLocation('강남구', DONGS);
    expect(r.ok && r.label).toBe('강남구');
  });

  it('번지형 동 이름(성수1가1동)도 성수동으로 찾는다', () => {
    expect(resolveLocation('성수동', DONGS).ok).toBe(true);
  });

  it('여의도동(법정동)은 행정동 여의동으로 찾는다', () => {
    const r = resolveLocation('여의도동');
    expect(r.ok && r.label).toBe('영등포구 여의동');
  });

  it('없는 곳은 빈 후보', () => {
    expect(resolveLocation('판교', DONGS)).toEqual({ ok: false, candidates: [] });
  });
});

describe('haversineKm', () => {
  it('강남역 ↔ 홍대입구역은 10~13km', () => {
    const d = haversineKm({ lat: 37.4979, lng: 127.0276 }, { lat: 37.5572, lng: 126.9245 });
    expect(d).toBeGreaterThan(10);
    expect(d).toBeLessThan(13);
  });
});
