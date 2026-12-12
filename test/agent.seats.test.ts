import { rankSeats } from '../src/agent/seats';

describe('rankSeats', () => {
  // 84석 / 14열 = 6줄(A~F). 가운데 줄은 C·D, 가운데 열은 7·8.
  it('빈 상영관에서 center는 가운데 줄 가운데 두 자리를 1순위로 준다', () => {
    const r = rankSeats(84, 14, new Set(), 2, 'center');
    expect(r[0].seats).toEqual(['C7', 'C8']);
    expect(r[1].seats).toEqual(['D7', 'D8']);
  });

  it('예매된 좌석이 낀 묶음은 제외한다', () => {
    const r = rankSeats(84, 14, new Set(['C7']), 2, 'center');
    expect(r[0].seats).toEqual(['D7', 'D8']);
    expect(r.every((o) => !o.seats.includes('C7'))).toBe(true);
  });

  it('우대 전용석(A 줄 가운데 두 자리)은 추천하지 않는다', () => {
    const r = rankSeats(84, 14, new Set(), 2, 'front', 10);
    expect(r.flatMap((o) => o.seats)).not.toEqual(expect.arrayContaining(['A7']));
    expect(r.flatMap((o) => o.seats)).not.toEqual(expect.arrayContaining(['A8']));
  });

  it('붙은 자리가 없으면 빈 배열', () => {
    expect(rankSeats(4, 2, new Set(['A1', 'B2']), 2, 'center')).toEqual([]);
  });

  it('마지막 줄이 덜 찬 상영관에서 없는 좌석을 만들지 않는다', () => {
    // 67석 / 14열 → E 줄은 11석
    const r = rankSeats(67, 14, new Set(), 3, 'back', 50);
    expect(r.flatMap((o) => o.seats)).not.toEqual(expect.arrayContaining(['E12']));
  });
});
