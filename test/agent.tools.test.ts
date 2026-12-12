import { prisma } from '../src/db';
import { runServerTool } from '../src/agent/tools';
import { newState, Snapshot, ZERO_COUNTS } from '../src/agent/types';

const day = (offset: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(h, m, 0, 0);
  return d;
};
const onSeatPage = (showtimeId: number, booked: string[]): Snapshot => ({
  snapshotId: 's',
  path: `/showtimes/${showtimeId}`,
  title: 't',
  elements: [],
  seatPage: { showtimeId, totalSeats: 84, cols: 14, booked, selected: [], counts: { ...ZERO_COUNTS }, error: '' },
  text: '',
});

describe('server tools', () => {
  let branchId: number;
  let movieId: number;
  let late: number;
  const userIds: number[] = [];

  beforeAll(async () => {
    const b = await prisma.branch.create({ data: { name: `테스트지점-${Date.now()}`, address: 'x', lat: 37.5, lng: 127 } });
    branchId = b.id;
    const m = await prisma.movie.create({
      data: { title: '에이전트 테스트 영화', genre: 'T', runningTimeMin: 100, ageRating: 'ALL', satisfactionPercent: 1, bookingRatePercent: 1, cumulativeViewers: '0' },
    });
    movieId = m.id;
    late = (await prisma.showtime.create({ data: { movieId, branchId, theaterName: 't', startAt: day(1, 20), totalSeats: 84, cols: 14 } })).id;
    const u = await prisma.user.create({ data: { username: `agt_${Date.now()}`, email: `agt_${Date.now()}@t.com`, phone: `010-9${Date.now() % 1000}-0000`, passwordHash: 'x' } });
    userIds.push(u.id);
    await prisma.booking.create({ data: { showtimeId: late, seatLabel: 'C7', userId: u.id, category: 'ADULT', price: 1 } });
  });

  afterAll(async () => {
    await prisma.booking.deleteMany({ where: { showtimeId: late } });
    await prisma.showtime.deleteMany({ where: { movieId } });
    await prisma.movie.delete({ where: { id: movieId } });
    await prisma.branch.delete({ where: { id: branchId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('rank_seats는 현재 좌석 페이지 화면의 예매 좌석을 피한다', async () => {
    const state = { ...newState(), snapshot: onSeatPage(late, ['C7']) };
    const r = (await runServerTool('rank_seats', { count: 2, preference: 'center' }, state, new Date())) as any;
    expect(r.showtimeId).toBe(late);
    expect(r.options[0].seats).toEqual(['D7', 'D8']);
  });

  it('rank_seats는 좌석 페이지가 아니면 에러', async () => {
    const r = (await runServerTool('rank_seats', { count: 2, preference: 'center' }, newState(), new Date())) as any;
    expect(r.error).toContain('좌석 페이지');
  });

  it('없앤 조회 도구는 모르는 도구다', async () => {
    for (const name of ['list_showtimes', 'get_seat_map', 'get_movie_info']) {
      expect(await runServerTool(name, {}, newState(), new Date())).toEqual({ error: `알 수 없는 도구: ${name}` });
    }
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
