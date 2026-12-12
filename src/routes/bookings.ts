import { Router } from 'express';
import { Prisma, TicketCategory, PaymentMethod } from '@prisma/client';
import { prisma } from '../db';
import { requireLogin } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';

export const bookingsRouter = Router();

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CARD: '신용/체크카드',
  KAKAO_PAY: '카카오페이',
  NAVER_PAY: '네이버페이',
  BANK_TRANSFER: '무통장입금',
};

// 취소/환불 정책 — 결제 화면에서 동의를 받고, 서버에서도 동의 여부를 확인한다.
export const CANCEL_POLICY = [
  '온라인 예매는 영화 상영시간 20분전까지 취소 가능하며, 20분 이후 현장 취소만 가능합니다.',
  '현장 취소 시 영화 상영시간 이전까지만 가능합니다.',
];

// 위 CANCEL_POLICY[0]이 실제로 지켜지도록, 취소 요청 시점의 상영시간까지
// 남은 시간을 서버에서 직접 대조한다. 화면에서만 막으면 API를 직접 호출해
// 20분 이내에도 온라인 취소가 가능해지므로 여기서도 확인해야 한다.
const ONLINE_CANCEL_CUTOFF_MS = 20 * 60 * 1000;

// 사람이 읽고 부를 수 있는 길이의 예매번호. 한 번의 결제로 잡힌 좌석들이 공유한다.
function makeReservationNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const suffix = Math.random().toString(36).toUpperCase().slice(2, 8);
  return `F${ymd}-${suffix}`;
}

// 상영 시각에 따라 세 시간대(조조/일반/심야)로 요금이 갈린다. 경로·우대는
// 시간대와 무관하게 고정 요금이라 세 밴드에서 값이 같다.
const TICKET_PRICES_BY_BAND = {
  MORNING: { ADULT: 11000, TEEN: 8000, SENIOR: 7000, DISABLED: 5000 },
  REGULAR: { ADULT: 15000, TEEN: 12000, SENIOR: 7000, DISABLED: 5000 },
  LATE_NIGHT: { ADULT: 9000, TEEN: 9000, SENIOR: 7000, DISABLED: 5000 },
} satisfies Record<string, Record<TicketCategory, number>>;

// 조조는 10시 이전 시작, 심야는 23시 이후(23시 정각 포함) 시작 회차에 적용된다.
export function ticketPricesFor(startAt: Date): Record<TicketCategory, number> {
  const hour = startAt.getHours();
  if (hour < 10) return TICKET_PRICES_BY_BAND.MORNING;
  if (hour >= 23) return TICKET_PRICES_BY_BAND.LATE_NIGHT;
  return TICKET_PRICES_BY_BAND.REGULAR;
}

export const CATEGORY_LABELS: Record<TicketCategory, string> = {
  ADULT: '성인',
  TEEN: '청소년',
  SENIOR: '경로',
  DISABLED: '우대',
};

// Generates row-major seat labels for `totalSeats` seats, `cols` per row.
// The last row is partial when totalSeats isn't a clean multiple of cols
// (e.g. 67 seats / 14 cols -> 4 full rows + a final row of 11).
export function seatLabels(totalSeats: number, cols: number): string[] {
  const labels: string[] = [];
  let remaining = totalSeats;
  let r = 0;
  while (remaining > 0) {
    const rowLetter = String.fromCharCode(65 + r);
    const seatsInRow = Math.min(cols, remaining);
    for (let c = 1; c <= seatsInRow; c++) {
      labels.push(`${rowLetter}${c}`);
    }
    remaining -= seatsInRow;
    r++;
  }
  return labels;
}

// "A10"처럼 열 번호가 두 자리인 좌석이 있어 문자열 정렬로는 A10이 A9보다 앞서므로,
// 행 문자와 열 숫자를 나눠 비교한다. 화면 표시용으로만 쓴다.
function sortSeatLabels(labels: string[]): string[] {
  return [...labels].sort((a, b) =>
    a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : Number(a.slice(1)) - Number(b.slice(1))
  );
}

// 모든 상영관의 맨 앞줄(A) 가운데 두 자리는 우대(장애인) 전용석으로 지정한다.
// 한 줄이 너무 좁으면(예: 2열) "가운데 두 자리"가 앞줄 전체가 되어버려 의미가
// 없으므로, 실제 상영관 규모(4열 이상)에서만 적용한다.
export function priorityDisabledSeats(cols: number): Set<string> {
  if (cols < 4) return new Set();
  const mid = Math.floor(cols / 2);
  return new Set([`A${mid}`, `A${mid + 1}`]);
}

bookingsRouter.get('/showtimes/:id', requireLogin, asyncHandler(async (req, res) => {
  const showtimeId = Number(req.params.id);
  const showtime = await prisma.showtime.findUnique({
    where: { id: showtimeId },
    include: { movie: true, bookings: { where: { cancelledAt: null } } },
  });
  if (!showtime) return res.status(404).render('error', { status: 404, message: '상영 정보를 찾을 수 없습니다.' });
  // 지난 회차의 좌석 페이지로 직접 들어오면 해당 영화 상영시간표로 되돌린다.
  if (showtime.startAt.getTime() <= Date.now()) {
    return res.redirect(`/movies/${showtime.movieId}`);
  }

  const booked = new Set(showtime.bookings.map((b) => b.seatLabel));
  const priority = priorityDisabledSeats(showtime.cols);
  const seats = seatLabels(showtime.totalSeats, showtime.cols).map((label) => ({
    label,
    booked: booked.has(label),
    priority: priority.has(label),
  }));
  const rows = Math.ceil(showtime.totalSeats / showtime.cols);
  res.render('showtimeSeats', {
    showtime,
    seats,
    rows,
    prices: ticketPricesFor(showtime.startAt),
    breadcrumb: [
      { label: '영화 목록', href: '/movies' },
      { label: '예매', href: `/movies/${showtime.movieId}` },
      { label: '좌석 선택' },
    ],
  });
}));

type OrderCheck =
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      showtime: Prisma.ShowtimeGetPayload<{ include: { movie: true } }>;
      seats: string[];
      counts: Record<TicketCategory, number>;
      categoryBySeat: TicketCategory[];
      prices: Record<TicketCategory, number>;
      totalPrice: number;
    };

// 좌석/인원 조합이 이 회차에 대해 유효한지 확인한다. 좌석 페이지 → 결제 페이지 →
// 결제 세 단계에서 같은 규칙을 써야 해서 한 곳으로 모았다.
export async function validateOrder(
  showtimeId: number,
  rawSeats: unknown,
  rawCounts: { adultCount: unknown; teenCount: unknown; seniorCount: unknown; disabledCount: unknown }
): Promise<OrderCheck> {
  const seats = Array.isArray(rawSeats)
    ? (rawSeats as string[])
    : typeof rawSeats === 'string'
      ? rawSeats.split(',').map((s) => s.trim()).filter(Boolean)
      : [];

  const counts: Record<TicketCategory, number> = {
    ADULT: Number(rawCounts.adultCount) || 0,
    TEEN: Number(rawCounts.teenCount) || 0,
    SENIOR: Number(rawCounts.seniorCount) || 0,
    DISABLED: Number(rawCounts.disabledCount) || 0,
  };
  const totalTickets = counts.ADULT + counts.TEEN + counts.SENIOR + counts.DISABLED;
  if (Object.values(counts).some((n) => !Number.isInteger(n) || n < 0)) {
    return { ok: false, status: 400, error: '관람 인원이 올바르지 않습니다.' };
  }

  if (seats.length === 0 || totalTickets === 0) {
    return { ok: false, status: 400, error: '관람인원과 좌석을 선택해주세요.' };
  }
  if (seats.length !== totalTickets) {
    return { ok: false, status: 400, error: '선택한 좌석 수와 관람인원 수가 일치하지 않습니다.' };
  }

  const showtime = await prisma.showtime.findUnique({
    where: { id: showtimeId },
    include: { movie: true },
  });
  if (!showtime) {
    return { ok: false, status: 404, error: '상영 정보를 찾을 수 없습니다.' };
  }
  if (showtime.startAt.getTime() <= Date.now()) {
    return { ok: false, status: 400, error: '이미 상영이 시작된 회차는 예매할 수 없습니다.' };
  }

  // 좌석 그리드는 서버가 totalSeats/cols로 정의하므로, 클라이언트가 보낸
  // 좌석 번호도 그 그리드 안에 실제로 존재하는지 여기서 확인한다.
  const validSeats = new Set(seatLabels(showtime.totalSeats, showtime.cols));
  const unknownSeat = seats.find((label) => !validSeats.has(label));
  if (unknownSeat) {
    return { ok: false, status: 400, error: `상영관에 없는 좌석입니다: ${unknownSeat}` };
  }
  if (new Set(seats).size !== seats.length) {
    return { ok: false, status: 400, error: '같은 좌석을 중복해서 선택할 수 없습니다.' };
  }

  const categoryBySeat: TicketCategory[] = [
    ...Array(counts.ADULT).fill('ADULT' as TicketCategory),
    ...Array(counts.TEEN).fill('TEEN' as TicketCategory),
    ...Array(counts.SENIOR).fill('SENIOR' as TicketCategory),
    ...Array(counts.DISABLED).fill('DISABLED' as TicketCategory),
  ];
  const prices = ticketPricesFor(showtime.startAt);
  const totalPrice = categoryBySeat.reduce((sum, c) => sum + prices[c], 0);

  const priority = priorityDisabledSeats(showtime.cols);
  const priorityViolation = seats.find((label, i) => priority.has(label) && categoryBySeat[i] !== 'DISABLED');
  if (priorityViolation) {
    return { ok: false, status: 400, error: `${priorityViolation}은(는) 우대(장애인) 전용 좌석입니다.` };
  }

  return { ok: true, showtime, seats, counts, categoryBySeat, prices, totalPrice };
}

// 결제 페이지: 좌석 선택 화면에서 넘어온 좌석/인원을 서버가 다시 검증해서
// 예매 정보와 금액 명세를 보여주고, 결제수단과 취소정책 동의를 받는다.
bookingsRouter.get('/showtimes/:id/checkout', requireLogin, asyncHandler(async (req, res) => {
  const showtimeId = Number(req.params.id);
  const q = req.query;
  const check = await validateOrder(showtimeId, q.seats, {
    adultCount: q.adultCount,
    teenCount: q.teenCount,
    seniorCount: q.seniorCount,
    disabledCount: q.disabledCount,
  });
  if (!check.ok) {
    return res.status(check.status).type('text/plain').send(check.error);
  }

  const { showtime, seats, counts, prices, totalPrice } = check;
  const lines = (Object.keys(counts) as TicketCategory[])
    .filter((c) => counts[c] > 0)
    .map((c) => ({
      label: CATEGORY_LABELS[c],
      count: counts[c],
      unitPrice: prices[c],
      amount: counts[c] * prices[c],
    }));

  // 결제(POST /pay)가 성공해야만 Booking이 생기므로, 이 기록이 없으면
  // "좌석까지 골랐지만 결제는 안 한 사람"이 DB 어디에도 남지 않는다. 새로고침
  // 때마다 한 줄씩 쌓이는 단순한 방식이지만, 이탈 지점을 마케팅에 활용하려면
  // 완벽한 중복 제거보다 최소한의 기록이 우선이라고 판단했다.
  await prisma.checkoutAttempt.create({
    data: { userId: req.session.userId!, showtimeId, seats: seats.join(','), totalPrice },
  });

  res.render('checkout', {
    showtime,
    seats,
    // 화면에는 좌석 순서대로 보여준다. seats 자체는 관람인원이 좌석에 배정되는
    // 순서(성인→청소년→경로→우대)와 맞물려 있어 정렬하면 안 되므로 따로 넘긴다.
    seatsForDisplay: sortSeatLabels(seats),
    counts,
    lines,
    totalPrice,
    cancelPolicy: CANCEL_POLICY,
    paymentMethods: Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => ({ value, label })),
    breadcrumb: [
      { label: '영화 목록', href: '/movies' },
      { label: '예매', href: `/movies/${showtime.movieId}` },
      { label: '좌석 선택', href: `/showtimes/${showtime.id}` },
      { label: '결제' },
    ],
  });
}));

// 실제 결제 처리. PG사 연동 없이 결제수단만 기록하는 모의 결제이며,
// 좌석 확정은 기존 예매와 똑같이 하나의 트랜잭션으로 묶는다.
bookingsRouter.post('/showtimes/:id/pay', requireLogin, asyncHandler(async (req, res) => {
  const showtimeId = Number(req.params.id);
  const { seats, adultCount, teenCount, seniorCount, disabledCount } = req.body;
  const { paymentMethod, agreeCancelPolicy } = req.body;

  const check = await validateOrder(showtimeId, seats, {
    adultCount,
    teenCount,
    seniorCount,
    disabledCount,
  });
  if (!check.ok) {
    return res.status(check.status).type('text/plain').send(check.error);
  }
  // 체크박스는 화면에서도 막지만, 폼을 직접 만들어 보내는 경우까지 막으려면
  // 서버에서 동의 여부를 한 번 더 확인해야 한다.
  if (!agreeCancelPolicy) {
    return res.status(400).send('취소/환불 정책에 동의해야 결제할 수 있습니다.');
  }
  if (!Object.prototype.hasOwnProperty.call(PAYMENT_METHOD_LABELS, paymentMethod)) {
    return res.status(400).send('결제수단을 선택해주세요.');
  }

  const { seats: seatList, categoryBySeat, prices } = check;
  const reservationNo = makeReservationNo();

  try {
    await prisma.$transaction(
      seatList.map((seatLabel, i) =>
        prisma.booking.create({
          data: {
            showtimeId,
            seatLabel,
            userId: req.session.userId!,
            category: categoryBySeat[i],
            price: prices[categoryBySeat[i]],
            reservationNo,
            paymentMethod: paymentMethod as PaymentMethod,
          },
        })
      )
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return res.status(409).send('이미 예약된 좌석이 포함되어 있습니다. 좌석을 다시 선택해주세요.');
    }
    throw err;
  }

  // 결제까지 이어진 시도는 이탈이 아니므로 completedAt을 채운다.
  await prisma.checkoutAttempt.updateMany({
    where: { userId: req.session.userId!, showtimeId, seats: seatList.join(','), completedAt: null },
    data: { completedAt: new Date() },
  });

  res.redirect(`/bookings/complete?no=${encodeURIComponent(reservationNo)}`);
}));

// 예매 완료 화면. 예매번호로 조회하되 본인 예매인지 확인한다.
bookingsRouter.get('/bookings/complete', requireLogin, asyncHandler(async (req, res) => {
  const reservationNo = String(req.query.no || '');
  const bookings = await prisma.booking.findMany({
    where: { reservationNo, userId: req.session.userId! },
    include: { showtime: { include: { movie: true } } },
    orderBy: { seatLabel: 'asc' },
  });
  if (bookings.length === 0) {
    return res.status(404).render('error', { status: 404, message: '예매 내역을 찾을 수 없습니다.' });
  }

  const totalPrice = bookings.reduce((sum, b) => sum + b.price, 0);
  res.render('bookingComplete', {
    reservationNo,
    bookings,
    showtime: bookings[0].showtime,
    totalPrice,
    paymentMethodLabel: bookings[0].paymentMethod
      ? PAYMENT_METHOD_LABELS[bookings[0].paymentMethod]
      : '-',
    categoryLabels: CATEGORY_LABELS,
  });
}));

// 실제 영화관 마이페이지처럼 여러 섹션을 탭으로 묶은 화면. "내가 본 영화"·
// "결제내역"(예매내역/취소내역)·"나의 영화일기"는 이미 있는 Booking 데이터
// 위에 평점/한줄평/일기(MovieReview)만 얹어 실제 기능으로 두고, 1:1문의·
// 정보관리는 핵심 기능과 무관한 새 영역이라 탭만 두고
// "준비 중" 안내만 보여준다.
const MYPAGE_TABS = ['watched', 'payments', 'diary', 'inquiry', 'profile'] as const;
type MypageTab = (typeof MYPAGE_TABS)[number];

bookingsRouter.get('/bookings', requireLogin, asyncHandler(async (req, res) => {
  const userId = req.session.userId!;
  const tab: MypageTab = MYPAGE_TABS.includes(req.query.tab as MypageTab)
    ? (req.query.tab as MypageTab)
    : 'payments';
  const sub = req.query.sub === 'cancelled' ? 'cancelled' : 'reserved';

  let bookings: Prisma.BookingGetPayload<{ include: { showtime: { include: { movie: true } } } }>[] = [];
  let watchedMovies: { id: number; title: string }[] = [];
  let reviewByMovie: Record<number, { rating: number | null; comment: string | null; diary: string | null }> = {};

  if (tab === 'watched') {
    bookings = await prisma.booking.findMany({
      where: { userId, cancelledAt: null, showtime: { startAt: { lte: new Date() } } },
      include: { showtime: { include: { movie: true } } },
      orderBy: { showtime: { startAt: 'desc' } },
    });
    const reviews = await prisma.movieReview.findMany({
      where: { userId, movieId: { in: [...new Set(bookings.map((b) => b.showtime.movieId))] } },
    });
    reviewByMovie = Object.fromEntries(reviews.map((r) => [r.movieId, r]));
  } else if (tab === 'diary') {
    // "나의 영화 일기"는 좌석 단위가 아니라 영화 단위 화면이라 관람한 영화를
    // 중복 없이 한 번씩만 보여준다(같은 영화를 여러 좌석/여러 번 봤어도 한 장).
    const watchedBookings = await prisma.booking.findMany({
      where: { userId, cancelledAt: null, showtime: { startAt: { lte: new Date() } } },
      include: { showtime: { include: { movie: true } } },
      orderBy: { showtime: { startAt: 'desc' } },
    });
    const seen = new Set<number>();
    for (const b of watchedBookings) {
      if (seen.has(b.showtime.movieId)) continue;
      seen.add(b.showtime.movieId);
      watchedMovies.push(b.showtime.movie);
    }
    const reviews = await prisma.movieReview.findMany({
      where: { userId, movieId: { in: watchedMovies.map((m) => m.id) } },
    });
    reviewByMovie = Object.fromEntries(reviews.map((r) => [r.movieId, r]));
  } else if (tab === 'payments' && sub === 'cancelled') {
    bookings = await prisma.booking.findMany({
      where: { userId, cancelledAt: { not: null } },
      include: { showtime: { include: { movie: true } } },
      orderBy: { cancelledAt: 'desc' },
    });
  } else if (tab === 'payments') {
    bookings = await prisma.booking.findMany({
      where: { userId, cancelledAt: null },
      include: { showtime: { include: { movie: true } } },
      orderBy: { bookedAt: 'desc' },
    });
  }

  res.render('bookings', { bookings, categoryLabels: CATEGORY_LABELS, tab, sub, watchedMovies, reviewByMovie });
}));

bookingsRouter.post('/bookings/:id/cancel', requireLogin, asyncHandler(async (req, res) => {
  const bookingId = Number(req.params.id);
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, include: { showtime: true } });
  if (!booking || booking.userId !== req.session.userId || booking.cancelledAt) {
    return res.status(404).json({ error: '예매 내역을 찾을 수 없습니다.' });
  }
  if (booking.showtime.startAt.getTime() - Date.now() < ONLINE_CANCEL_CUTOFF_MS) {
    return res.status(400).json({ error: '영화 상영시간 20분 전까지만 온라인 취소가 가능합니다. 이후에는 현장에서 취소해주세요.' });
  }
  // 행을 지우지 않고 cancelledAt만 채운다 — 취소 이력을 남겨 고객 관리·
  // 마케팅 분석(취소율, 재예매 패턴 등)에 쓸 수 있게 하기 위함. 같은
  // 회차·좌석의 재예매는 마이그레이션에서 만든 부분 유니크 인덱스
  // (cancelledAt IS NULL 인 행끼리만 유니크)가 허용해준다.
  await prisma.booking.update({ where: { id: bookingId }, data: { cancelledAt: new Date() } });
  res.json({ ok: true });
}));
