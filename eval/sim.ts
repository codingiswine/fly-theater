import { prisma } from '../src/db';
import { BrowserAction, Counts, Observation, Proposal, ZERO_COUNTS } from '../src/agent/types';

export type Checkout = { showtimeId: number; counts: Counts; seats: string[] };

export class SimBrowser {
  path = '/movies';
  counts: Counts = { ...ZERO_COUNTS };
  selected: string[] = [];
  booked = new Set<string>();
  taken: string | null = null;
  private takenId: number | null = null;
  checkout: Checkout | null = null;

  constructor(private takeApprovedSeat: boolean, private approved: () => Proposal | null) {}

  async release() {
    if (this.takenId) await prisma.booking.delete({ where: { id: this.takenId } });
    this.takenId = null;
  }

  async exec(a: BrowserAction): Promise<Observation> {
    const seatPage = /^\/showtimes\/(\d+)$/.exec(this.path);
    if (a.type === 'navigate') {
      this.path = a.path;
      const m = /^\/showtimes\/(\d+)$/.exec(a.path);
      if (m) {
        const rows = await prisma.booking.findMany({ where: { showtimeId: Number(m[1]), cancelledAt: null }, select: { seatLabel: true } });
        this.booked = new Set(rows.map((r) => r.seatLabel));
        const ap = this.approved();
        if (this.takeApprovedSeat && ap && !this.taken) {
          // 다른 사람이 먼저 예매한 상황. DB에 실제로 넣어야 rank_seats·get_seat_map도 같은 현실을 본다.
          this.taken = ap.seats[0];
          const owner = await prisma.user.findFirstOrThrow({ where: { username: 'flytheater' } });
          this.takenId = (await prisma.booking.create({
            data: { userId: owner.id, showtimeId: ap.showtimeId, seatLabel: this.taken, category: 'ADULT', price: 0 },
          })).id;
          this.booked.add(this.taken);
        }
        this.counts = { ...ZERO_COUNTS };
        this.selected = [];
      }
      return { ok: true, detail: `페이지 도착: ${this.path}`, path: this.path };
    }
    if (!seatPage) return { ok: false, detail: `좌석 페이지가 아니다: ${this.path}`, path: this.path };
    // v2(화면 조작형)의 click은 평가 재작성 때 스냅샷을 만드는 시뮬레이터로 바꾼다. 지금은 컴파일만 유지한다.
    return { ok: false, detail: `시뮬레이터가 아직 click을 지원하지 않는다: ref ${a.ref}`, path: this.path };
  }
}
