import { BrowserAction, Counts, Proposal } from './types';

export type GateResult = { allow: true; approved: Proposal | null; notice?: string } | { allow: false; reason: string };

const NEED_APPROVAL = '사용자 승인 전에는 이 행동을 할 수 없다. propose_booking으로 제안하고 사용자 확인을 기다려라.';
const sameCounts = (a: Counts, b: Counts) =>
  a.ADULT === b.ADULT && a.TEEN === b.TEEN && a.SENIOR === b.SENIOR && a.DISABLED === b.DISABLED;
const deny = (reason: string): GateResult => ({ allow: false, reason });

export function checkAction(action: BrowserAction, approved: Proposal | null, currentPath: string): GateResult {
  if (action.type === 'navigate') {
    if (/^\/movies(\/\d+)?$/.test(action.path)) return { allow: true, approved };
    const m = /^\/showtimes\/(\d+)$/.exec(action.path);
    if (!m) return deny('허용되지 않은 경로다. /movies, /movies/:id, 승인한 회차의 /showtimes/:id만 갈 수 있다.');
    if (!approved) return deny(NEED_APPROVAL);
    if (Number(m[1]) !== approved.showtimeId) return deny('승인한 회차가 아니다. 회차를 바꾸려면 다시 제안해라.');
    return { allow: true, approved };
  }

  if (!approved) return deny(NEED_APPROVAL);
  if (currentPath !== `/showtimes/${approved.showtimeId}`) return deny('승인한 회차의 좌석 페이지에서만 할 수 있다.');

  if (action.type === 'set_counts') {
    return sameCounts(action.counts, approved.counts)
      ? { allow: true, approved }
      : deny('승인한 인원과 다르다. 인원을 바꾸려면 다시 제안해라.');
  }

  if (action.type === 'click_seats') {
    const total = approved.counts.ADULT + approved.counts.TEEN + approved.counts.SENIOR + approved.counts.DISABLED;
    if (action.seats.length !== total) return deny(`좌석 수(${action.seats.length})가 승인한 인원(${total})과 다르다.`);
    const changed = action.seats.join(',') !== approved.seats.join(',');
    if (!changed) return { allow: true, approved };
    return {
      allow: true,
      approved: { ...approved, seats: action.seats },
      notice: `좌석이 ${approved.seats.join('·')}에서 ${action.seats.join('·')}(으)로 바뀌었습니다.`,
    };
  }

  return { allow: true, approved }; // go_to_checkout
}
