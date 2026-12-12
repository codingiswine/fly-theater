import { prisma } from '../db';
import { seatLabels, validateOrder } from '../routes/bookings';
import { nearbyBranches, resolveLocation } from './geo';
import { rankSeats, SeatPreference } from './seats';
import { AgentState, normCounts, ToolSpec, totalOf } from './types';

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});

const COUNTS_SCHEMA = {
  type: 'object',
  description: '권종별 인원. 성인 ADULT, 청소년 TEEN, 경로 SENIOR, 우대 DISABLED',
  properties: { ADULT: { type: 'integer' }, TEEN: { type: 'integer' }, SENIOR: { type: 'integer' }, DISABLED: { type: 'integer' } },
};

export const SERVER_TOOLS: ToolSpec[] = [
  fn('resolve_location', '서울 동·구 이름을 좌표로 바꾼다. 모호하면 후보를 준다.', { text: { type: 'string' } }, ['text']),
  fn('nearby_branches', '좌표에서 가까운 Fly Theater 지점을 거리순으로 준다.', { lat: { type: 'number' }, lng: { type: 'number' } }, ['lat', 'lng']),
  fn(
    'rank_seats',
    '지금 보고 있는 좌석 페이지에서 선호에 맞는 붙은 빈 좌석 묶음 상위 3개. 점수가 낮을수록 좋다. 좌석 페이지에서만 쓸 수 있다.',
    { count: { type: 'integer' }, preference: { type: 'string', enum: ['center', 'front', 'back'] } },
    ['count', 'preference']
  ),
  fn(
    'propose_booking',
    '사용자에게 회차·인원·좌석 제안 카드를 띄운다. 호출 후 "이 위치로 예매할까요?"라고 묻고 멈춘다.',
    { showtimeId: { type: 'integer' }, counts: COUNTS_SCHEMA, seats: { type: 'array', items: { type: 'string' } } },
    ['showtimeId', 'counts', 'seats']
  ),
];

const NOTE = { type: 'string', description: '사용자에게 보여 줄 짧은 한국어 진행 설명. 예: "블랙 활주로 상세로 이동"' };

export const BROWSER_TOOLS: ToolSpec[] = [
  fn('click', '현재 화면 스냅샷의 요소(ref)를 누른다.', { ref: { type: 'integer' }, note: NOTE }, ['ref', 'note']),
  fn('navigate', '현재 탭을 사이트 안 경로로 이동한다. /movies, /movies/:id?date=YYYY-MM-DD, /showtimes/:id', { path: { type: 'string' }, note: NOTE }, ['path', 'note']),
];

export const ALL_TOOLS = [...SERVER_TOOLS, ...BROWSER_TOOLS];
export const BROWSER_ACTION_NAMES = new Set(BROWSER_TOOLS.map((t) => t.function.name));

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

async function bookedSeats(showtimeId: number) {
  const rows = await prisma.booking.findMany({ where: { showtimeId, cancelledAt: null }, select: { seatLabel: true } });
  return new Set(rows.map((r) => r.seatLabel));
}

export async function runServerTool(name: string, args: Record<string, any>, state: AgentState, _now: Date): Promise<unknown> {
  switch (name) {
    case 'resolve_location':
      return resolveLocation(String(args.text ?? ''));

    case 'nearby_branches':
      return nearbyBranches({ lat: Number(args.lat), lng: Number(args.lng) });

    case 'rank_seats': {
      const sp = state.snapshot?.seatPage;
      if (!sp) return { error: '좌석 페이지에서만 쓸 수 있다. 먼저 회차를 눌러 좌석 페이지로 가라.' };
      const pref: SeatPreference = ['center', 'front', 'back'].includes(args.preference) ? args.preference : 'center';
      const options = rankSeats(sp.totalSeats, sp.cols, new Set(sp.booked), Number(args.count), pref);
      return options.length
        ? { showtimeId: sp.showtimeId, options }
        : { showtimeId: sp.showtimeId, options: [], note: '붙은 빈 좌석이 없다. 다른 회차를 확인해라.' };
    }

    case 'propose_booking': {
      const counts = normCounts(args.counts);
      const seats: string[] = Array.isArray(args.seats) ? args.seats.map(String) : [];
      const showtimeId = Number(args.showtimeId);
      const check = await validateOrder(showtimeId, seats, {
        adultCount: counts.ADULT,
        teenCount: counts.TEEN,
        seniorCount: counts.SENIOR,
        disabledCount: counts.DISABLED,
      });
      if (!check.ok) return { error: check.error };
      const booked = await bookedSeats(showtimeId);
      const taken = seats.filter((s) => booked.has(s));
      if (taken.length) return { error: `이미 예매된 좌석: ${taken.join(',')}` };
      const st = check.showtime;
      state.proposal = {
        showtimeId,
        counts,
        seats,
        view: {
          movie: st.movie.title,
          theater: st.theaterName,
          start: `${pad(st.startAt.getMonth() + 1)}/${pad(st.startAt.getDate())} ${hhmm(st.startAt)}`,
          seats,
          counts,
          totalPrice: check.totalPrice,
          totalSeats: st.totalSeats,
          cols: st.cols,
          booked: [...booked],
        },
      };
      return { ok: true, totalPrice: check.totalPrice, tickets: totalOf(counts), next: '"이 위치로 예매할까요?"라고 묻고 멈춰라.' };
    }

    default:
      return { error: `알 수 없는 도구: ${name}` };
  }
}

// seatLabels는 테스트·평가에서 좌석 존재 확인용으로 다시 내보낸다.
export { seatLabels };
