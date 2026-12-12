import { BrowserAction, Counts, PageElement, Proposal, Snapshot, totalOf } from './types';

export type GateResult = { allow: true; approved: Proposal | null; notice?: string } | { allow: false; reason: string };

const NEED_APPROVAL = '사용자 승인 전에는 이 행동을 할 수 없다. propose_booking으로 제안하고 사용자 확인을 기다려라.';
const deny = (reason: string): GateResult => ({ allow: false, reason });

// 승인 없이 볼 수 있는 페이지: 영화 목록·상세·시간표(날짜), 좌석 페이지(보기만).
const VIEWABLE = /^\/(movies(\/\d+(\/detail|\?date=\d{4}-\d{2}-\d{2})?)?|showtimes\/\d+)$/;
const PAYMENT = /^\/showtimes\/\d+\/(checkout|pay)/;
const pathOnly = (p: string) => p.split('?')[0];
const sameCounts = (a: Counts, b: Counts) =>
  a.ADULT === b.ADULT && a.TEEN === b.TEEN && a.SENIOR === b.SENIOR && a.DISABLED === b.DISABLED;

function checkPath(path: string, approved: Proposal | null): GateResult {
  if (PAYMENT.test(path)) return deny('결제 단계는 사용자가 직접 한다. 결제 페이지 이동·결제는 할 수 없다.');
  if (!VIEWABLE.test(path)) return deny('허용되지 않은 경로다. /movies, /movies/:id(?date=YYYY-MM-DD), /movies/:id/detail, /showtimes/:id만 갈 수 있다.');
  return { allow: true, approved };
}

// 판정은 LLM이 붙인 설명(note)이 아니라 서버가 저장한 스냅샷의 요소로 한다.
export function checkAction(action: BrowserAction, approved: Proposal | null, snapshot: Snapshot | null): GateResult {
  if (action.type === 'navigate') return checkPath(action.path, approved);

  const el = snapshot?.elements.find((e) => e.ref === action.ref);
  if (!snapshot || !el) return deny(`현재 화면에 ref ${action.ref} 요소가 없다. 최신 스냅샷의 ref를 써라.`);
  if (PAYMENT.test(snapshot.path)) return deny('결제 페이지에서는 아무것도 누를 수 없다. 결제는 사용자가 한다.');
  if (el.href !== undefined) return checkPath(el.href, approved);

  if (!approved) return deny(NEED_APPROVAL);
  const sp = snapshot.seatPage;
  if (pathOnly(snapshot.path) !== `/showtimes/${approved.showtimeId}` || !sp || sp.showtimeId !== approved.showtimeId) {
    return deny('승인한 회차의 좌석 페이지에서만 할 수 있다.');
  }
  return checkSeatPageClick(el, approved, snapshot);
}

function checkSeatPageClick(el: PageElement, approved: Proposal, snapshot: Snapshot): GateResult {
  const sp = snapshot.seatPage!;
  const ok: GateResult = { allow: true, approved };

  switch (el.kind) {
    case 'reset':
      return ok;
    case 'counter':
      if (!el.category) return deny('알 수 없는 인원 버튼이다.');
      if (el.delta === -1) return ok;
      return sp.counts[el.category] < approved.counts[el.category]
        ? ok
        : deny(`승인한 ${el.category} 인원(${approved.counts[el.category]})을 넘는다. 인원을 바꾸려면 다시 제안해라.`);
    case 'modal_confirm':
      if (!el.category) return deny('알 수 없는 확인 버튼이다.');
      return sp.counts[el.category] < approved.counts[el.category] ? ok : deny(`승인한 ${el.category} 인원이 이미 찼다.`);
    case 'seat':
      return checkSeat(el.label ?? '', approved, snapshot);
    case 'checkout': {
      const sel = [...sp.selected].sort().join(',');
      const want = [...approved.seats].sort().join(',');
      if (!sameCounts(sp.counts, approved.counts)) return deny('화면의 인원이 승인한 인원과 다르다. 인원부터 맞춰라.');
      if (sp.selected.length !== totalOf(approved.counts) || sel !== want) {
        return deny(`선택한 좌석(${sp.selected.join(',') || '없음'})이 승인한 좌석(${approved.seats.join(',')})과 다르다.`);
      }
      return ok;
    }
    default:
      return deny('좌석 페이지에서 누를 수 없는 요소다.');
  }
}

function checkSeat(label: string, approved: Proposal, snapshot: Snapshot): GateResult {
  const sp = snapshot.seatPage!;
  if (sp.selected.includes(label)) return deny(`${label}은(는) 이미 선택돼 있다. 다시 누르면 선택이 풀린다.`);
  if (approved.seats.includes(label)) return { allow: true, approved };

  // 승인 밖 좌석은 대체로만 허용: 승인 좌석이 선점됐거나 이미 대체가 시작된 경우.
  if (sp.selected.length >= totalOf(approved.counts)) return deny('승인한 인원만큼 좌석을 이미 골랐다.');
  const free = new Set(snapshot.elements.filter((e) => e.kind === 'seat').map((e) => e.label));
  const lost = approved.seats.filter((s) => !sp.selected.includes(s) && (sp.booked.includes(s) || !free.has(s)));
  const replace = lost[0] ?? (approved.reseated ? approved.seats.find((s) => !sp.selected.includes(s)) : undefined);
  if (!replace) return deny(`승인한 좌석(${approved.seats.join(',')})이 비어 있다. 승인 좌석을 눌러라. 좌석을 바꾸려면 다시 제안해라.`);

  const seats = approved.seats.map((s) => (s === replace ? label : s));
  return {
    allow: true,
    approved: { ...approved, seats, reseated: true },
    notice: `좌석이 ${approved.seats.join('·')}에서 ${seats.join('·')}(으)로 바뀌었습니다.`,
  };
}
