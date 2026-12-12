import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/db';
import { PageElement } from '../src/agent/types';
import { PageDriver } from '../eval/page';

const username = `evp${Date.now()}`;

// 평가용 페이지 구동기: 실제 앱 HTML + 페이지 스크립트로 영화 선택부터 결제 페이지까지 LLM 없이 눌러 본다.
describe('PageDriver', () => {
  const http = request.agent(app);
  const drv = new PageDriver(http);

  beforeAll(async () => {
    await http.post('/signup').send({ username, email: `${username}@t.com`, phone: `010-${1000 + Math.floor(Math.random() * 9000)}-${1000 + Math.floor(Math.random() * 9000)}`, password: 'Password1!', passwordConfirm: 'Password1!' });
    await http.post('/login').send({ username, password: 'Password1!' });
  });

  afterAll(async () => {
    drv.dom?.window.close();
    await prisma.checkoutAttempt.deleteMany({ where: { user: { username } } });
    await prisma.user.deleteMany({ where: { username } });
    await prisma.$disconnect();
  });

  const click = async (pick: (e: PageElement) => boolean) => {
    const el = drv.snapshot()!.elements.find(pick);
    if (!el) throw new Error(`요소 없음: ${drv.path}`);
    return drv.exec({ type: 'click', ref: el.ref, note: el.text });
  };

  it('영화 → 내일 탭 → 회차 → 인원·경로 안내·좌석 → 결제 확인 창 → 결제 페이지', async () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const tomorrow = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    await drv.load('/movies');
    await click((e) => e.text === '블랙 활주로 · 예매하기');
    expect(drv.path).toMatch(/^\/movies\/\d+$/);
    await click((e) => e.kind === 'date_tab' && e.text.startsWith(tomorrow));
    expect(drv.path).toMatch(new RegExp(`\\?date=${tomorrow}$`));
    const obs = await click((e) => e.kind === 'showtime' && e.text.startsWith(tomorrow));
    expect(obs).toEqual({ ok: true, detail: expect.stringMatching(/^페이지 도착: \/showtimes\/\d+ /), path: expect.stringMatching(/^\/showtimes\/\d+$/) });

    await click((e) => e.kind === 'counter' && e.category === 'ADULT' && e.delta === 1);
    await click((e) => e.kind === 'counter' && e.category === 'SENIOR' && e.delta === 1); // 경로는 안내 창부터 뜬다
    expect(drv.snapshot()!.seatPage!.counts.SENIOR).toBe(0);
    await click((e) => e.kind === 'modal_confirm' && e.category === 'SENIOR');
    expect(drv.snapshot()!.seatPage!.counts).toEqual({ ADULT: 1, TEEN: 0, SENIOR: 1, DISABLED: 0 });

    const free = drv.snapshot()!.elements.filter((e) => e.kind === 'seat' && /^[C-Z]/.test(e.label!)).slice(0, 2).map((e) => e.label);
    for (const label of free) expect((await click((e) => e.label === label)).ok).toBe(true);
    expect((await click((e) => e.kind === 'seat' && !free.includes(e.label))).detail).toBe('화면 오류: 선택 가능한 좌석 수를 초과했습니다.');
    expect(drv.snapshot()!.seatPage!.selected).toEqual(free);

    await click((e) => e.kind === 'checkout'); // 결제하기 → 확인 창
    expect(drv.path).toMatch(/^\/showtimes\/\d+$/);
    expect(drv.snapshot()!.elements.filter((e) => e.kind === 'checkout').map((e) => e.text)).toEqual(['확인하고 결제하기']);
    await click((e) => e.kind === 'checkout');

    const m = /^\/showtimes\/\d+\/checkout\?(.*)$/.exec(drv.path);
    expect(m).not.toBeNull();
    const q = new URLSearchParams(m![1]);
    expect(q.get('seats')).toBe(free.join(','));
    expect([q.get('adultCount'), q.get('seniorCount')]).toEqual(['1', '1']);
    expect(drv.status).toBe(200);
    expect(drv.snapshot()!.elements).toEqual([]);
  });
});
