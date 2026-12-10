import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/db';
import { MAX_LOGIN_FAILURES } from '../src/routes/auth';

const rand = () => Math.random().toString(36).slice(2, 8);
const randPhone = () => `010-${1000 + Math.floor(Math.random() * 9000)}-${1000 + Math.floor(Math.random() * 9000)}`;
const VALID_PASSWORD = 'Password1!';

// 테스트가 만든 계정은 afterAll에서 지워야 하므로 여기서 이름을 모아둔다.
// 실패할 것을 기대하는 회원가입(검증 테스트)도 그대로 담기지만, 그런 계정은
// 애초에 만들어지지 않아 deleteMany가 조용히 넘어간다.
const createdUsernames: string[] = [];
const signup = (username: string, email = `${username}@test.com`, phone = randPhone()) => {
  createdUsernames.push(username);
  return request(app)
    .post('/signup')
    .send({ username, email, phone, password: VALID_PASSWORD, passwordConfirm: VALID_PASSWORD });
};

// 사용자가 좌석을 실제로 확정하는 경로는 결제(POST /pay) 하나뿐이므로, 예매가
// 필요한 테스트는 모두 이 헬퍼로 결제까지 태운다. 매번 반복되는 결제수단·취소정책
// 동의만 여기서 채우고 좌석/인원은 각 테스트가 넘긴다. 성공 시 302(완료 화면으로
// 리다이렉트), 검증 실패 시 400/404, 좌석 선점 시 409가 돌아온다.
const book = (
  agent: ReturnType<typeof request.agent>,
  showtimeId: number,
  order: Record<string, unknown>
) =>
  agent
    .post(`/showtimes/${showtimeId}/pay`)
    .send({ paymentMethod: 'CARD', agreeCancelPolicy: 'on', ...order });

// 응답이 새로 내려준 세션 ID. express-session은 세션 ID가 바뀔 때만
// Set-Cookie를 다시 내리므로, 값이 없으면 기존 세션이 그대로 유지된 것이다.
function sessionIdOf(res: request.Response): string | undefined {
  const raw = res.headers['set-cookie'];
  if (!raw) return undefined;
  const cookies = Array.isArray(raw) ? raw : [raw];
  return cookies
    .find((c) => c.startsWith('connect.sid='))
    ?.split(';')[0]
    .split('=')[1];
}

const HOUR = 60 * 60 * 1000;

// 가격은 상영 시각의 시간대(조조/일반/심야)에 따라 달라지므로, "일반" 요금을
// 검증하는 픽스처는 테스트를 실행하는 시각과 무관하게 항상 일반 시간대(10~22시)에
// 걸리도록 시각을 고정한다. Date.now() + 24h만 쓰면 테스트 실행 시각의 시(hour)를
// 그대로 물려받아, 새벽/밤에 돌리면 조조·심야 요금으로 튀어버린다.
const atHour = (daysFromNow: number, hour: number) => {
  const d = new Date(Date.now() + daysFromNow * 24 * HOUR);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const regularBandTime = () => atHour(1, 14);
const morningBandTime = () => atHour(1, 9);
const lateNightBandTime = () => atHour(1, 23);

describe('booking flow', () => {
  let movieId: number;
  let showtimeId: number;
  let pastShowtimeId: number;
  let cancelShowtimeId: number;
  let payShowtimeId: number;
  let priorityShowtimeId: number;
  let morningShowtimeId: number;
  let lateNightShowtimeId: number;
  let soonShowtimeId: number;

  beforeAll(async () => {
    const movie = await prisma.movie.create({
      data: {
        title: 'Test Movie',
        genre: 'Test',
        runningTimeMin: 100,
        ageRating: '15',
        satisfactionPercent: 90,
        bookingRatePercent: 10,
        cumulativeViewers: '1.0만',
      },
    });
    movieId = movie.id;
    const showtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: regularBandTime(), totalSeats: 4, cols: 2 },
    });
    showtimeId = showtime.id;
    const pastShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: new Date(Date.now() - 2 * HOUR), totalSeats: 4, cols: 2 },
    });
    pastShowtimeId = pastShowtime.id;
    // 취소 테스트는 예매/중복예매 테스트가 이미 채워둔 좌석과 겹치지 않도록
    // 좌석이 넉넉한(A1~D2) 전용 회차를 따로 쓴다.
    const cancelShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: regularBandTime(), totalSeats: 8, cols: 2 },
    });
    cancelShowtimeId = cancelShowtime.id;
    // 결제 테스트도 다른 테스트가 잡아둔 좌석과 겹치지 않도록 전용 회차를 쓴다.
    const payShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: regularBandTime(), totalSeats: 8, cols: 2 },
    });
    payShowtimeId = payShowtime.id;
    // 앞줄 가운데 우대 전용석 테스트는 한 줄에 4석 이상 있어야 "가운데 두 자리"가
    // 의미 있으므로(cols=2인 다른 픽스처는 앞줄 전체가 가운데가 되어버림) 별도
    // 회차를 쓴다. cols=4 → 우대 전용석은 A2, A3.
    const priorityShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: regularBandTime(), totalSeats: 8, cols: 4 },
    });
    priorityShowtimeId = priorityShowtime.id;
    // 조조(10시 이전)/심야(23시 이후) 요금 검증 전용 회차.
    const morningShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: morningBandTime(), totalSeats: 4, cols: 2 },
    });
    morningShowtimeId = morningShowtime.id;
    const lateNightShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: lateNightBandTime(), totalSeats: 4, cols: 2 },
    });
    lateNightShowtimeId = lateNightShowtime.id;
    // 온라인 취소 20분 컷오프 테스트 전용 — 지금부터 10분 뒤 시작.
    const soonShowtime = await prisma.showtime.create({
      data: { movieId, theaterName: '1관', startAt: new Date(Date.now() + 10 * 60 * 1000), totalSeats: 4, cols: 2 },
    });
    soonShowtimeId = soonShowtime.id;
  });

  afterAll(async () => {
    const showtimeIds = [
      showtimeId,
      pastShowtimeId,
      cancelShowtimeId,
      payShowtimeId,
      priorityShowtimeId,
      morningShowtimeId,
      lateNightShowtimeId,
      soonShowtimeId,
    ];
    await prisma.movieReview.deleteMany({ where: { movieId } });
    await prisma.checkoutAttempt.deleteMany({ where: { showtimeId: { in: showtimeIds } } });
    await prisma.booking.deleteMany({ where: { showtimeId: { in: showtimeIds } } });
    await prisma.movieLike.deleteMany({ where: { movieId } });
    await prisma.showtime.deleteMany({ where: { id: { in: showtimeIds } } });
    await prisma.movie.delete({ where: { id: movieId } });
    // 계정은 위의 예매·좋아요·후기를 다 지운 뒤에야 FK에 걸리지 않고 지워진다.
    await prisma.user.deleteMany({ where: { username: { in: createdUsernames } } });
    await prisma.$disconnect();
  });

  test('회원가입 전 본인인증 안내 화면에는 휴대폰 인증 링크가 있다', async () => {
    const res = await request(app).get('/signup/verify');
    expect(res.status).toBe(200);
    expect(res.text).toContain('본인인증');
    expect(res.text).toContain('/signup/verify/phone');
  });

  test('휴대폰 본인인증 화면이 렌더링된다', async () => {
    const res = await request(app).get('/signup/verify/phone');
    expect(res.status).toBe(200);
    expect(res.text).toContain('휴대폰 본인 인증');
    expect(res.text).toContain('인증 요청');
  });

  test('아이디 찾기 방법 선택 화면에는 휴대폰 번호로 찾기만 활성화되어 있다', async () => {
    const res = await request(app).get('/find-id');
    expect(res.status).toBe(200);
    expect(res.text).toContain('휴대폰 번호로 찾기');
    expect(res.text).toContain('/find-id/verify');
  });

  test('아이디 찾기 휴대폰 본인인증 화면이 렌더링된다', async () => {
    const res = await request(app).get('/find-id/verify');
    expect(res.status).toBe(200);
    expect(res.text).toContain('휴대폰 본인 인증');
  });

  test('등록된 휴대폰 번호로 아이디 찾기에 성공하면 마스킹된 아이디를 보여준다', async () => {
    const username = `findid${rand()}`;
    const phone = randPhone();
    await signup(username, `${username}@test.com`, phone);
    const res = await request(app).post('/find-id/verify').send({ phone });
    expect(res.status).toBe(200);
    expect(res.text).toContain(username.slice(0, 3));
    expect(res.text).toContain('*');
    expect(res.text).not.toContain(username);
  });

  test('등록되지 않은 휴대폰 번호로는 아이디를 찾을 수 없다', async () => {
    const res = await request(app).post('/find-id/verify').send({ phone: randPhone() });
    expect(res.status).toBe(200);
    expect(res.text).toContain('일치하는 아이디가 없습니다');
  });

  test('형식이 올바르지 않은 휴대폰 번호로는 아이디 찾기가 거부된다', async () => {
    const res = await request(app).post('/find-id/verify').send({ phone: 'not-a-phone' });
    expect(res.status).toBe(400);
  });

  test('비밀번호 찾기 화면들이 렌더링된다', async () => {
    const idRes = await request(app).get('/find-password');
    expect(idRes.status).toBe(200);
    expect(idRes.text).toContain('비밀번호 찾기');

    const methodRes = await request(app).get('/find-password/method?username=abc');
    expect(methodRes.status).toBe(200);
    expect(methodRes.text).toContain('휴대폰 본인인증');

    const verifyRes = await request(app).get('/find-password/verify?username=abc');
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.text).toContain('휴대폰 본인 인증');
  });

  test('아이디와 일치하지 않는 휴대폰 번호로는 비밀번호를 재설정할 수 없다', async () => {
    const username = `resetpw${rand()}`;
    await signup(username);

    const res = await request(app)
      .post('/find-password/verify')
      .send({ username, phone: randPhone() });
    expect(res.status).toBe(400);
    expect(res.text).toContain('일치하는 휴대폰 번호가 아닙니다');
  });

  test('아이디와 휴대폰 번호가 일치하면 새 비밀번호로 로그인할 수 있다', async () => {
    const username = `resetpw${rand()}`;
    const phone = randPhone();
    await signup(username, `${username}@test.com`, phone);

    const verifyRes = await request(app).post('/find-password/verify').send({ username, phone });
    expect(verifyRes.status).toBe(200);
    const tokenMatch = verifyRes.text.match(/name="token" value="([^"]+)"/);
    expect(tokenMatch).not.toBeNull();
    const token = tokenMatch![1];

    const newPassword = 'NewPassword1!';
    const resetRes = await request(app)
      .post('/find-password/reset')
      .send({ token, password: newPassword, passwordConfirm: newPassword });
    expect(resetRes.status).toBe(302);
    expect(resetRes.headers.location).toBe('/login?reset=1');

    const loginRes = await request(app).post('/login').send({ username, password: newPassword });
    expect(loginRes.status).toBe(302);

    // 재설정 토큰은 1회용이라 같은 토큰으로 다시 시도하면 만료 처리된다.
    const reuseRes = await request(app)
      .post('/find-password/reset')
      .send({ token, password: 'AnotherPass1!', passwordConfirm: 'AnotherPass1!' });
    expect(reuseRes.status).toBe(400);
  });

  test('비밀번호 확인이 일치하지 않으면 비밀번호를 재설정할 수 없다', async () => {
    const username = `resetpw${rand()}`;
    const phone = randPhone();
    await signup(username, `${username}@test.com`, phone);

    const verifyRes = await request(app).post('/find-password/verify').send({ username, phone });
    const token = verifyRes.text.match(/name="token" value="([^"]+)"/)![1];

    const res = await request(app)
      .post('/find-password/reset')
      .send({ token, password: 'Password1!', passwordConfirm: 'Different1!' });
    expect(res.status).toBe(400);
    expect(res.text).toContain('일치하지 않습니다');
  });

  test('회원가입 성공', async () => {
    const username = `user1${rand()}`;
    const res = await signup(username);
    expect(res.status).toBe(302);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).not.toBeNull();
    expect(user!.email).toBe(`${username}@test.com`);
  });

  test('이메일 없이 회원가입하면 실패한다', async () => {
    const username = `user1${rand()}`;
    const res = await request(app)
      .post('/signup')
      .send({ username, password: VALID_PASSWORD, passwordConfirm: VALID_PASSWORD });
    expect(res.status).toBe(400);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).toBeNull();
  });

  test('이미 존재하는 이메일로 회원가입하면 실패한다', async () => {
    const email = `dupemail_${rand()}@test.com`;
    await signup(`user1${rand()}`, email);
    const res = await signup(`user1${rand()}`, email);
    expect(res.status).toBe(409);
  });

  test('아이디가 5자 미만이면 회원가입에 실패한다', async () => {
    const res = await signup('ab1');
    expect(res.status).toBe(400);
  });

  test('아이디는 문자로만 5자 이상이어도 회원가입할 수 있다', async () => {
    const username = `letters${rand()}`.replace(/[0-9]/g, 'a'); // rand()가 섞는 숫자까지 전부 문자로
    const res = await signup(username);
    expect(res.status).toBe(302);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).not.toBeNull();
  });

  test('아이디는 문자+숫자 조합 5자 이상이어도 회원가입할 수 있다', async () => {
    const username = `combo${rand()}`;
    const res = await signup(username);
    expect(res.status).toBe(302);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).not.toBeNull();
  });

  test('아이디가 숫자로만 이루어지면 회원가입에 실패한다', async () => {
    const res = await signup('123456');
    expect(res.status).toBe(400);
    const user = await prisma.user.findUnique({ where: { username: '123456' } });
    expect(user).toBeNull();
  });

  test('이미 존재하는 휴대전화번호로 회원가입하면 실패한다', async () => {
    const phone = randPhone();
    await signup(`user1${rand()}`, undefined, phone);
    const res = await signup(`user1${rand()}`, undefined, phone);
    expect(res.status).toBe(409);
    expect(res.text).toContain('이미 가입된 핸드폰 번호가 있습니다');
  });

  test('올바르지 않은 형식의 이메일이면 회원가입에 실패한다', async () => {
    const username = `user1${rand()}`;
    const res = await signup(username, 'darknight@gmail');
    expect(res.status).toBe(400);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).toBeNull();
  });

  test('휴대전화번호 없이 회원가입하면 실패한다', async () => {
    const username = `user1${rand()}`;
    const res = await request(app)
      .post('/signup')
      .send({
        username,
        email: `${username}@test.com`,
        password: VALID_PASSWORD,
        passwordConfirm: VALID_PASSWORD,
      });
    expect(res.status).toBe(400);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).toBeNull();
  });

  test('휴대전화번호가 저장된다', async () => {
    const username = `user1${rand()}`;
    const phone = randPhone();
    await signup(username, `${username}@test.com`, phone);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user!.phone).toBe(phone);
  });

  test('비밀번호 확인이 일치하지 않으면 회원가입에 실패한다', async () => {
    const username = `user1${rand()}`;
    const res = await request(app)
      .post('/signup')
      .send({
        username,
        email: `${username}@test.com`,
        phone: '010-1234-5678',
        password: VALID_PASSWORD,
        passwordConfirm: 'Different1!',
      });
    expect(res.status).toBe(400);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).toBeNull();
  });

  test('비밀번호가 정책(영문+숫자+특수문자 8자 이상)을 충족하지 않으면 회원가입에 실패한다', async () => {
    const username = `user1${rand()}`;
    const res = await request(app)
      .post('/signup')
      .send({
        username,
        email: `${username}@test.com`,
        phone: '010-1234-5678',
        password: 'weakpass1',
        passwordConfirm: 'weakpass1',
      });
    expect(res.status).toBe(400);
    const user = await prisma.user.findUnique({ where: { username } });
    expect(user).toBeNull();
  });

  test('이미 존재하는 아이디로 회원가입하면 실패한다', async () => {
    const username = `user1${rand()}`;
    await signup(username);
    const res = await signup(username);
    expect(res.status).toBe(409);
  });

  test('아이디 중복 시 입력했던 이메일/휴대전화번호가 폼에 유지된다', async () => {
    const username = `user1${rand()}`;
    await signup(username);
    const res = await signup(username, `${username}_second@test.com`, '010-5555-6666');
    expect(res.status).toBe(409);
    expect(res.text).toContain(`${username}_second`);
    expect(res.text).toContain('5555');
    expect(res.text).toContain('6666');
  });

  test('아이디 중복확인: 사용하지 않는 아이디는 available true', async () => {
    const username = `user1${rand()}`;
    const res = await request(app).get(`/signup/check-username?username=${username}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ available: true });
  });

  test('아이디 중복확인: 이미 있는 아이디는 available false', async () => {
    const username = `user1${rand()}`;
    await signup(username);
    const res = await request(app).get(`/signup/check-username?username=${username}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ available: false });
  });

  test('로그인 성공 시 세션 쿠키가 발급된다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    const res = await agent.post('/login').send({ username, password: VALID_PASSWORD });
    expect(res.status).toBe(302);
    expect(res.headers['set-cookie']).toBeDefined();
  });

  test('로그인하면 세션 ID가 새로 발급된다 (세션 고정 공격 방지)', async () => {
    const first = `user1${rand()}`;
    const second = `user1${rand()}`;
    await signup(first);
    await signup(second);

    // 이미 세션을 쥐고 있는 브라우저가 다른 계정으로 로그인하는 상황.
    // 세션 ID가 그대로면, 앞서 그 ID를 알고 있던 쪽이 새로 로그인한 계정의
    // 세션을 그대로 넘겨받게 된다(세션 고정).
    const agent = request.agent(app);
    const firstLogin = await agent.post('/login').send({ username: first, password: VALID_PASSWORD });
    const secondLogin = await agent.post('/login').send({ username: second, password: VALID_PASSWORD });

    expect(sessionIdOf(firstLogin)).toBeDefined();
    expect(sessionIdOf(secondLogin)).toBeDefined();
    expect(sessionIdOf(secondLogin)).not.toBe(sessionIdOf(firstLogin));
  });

  test('로그인 실패가 반복되면 그 계정은 잠시 잠긴다 (무차별 대입 방어)', async () => {
    const username = `user1${rand()}`;
    await signup(username);

    // 연속 실패를 임계치까지 쌓는다.
    for (let i = 0; i < MAX_LOGIN_FAILURES; i++) {
      const res = await request(app).post('/login').send({ username, password: 'WrongPass1!' });
      expect(res.status).toBe(401);
    }

    const blocked = await request(app).post('/login').send({ username, password: 'WrongPass1!' });
    expect(blocked.status).toBe(429);

    // 잠긴 동안에는 올바른 비밀번호도 통과시키지 않아야 실제 방어가 된다.
    const correct = await request(app).post('/login').send({ username, password: VALID_PASSWORD });
    expect(correct.status).toBe(429);
  });

  test('로그인에 성공하면 실패 기록이 초기화된다', async () => {
    const username = `user1${rand()}`;
    await signup(username);

    // 두 번의 3회 실패(총 6회)가 임계치(MAX_LOGIN_FAILURES)를 넘지 않아야
    // 이 테스트가 "초기화됐는지"만 검증하지, 잠금 자체를 검증하지 않는다.
    expect(3).toBeLessThan(MAX_LOGIN_FAILURES);
    for (let i = 0; i < 3; i++) {
      await request(app).post('/login').send({ username, password: 'WrongPass1!' });
    }
    const ok = await request(app).post('/login').send({ username, password: VALID_PASSWORD });
    expect(ok.status).toBe(302);

    // 초기화되지 않았다면 남은 2회로 잠겨버린다.
    for (let i = 0; i < 3; i++) {
      const res = await request(app).post('/login').send({ username, password: 'WrongPass1!' });
      expect(res.status).toBe(401);
    }
  });

  test('비로그인 상태로 좌석 페이지 접근 시 로그인 후 원래 페이지로 돌아간다', async () => {
    const agent = request.agent(app);
    const guarded = await agent.get(`/showtimes/${showtimeId}`);
    expect(guarded.status).toBe(302);
    expect(guarded.headers.location).toBe(`/login?next=%2Fshowtimes%2F${showtimeId}`);

    const username = `user1${rand()}`;
    await signup(username);
    const loginRes = await agent
      .post('/login')
      .send({ username, password: VALID_PASSWORD, next: `/showtimes/${showtimeId}` });
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.location).toBe(`/showtimes/${showtimeId}`);
  });

  test('next 값이 외부 주소면 무시하고 영화 목록으로 이동한다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    const res = await agent
      .post('/login')
      .send({ username, password: VALID_PASSWORD, next: 'https://evil.example.com' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/movies');
  });

  test.each(['//evil.example.com', '/\\evil.example.com'])('next=%s 처럼 다른 호스트로 해석되는 경로도 무시한다', async (next) => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    const res = await agent.post('/login').send({ username, password: VALID_PASSWORD, next });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/movies');
  });

  test('로그인한 사용자는 좌석을 예매할 수 있다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, showtimeId, {
      seats: ['A1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(302);

    const booking = await prisma.booking.findFirst({ where: { showtimeId, seatLabel: 'A1' } });
    expect(booking).not.toBeNull();
    expect(booking!.category).toBe('ADULT');
    expect(booking!.price).toBe(15000);
  });

  test('여러 카테고리를 섞어 예매하면 좌석별 카테고리/가격이 저장되고 총액이 계산된다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, showtimeId, {
      seats: ['B1', 'B2'],
      adultCount: 1,
      teenCount: 1,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(302);

    // 총액은 응답이 아니라 사용자가 실제로 보는 완료 화면에서 확인한다.
    const complete = await agent.get(res.headers.location);
    expect(complete.text).toContain('27,000');

    const b1 = await prisma.booking.findFirst({ where: { showtimeId, seatLabel: 'B1' } });
    const b2 = await prisma.booking.findFirst({ where: { showtimeId, seatLabel: 'B2' } });
    expect(b1!.category).toBe('ADULT');
    expect(b1!.price).toBe(15000);
    expect(b2!.category).toBe('TEEN');
    expect(b2!.price).toBe(12000);
  });

  test('조조(10시 이전) 회차는 조조 요금이 적용된다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, morningShowtimeId, {
      seats: ['A1', 'A2'],
      adultCount: 1,
      teenCount: 1,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(302);

    const b1 = await prisma.booking.findFirst({ where: { showtimeId: morningShowtimeId, seatLabel: 'A1' } });
    const b2 = await prisma.booking.findFirst({ where: { showtimeId: morningShowtimeId, seatLabel: 'A2' } });
    expect(b1!.price).toBe(11000);
    expect(b2!.price).toBe(8000);
  });

  test('심야(23시 이후) 회차는 심야 요금이 적용된다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, lateNightShowtimeId, {
      seats: ['A1', 'A2'],
      adultCount: 1,
      teenCount: 1,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(302);

    const b1 = await prisma.booking.findFirst({ where: { showtimeId: lateNightShowtimeId, seatLabel: 'A1' } });
    const b2 = await prisma.booking.findFirst({ where: { showtimeId: lateNightShowtimeId, seatLabel: 'A2' } });
    expect(b1!.price).toBe(9000);
    expect(b2!.price).toBe(9000);
  });

  test('조조/심야 상관없이 경로·우대 요금은 고정이다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, morningShowtimeId, {
      seats: ['B1', 'B2'],
      adultCount: 0,
      teenCount: 0,
      seniorCount: 1,
      disabledCount: 1,
    });
    expect(res.status).toBe(302);

    const senior = await prisma.booking.findFirst({ where: { showtimeId: morningShowtimeId, seatLabel: 'B1' } });
    const disabled = await prisma.booking.findFirst({ where: { showtimeId: morningShowtimeId, seatLabel: 'B2' } });
    expect(senior!.price).toBe(7000);
    expect(disabled!.price).toBe(5000);
  });

  test('선택한 좌석 수와 관람인원 수가 다르면 예매에 실패한다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, showtimeId, {
      seats: ['A2'],
      adultCount: 2,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(400);

    const booking = await prisma.booking.findFirst({ where: { showtimeId, seatLabel: 'A2' } });
    expect(booking).toBeNull();
  });

  test('이미 예매된 좌석이 포함되면 예매 전체가 실패하고 나머지 좌석도 예매되지 않는다', async () => {
    const username1 = `dup1${rand()}`;
    const agent1 = request.agent(app);
    await signup(username1);
    await agent1.post('/login').send({ username: username1, password: VALID_PASSWORD });
    await book(agent1, showtimeId, {
      seats: ['B2'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });

    const username2 = `dup2${rand()}`;
    const agent2 = request.agent(app);
    await signup(username2);
    const user2 = await agent2
      .post('/login')
      .send({ username: username2, password: VALID_PASSWORD })
      .then(() => prisma.user.findUnique({ where: { username: username2 } }));
    const res = await book(agent2, showtimeId, {
      seats: ['A1', 'B2'],
      adultCount: 2,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });

    expect(res.status).toBe(409);
    const a1ByUser2 = await prisma.booking.findFirst({
      where: { showtimeId, seatLabel: 'A1', userId: user2!.id },
    });
    expect(a1ByUser2).toBeNull();
  });

  test('본인 예매는 취소할 수 있고, 취소 후 해당 좌석은 다시 예매 가능해진다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    await book(agent, cancelShowtimeId, {
      seats: ['C1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    const booking = await prisma.booking.findFirst({ where: { showtimeId: cancelShowtimeId, seatLabel: 'C1' } });

    const res = await agent.post(`/bookings/${booking!.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    // 취소는 하드 삭제가 아니라 cancelledAt을 남기는 소프트 삭제라, 고객 관리·
    // 마케팅 분석을 위해 취소 이력 자체는 DB에 계속 남아있어야 한다.
    const cancelled = await prisma.booking.findUnique({ where: { id: booking!.id } });
    expect(cancelled).not.toBeNull();
    expect(cancelled!.cancelledAt).not.toBeNull();

    const rebook = await book(agent, cancelShowtimeId, {
      seats: ['C1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(rebook.status).toBe(302);
  });

  test('상영시간이 20분 미만 남은 예매는 온라인으로 취소할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    await book(agent, soonShowtimeId, {
      seats: ['A1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    const booking = await prisma.booking.findFirst({ where: { showtimeId: soonShowtimeId, seatLabel: 'A1' } });

    const res = await agent.post(`/bookings/${booking!.id}/cancel`);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('20분');

    const stillActive = await prisma.booking.findUnique({ where: { id: booking!.id } });
    expect(stillActive!.cancelledAt).toBeNull();
  });

  test('취소한 예매는 예매 내역 목록에 더 이상 보이지 않는다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    await book(agent, cancelShowtimeId, {
      seats: ['A1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    const booking = await prisma.booking.findFirst({ where: { showtimeId: cancelShowtimeId, seatLabel: 'A1' } });

    await agent.post(`/bookings/${booking!.id}/cancel`);

    const list = await agent.get('/bookings');
    expect(list.status).toBe(200);
    expect(list.text).not.toContain('A1');
  });

  test('이미 취소한 예매는 다시 취소할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    await book(agent, cancelShowtimeId, {
      seats: ['A2'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    const booking = await prisma.booking.findFirst({ where: { showtimeId: cancelShowtimeId, seatLabel: 'A2' } });

    const first = await agent.post(`/bookings/${booking!.id}/cancel`);
    expect(first.status).toBe(200);

    const second = await agent.post(`/bookings/${booking!.id}/cancel`);
    expect(second.status).toBe(404);
  });

  test('다른 사용자의 예매는 취소할 수 없다', async () => {
    const owner = `user1${rand()}`;
    const ownerAgent = request.agent(app);
    await signup(owner);
    await ownerAgent.post('/login').send({ username: owner, password: VALID_PASSWORD });
    await book(ownerAgent, cancelShowtimeId, {
      seats: ['C2'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    const booking = await prisma.booking.findFirst({ where: { showtimeId: cancelShowtimeId, seatLabel: 'C2' } });

    const intruder = `user1${rand()}`;
    const intruderAgent = request.agent(app);
    await signup(intruder);
    await intruderAgent.post('/login').send({ username: intruder, password: VALID_PASSWORD });

    const res = await intruderAgent.post(`/bookings/${booking!.id}/cancel`);
    expect(res.status).toBe(404);
    expect(await prisma.booking.findUnique({ where: { id: booking!.id } })).not.toBeNull();
  });

  test('로그인하지 않으면 예매를 취소할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    await book(agent, cancelShowtimeId, {
      seats: ['D1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    const booking = await prisma.booking.findFirst({ where: { showtimeId: cancelShowtimeId, seatLabel: 'D1' } });

    const res = await request(app).post(`/bookings/${booking!.id}/cancel`);
    expect(res.status).toBe(302);
    expect(await prisma.booking.findUnique({ where: { id: booking!.id } })).not.toBeNull();
  });

  test('이미 상영이 시작된 회차는 예매할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, pastShowtimeId, {
      seats: ['A1'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(400);
    expect(await prisma.booking.findFirst({ where: { showtimeId: pastShowtimeId } })).toBeNull();
  });

  test('상영시간표에는 이미 시작된 회차가 노출되지 않는다', async () => {
    const res = await request(app).get(`/movies/${movieId}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(`/showtimes/${pastShowtimeId}"`);
  });

  test('좋아요는 저장되고 다시 누르면 취소된다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const liked = await agent.post(`/movies/${movieId}/like`);
    expect(liked.status).toBe(200);
    expect(liked.body.liked).toBe(true);
    expect(await prisma.movieLike.findFirst({ where: { movieId } })).not.toBeNull();

    const unliked = await agent.post(`/movies/${movieId}/like`);
    expect(unliked.status).toBe(200);
    expect(unliked.body.liked).toBe(false);
    expect(await prisma.movieLike.findFirst({ where: { movieId } })).toBeNull();
  });

  test('로그인하지 않으면 좋아요를 누를 수 없다', async () => {
    const res = await request(app).post(`/movies/${movieId}/like`);
    expect(res.status).toBe(302);
    expect(await prisma.movieLike.findFirst({ where: { movieId } })).toBeNull();
  });

  test('상영관에 없는 좌석 번호로는 예매할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    // 이 상영관은 totalSeats 4 / cols 2 이라 유효한 좌석은 A1, A2, B1, B2 뿐이다.
    const res = await book(agent, showtimeId, {
      seats: ['Z99'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(400);
    expect(await prisma.booking.findFirst({ where: { showtimeId, seatLabel: 'Z99' } })).toBeNull();
  });

  test('좌석 번호에 넣은 HTML은 에러 응답에서 실행되지 않는다(평문 응답)', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const payload = encodeURIComponent('<img src=x onerror=alert(1)>');
    const res = await agent.get(`/showtimes/${payShowtimeId}/checkout?seats=${payload}&adultCount=1`);
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
  });

  test('관람 인원이 음수거나 정수가 아니면 400을 돌려준다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    for (const q of ['adultCount=2&teenCount=-1', 'adultCount=1.5']) {
      const res = await agent.get(`/showtimes/${payShowtimeId}/checkout?seats=A1&${q}`);
      expect(res.status).toBe(400);
    }
  });

  test('결제 페이지는 선택한 좌석과 결제 금액을 보여준다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await agent.get(
      `/showtimes/${payShowtimeId}/checkout?seats=A1,A2&adultCount=2&teenCount=0&seniorCount=0&disabledCount=0`
    );
    expect(res.status).toBe(200);
    expect(res.text).toContain('A1');
    expect(res.text).toContain('A2');
    expect(res.text).toContain('30,000');
    expect(res.text).toContain('20분전까지 취소 가능');
  });

  test('취소/환불 정책에 동의하지 않으면 결제할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await agent.post(`/showtimes/${payShowtimeId}/pay`).send({
      seats: 'B1,B2',
      adultCount: 2,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
      paymentMethod: 'CARD',
      // agreeCancelPolicy 없음
    });
    expect(res.status).toBe(400);
    expect(await prisma.booking.findFirst({ where: { showtimeId: payShowtimeId, seatLabel: 'B1' } })).toBeNull();
  });

  test('결제하면 예매번호와 결제수단이 저장되고 완료 화면으로 이동한다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await agent.post(`/showtimes/${payShowtimeId}/pay`).send({
      seats: 'D1,D2',
      adultCount: 2,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
      paymentMethod: 'KAKAO_PAY',
      agreeCancelPolicy: 'on',
    });
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/bookings\/complete\?no=/);

    const saved = await prisma.booking.findMany({
      where: { showtimeId: payShowtimeId, seatLabel: { in: ['D1', 'D2'] } },
    });
    expect(saved).toHaveLength(2);
    expect(saved[0].paymentMethod).toBe('KAKAO_PAY');
    expect(saved[0].reservationNo).toBeTruthy();
    // 같은 결제로 잡힌 좌석은 예매번호를 공유한다.
    expect(saved[0].reservationNo).toBe(saved[1].reservationNo);

    const complete = await agent.get(res.headers.location);
    expect(complete.status).toBe(200);
    expect(complete.text).toContain(saved[0].reservationNo!);
  });

  test('다른 사람의 예매번호로는 완료 화면을 볼 수 없다', async () => {
    const owner = `user1${rand()}`;
    const ownerAgent = request.agent(app);
    await signup(owner);
    await ownerAgent.post('/login').send({ username: owner, password: VALID_PASSWORD });
    const paid = await ownerAgent.post(`/showtimes/${payShowtimeId}/pay`).send({
      seats: 'C1',
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
      paymentMethod: 'CARD',
      agreeCancelPolicy: 'on',
    });
    expect(paid.status).toBe(302);

    const intruder = `user1${rand()}`;
    const intruderAgent = request.agent(app);
    await signup(intruder);
    await intruderAgent.post('/login').send({ username: intruder, password: VALID_PASSWORD });
    const res = await intruderAgent.get(paid.headers.location);
    expect(res.status).toBe(404);
  });

  test('앞줄 가운데 두 자리는 우대 인원이 아니면 예매할 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, priorityShowtimeId, {
      seats: ['A2'],
      adultCount: 1,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
    });
    expect(res.status).toBe(400);
    expect(await prisma.booking.findFirst({ where: { showtimeId: priorityShowtimeId, seatLabel: 'A2' } })).toBeNull();
  });

  test('앞줄 가운데 두 자리는 우대 인원으로는 예매할 수 있다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await book(agent, priorityShowtimeId, {
      seats: ['A3'],
      adultCount: 0,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 1,
    });
    expect(res.status).toBe(302);
    const booking = await prisma.booking.findFirst({ where: { showtimeId: priorityShowtimeId, seatLabel: 'A3' } });
    expect(booking!.category).toBe('DISABLED');
  });

  test('결제 페이지에 도달하면 결제 시도가 기록되고, 결제를 완료하지 않으면 completedAt이 비어있다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    await agent.get(`/showtimes/${payShowtimeId}/checkout?seats=B1,B2&adultCount=2&teenCount=0&seniorCount=0&disabledCount=0`);

    const user = await prisma.user.findUnique({ where: { username } });
    const attempt = await prisma.checkoutAttempt.findFirst({
      where: { userId: user!.id, showtimeId: payShowtimeId, seats: 'B1,B2' },
    });
    expect(attempt).not.toBeNull();
    expect(attempt!.totalPrice).toBe(30000);
    expect(attempt!.completedAt).toBeNull();
  });

  test('결제를 완료하면 해당 결제 시도의 completedAt이 채워진다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    await agent.get(`/showtimes/${payShowtimeId}/checkout?seats=A1,A2&adultCount=2&teenCount=0&seniorCount=0&disabledCount=0`);
    const pay = await agent.post(`/showtimes/${payShowtimeId}/pay`).send({
      seats: 'A1,A2',
      adultCount: 2,
      teenCount: 0,
      seniorCount: 0,
      disabledCount: 0,
      paymentMethod: 'CARD',
      agreeCancelPolicy: 'on',
    });
    expect(pay.status).toBe(302);

    const user = await prisma.user.findUnique({ where: { username } });
    const attempt = await prisma.checkoutAttempt.findFirst({
      where: { userId: user!.id, showtimeId: payShowtimeId, seats: 'A1,A2' },
    });
    expect(attempt!.completedAt).not.toBeNull();
  });

  test('관람하지 않은 영화는 평점/한줄평/일기를 남길 수 없다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });

    const res = await agent.post(`/movies/${movieId}/review`).send({ rating: 5, comment: '재밌어요' });
    expect(res.status).toBe(403);
    expect(await prisma.movieReview.findFirst({ where: { movieId } })).toBeNull();
  });

  test('관람한 영화는 평점과 한줄평을 남길 수 있고, 다시 저장하면 갱신된다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    const user = await prisma.user.findUnique({ where: { username } });
    // 지난 회차 예매는 정상 플로우로는 만들 수 없으므로(이미 상영 시작) 시드처럼 직접 만든다.
    await prisma.booking.create({
      data: { userId: user!.id, showtimeId: pastShowtimeId, seatLabel: 'A1', category: 'ADULT', price: 16000 },
    });

    const res = await agent.post(`/movies/${movieId}/review`).send({ rating: 5, comment: '최고예요' });
    expect(res.status).toBe(200);
    const saved = await prisma.movieReview.findUnique({ where: { userId_movieId: { userId: user!.id, movieId } } });
    expect(saved!.rating).toBe(5);
    expect(saved!.comment).toBe('최고예요');

    const updated = await agent.post(`/movies/${movieId}/review`).send({ rating: 3, comment: '다시 보니 별로예요' });
    expect(updated.status).toBe(200);
    const resaved = await prisma.movieReview.findUnique({ where: { userId_movieId: { userId: user!.id, movieId } } });
    expect(resaved!.rating).toBe(3);
    expect(resaved!.comment).toBe('다시 보니 별로예요');
  });

  test('앱을 거치지 않고 DB에 직접 넣어도 1~5를 벗어난 평점은 거부된다', async () => {
    const username = `user1${rand()}`;
    await signup(username);
    const user = await prisma.user.findUnique({ where: { username } });

    // 라우트 검증을 우회해도 마지막 방어선인 DB 제약이 막아야 한다.
    await expect(
      prisma.movieReview.create({ data: { userId: user!.id, movieId, rating: 99 } })
    ).rejects.toThrow();
    await expect(
      prisma.movieReview.create({ data: { userId: user!.id, movieId, rating: 0 } })
    ).rejects.toThrow();

    // 정상 범위는 그대로 저장된다.
    const ok = await prisma.movieReview.create({ data: { userId: user!.id, movieId, rating: 5 } });
    expect(ok.rating).toBe(5);
  });

  test('평점은 1~5 범위를 벗어나면 저장되지 않는다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    const user = await prisma.user.findUnique({ where: { username } });
    await prisma.booking.create({
      data: { userId: user!.id, showtimeId: pastShowtimeId, seatLabel: 'A2', category: 'ADULT', price: 16000 },
    });

    const res = await agent.post(`/movies/${movieId}/review`).send({ rating: 6 });
    expect(res.status).toBe(400);
    expect(
      await prisma.movieReview.findUnique({ where: { userId_movieId: { userId: user!.id, movieId } } })
    ).toBeNull();
  });

  test('내가 본 영화 탭에는 관람한 영화가 보이고, 나의 영화일기 탭에는 일기쓰기 버튼이 있다', async () => {
    const username = `user1${rand()}`;
    const agent = request.agent(app);
    await signup(username);
    await agent.post('/login').send({ username, password: VALID_PASSWORD });
    const user = await prisma.user.findUnique({ where: { username } });
    await prisma.booking.create({
      data: { userId: user!.id, showtimeId: pastShowtimeId, seatLabel: 'B1', category: 'ADULT', price: 16000 },
    });

    const watched = await agent.get('/bookings?tab=watched');
    expect(watched.status).toBe(200);
    expect(watched.text).toContain('Test Movie');

    const diaryBefore = await agent.get('/bookings?tab=diary');
    expect(diaryBefore.status).toBe(200);
    expect(diaryBefore.text).toContain('Test Movie');
    expect(diaryBefore.text).toContain('일기쓰기');
    expect(diaryBefore.text).not.toContain('준비 중입니다');

    const saveDiary = await agent
      .post(`/movies/${movieId}/review`)
      .send({ diary: '오늘 재밌게 봤다.' });
    expect(saveDiary.status).toBe(200);

    const diaryAfter = await agent.get('/bookings?tab=diary');
    expect(diaryAfter.text).toContain('오늘 재밌게 봤다.');
    expect(diaryAfter.text).toContain('일기 수정');
  });
});
