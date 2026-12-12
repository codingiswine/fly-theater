import { prisma } from '../src/db';
import { runServerTool } from '../src/agent/tools';
import { newState } from '../src/agent/types';

const day = (offset: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(h, m, 0, 0);
  return d;
};
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

describe('server tools', () => {
  let branchId: number;
  let movieId: number;
  let early: number;
  let late: number;
  const userIds: number[] = [];

  beforeAll(async () => {
    const b = await prisma.branch.create({ data: { name: `테스트지점-${Date.now()}`, address: 'x', lat: 37.5, lng: 127 } });
    branchId = b.id;
    const m = await prisma.movie.create({
      data: { title: '에이전트 테스트 영화', genre: 'T', runningTimeMin: 100, ageRating: 'ALL', satisfactionPercent: 1, bookingRatePercent: 1, cumulativeViewers: '0' },
    });
    movieId = m.id;
    early = (await prisma.showtime.create({ data: { movieId, branchId, theaterName: 't', startAt: day(1, 14), totalSeats: 84, cols: 14 } })).id;
    late = (await prisma.showtime.create({ data: { movieId, branchId, theaterName: 't', startAt: day(1, 20), totalSeats: 84, cols: 14 } })).id;
    const u = await prisma.user.create({ data: { username: `agt_${Date.now()}`, email: `agt_${Date.now()}@t.com`, phone: `010-9${Date.now() % 1000}-0000`, passwordHash: 'x' } });
    userIds.push(u.id);
    await prisma.booking.create({ data: { showtimeId: late, seatLabel: 'C7', userId: u.id, category: 'ADULT', price: 1 } });
  });

  afterAll(async () => {
    await prisma.booking.deleteMany({ where: { showtimeId: { in: [early, late] } } });
    await prisma.showtime.deleteMany({ where: { movieId } });
    await prisma.movie.delete({ where: { id: movieId } });
    await prisma.branch.delete({ where: { id: branchId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('list_showtimes는 after 이후 회차만 준다', async () => {
    const r = (await runServerTool('list_showtimes', { branchId, date: ymd(day(1, 0)), after: '19:00' }, newState(), new Date())) as any[];
    expect(r.map((s) => s.showtimeId)).toEqual([late]);
    expect(r[0].freeSeats).toBe(83);
  });

  it('rank_seats는 예매된 좌석을 피한다', async () => {
    const r = (await runServerTool('rank_seats', { showtimeId: late, count: 2, preference: 'center' }, newState(), new Date())) as any;
    expect(r.options[0].seats).toEqual(['D7', 'D8']);
  });

  it('propose_booking은 예매된 좌석이면 거절하고 제안을 만들지 않는다', async () => {
    const state = newState();
    const r = (await runServerTool('propose_booking', { showtimeId: late, counts: { ADULT: 2 }, seats: ['C7', 'C8'] }, state, new Date())) as any;
    expect(r.error).toContain('C7');
    expect(state.proposal).toBeNull();
  });

  it('propose_booking 성공 시 state.proposal에 저장', async () => {
    const state = newState();
    const r = (await runServerTool('propose_booking', { showtimeId: late, counts: { ADULT: 2 }, seats: ['D7', 'D8'] }, state, new Date())) as any;
    expect(r.ok).toBe(true);
    expect(state.proposal?.seats).toEqual(['D7', 'D8']);
    expect(state.proposal?.view.booked).toContain('C7');
  });

  it('모르는 도구는 에러 객체', async () => {
    expect(await runServerTool('nope', {}, newState(), new Date())).toEqual({ error: '알 수 없는 도구: nope' });
  });
});
