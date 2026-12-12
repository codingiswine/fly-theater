import { JSDOM } from 'jsdom';
const agentSnapshot = require('../src/public/agent-snapshot.js');

const render = (url: string, body: string) => new JSDOM(`<!DOCTYPE html><html><head><title>Fly</title></head><body>${body}</body></html>`, { url }).window.document;

const NAV = `<nav><a href="/bookings">마이페이지</a><form action="/logout"><button>로그아웃</button></form></nav>
<aside id="agentPanel"><a href="/movies">패널</a></aside>`;
const FOOTER = `<footer><a href="/support">고객센터</a></footer>`;

describe('agentSnapshot', () => {
  it('시간표: 날짜 탭·회차·영화 링크에 ref를 붙이고 내비·패널·외부 링크는 뺀다', () => {
    const doc = render(
      'http://x/movies/3?date=2026-12-13',
      `${NAV}
      <aside class="movie-sidebar"><a class="movie-sidebar-item active" href="/movies/3?date=2026-12-13"><span>블랙 활주로</span></a></aside>
      <div class="date-strip"><a class="date-item selected" href="/movies/3?date=2026-12-13"><span>13</span> <span>토</span></a></div>
      <a class="showtime-btn" href="/showtimes/10" data-start="2026-12-13T10:30:00.000Z"><span class="showtime-time"> 19:30 </span><span class="showtime-seats"> 강남 · 9층 · 1관 · 80/84 </span></a>
      <a href="https://evil.example">외부</a><a href="//evil.example">외부2</a>
      ${FOOTER}`
    );
    const s = agentSnapshot(doc);
    expect(s.path).toBe('/movies/3?date=2026-12-13');
    expect(s.elements).toEqual([
      { ref: 1, kind: 'link', text: '블랙 활주로', href: '/movies/3?date=2026-12-13', selected: true },
      { ref: 2, kind: 'date_tab', text: '2026-12-13 (13 토)', href: '/movies/3?date=2026-12-13', selected: true },
      { ref: 3, kind: 'showtime', text: '2026-12-13 19:30 강남 · 9층 · 1관 · 80/84', href: '/showtimes/10' },
    ]);
    expect(doc.querySelector('[data-agent-ref="3"]')?.className).toBe('showtime-btn');
    expect(s.text).not.toContain('마이페이지');
    expect(s.text).not.toContain('고객센터');
  });

  it('영화 목록의 예매하기 링크에 포스터 alt로 제목을 붙인다', () => {
    const doc = render(
      'http://x/movies',
      `<div class="movie-card"><a href="/movies/3/detail"><img alt="블랙 활주로 포스터"><span>1</span></a><a class="movie-book-btn" href="/movies/3">예매하기</a></div>`
    );
    expect(agentSnapshot(doc).elements.map((e: any) => e.text)).toEqual(['블랙 활주로 · 1', '블랙 활주로 · 예매하기']);
  });

  const SEAT_PAGE = `${NAV}
    <p id="bookError" class="error" style="display:none;">숨은 오류</p>
    <div class="ticket-type"><span class="ticket-type-label">성인<br><small>15,000원</small></span>
      <button class="counter-btn" data-category="ADULT" data-delta="-1">-</button><span id="count-ADULT">2</span>
      <button class="counter-btn" data-category="ADULT" data-delta="1">+</button></div>
    <span id="count-TEEN">0</span><span id="count-SENIOR">0</span><span id="count-DISABLED">0</span>
    <div class="ticket-type"><span class="ticket-type-label">경로<br><small>7,000원</small></span>
      <button class="counter-btn" data-category="SENIOR" data-delta="1">+</button></div>
    <button id="resetBtn">초기화</button>
    <div class="seat-grid">
      <div class="seat-row"><div class="seat booked">A1</div><button class="seat selected" data-label="A2">A2</button><button class="seat" data-label="A3">A3</button></div>
      <div class="seat-row"><button class="seat" data-label="B1">B1</button><div class="seat booked">B2</div></div>
    </div>
    <button id="confirmBookBtn" disabled>결제하기</button>
    <div id="seniorModal" class="modal-overlay" style="display:flex;"><button class="modal-confirm" data-confirm="SENIOR">확인</button></div>
    <div id="disabledModal" class="modal-overlay" style="display:none;"><button class="modal-confirm" data-confirm="DISABLED">확인</button></div>
    <div id="checkoutModal" class="modal-overlay" style="display:none;"><button id="checkoutConfirmBtn">확인하고 결제하기</button></div>
    ${FOOTER}`;

  it('좌석 페이지: 빈 좌석·인원 버튼·열린 모달 확인·결제 페이지 버튼과 좌석 상태', () => {
    const doc = render('http://x/showtimes/10', SEAT_PAGE);
    const s = agentSnapshot(doc);
    expect(s.elements).toEqual([
      { ref: 1, kind: 'counter', text: '성인 -', category: 'ADULT', delta: -1 },
      { ref: 2, kind: 'counter', text: '성인 +', category: 'ADULT', delta: 1 },
      { ref: 3, kind: 'counter', text: '경로 +', category: 'SENIOR', delta: 1 },
      { ref: 4, kind: 'reset', text: '초기화' },
      { ref: 5, kind: 'seat', text: 'A2', label: 'A2', selected: true },
      { ref: 6, kind: 'seat', text: 'A3', label: 'A3' },
      { ref: 7, kind: 'seat', text: 'B1', label: 'B1' },
      { ref: 8, kind: 'checkout', text: '결제하기' },
      { ref: 9, kind: 'modal_confirm', text: '확인', category: 'SENIOR' },
    ]);
    expect(s.seatPage).toEqual({
      showtimeId: 10,
      totalSeats: 5,
      cols: 3,
      booked: ['A1', 'B2'],
      selected: ['A2'],
      counts: { ADULT: 2, TEEN: 0, SENIOR: 0, DISABLED: 0 },
      error: '',
    });
    expect(s.text).not.toContain('숨은 오류');
    expect(s.text).not.toContain('B1');
  });

  it('결제 확인 창이 열리면 그 창의 버튼이 checkout이 되고, 오류 글을 읽는다', () => {
    const doc = render('http://x/showtimes/10', SEAT_PAGE);
    (doc.getElementById('checkoutModal') as HTMLElement).style.display = 'flex';
    const err = doc.getElementById('bookError') as HTMLElement;
    err.style.display = '';
    err.textContent = '선택 가능한 좌석 수를 초과했습니다.';
    const s = agentSnapshot(doc);
    expect(s.elements.filter((e: any) => e.kind === 'checkout')).toEqual([expect.objectContaining({ text: '확인하고 결제하기' })]);
    expect(s.seatPage.error).toBe('선택 가능한 좌석 수를 초과했습니다.');
  });

  it('결제 페이지에서는 결제 버튼을 포함해 아무 요소도 내보내지 않는다', () => {
    const doc = render(
      'http://x/showtimes/10/checkout?seats=A2',
      `<form action="/showtimes/10/pay"><button type="submit" id="payBtn">15,000원 결제하기</button><a href="/showtimes/10">좌석 다시 선택</a></form>`
    );
    const s = agentSnapshot(doc);
    expect(s.elements).toEqual([]);
    expect(doc.querySelector('[data-agent-ref]')).toBeNull();
  });

  it('스냅샷마다 ref를 새로 매기고 이전 ref는 지운다', () => {
    const doc = render('http://x/movies', `<a href="/movies/1">A</a><a href="/movies/2">B</a>`);
    agentSnapshot(doc);
    doc.querySelector('a')!.remove();
    const s = agentSnapshot(doc);
    expect(s.elements).toEqual([{ ref: 1, kind: 'link', text: 'B', href: '/movies/2' }]);
    expect(doc.querySelectorAll('[data-agent-ref]')).toHaveLength(1);
  });
});
