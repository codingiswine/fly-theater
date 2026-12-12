import { prisma } from '../src/db';
import { BrowserAction, Counts, Observation, Proposal, totalOf, ZERO_COUNTS } from '../src/agent/types';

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
    if (a.type === 'set_counts') {
      this.counts = a.counts;
      this.selected = [];
      return { ok: true, detail: `인원 입력 완료: ${JSON.stringify(a.counts)}`, path: this.path };
    }
    if (a.type === 'click_seats') {
      const bad = a.seats.filter((s) => this.booked.has(s));
      if (bad.length) return { ok: false, detail: `선택할 수 없는 좌석(이미 예매됨): ${bad.join(',')}`, path: this.path };
      if (a.seats.length !== totalOf(this.counts)) return { ok: false, detail: '좌석 수와 인원이 다르다.', path: this.path };
      this.selected = a.seats;
      return { ok: true, detail: `좌석 선택 완료: ${a.seats.join(',')}`, path: this.path };
    }
    if (this.selected.length === 0 || this.selected.length !== totalOf(this.counts)) {
      return { ok: false, detail: '좌석 선택이 끝나지 않았다.', path: this.path };
    }
    this.checkout = { showtimeId: Number(seatPage[1]), counts: this.counts, seats: this.selected };
    this.path = `${this.path}/checkout`;
    return { ok: true, detail: `페이지 도착: ${this.path}`, path: this.path };
  }
}
