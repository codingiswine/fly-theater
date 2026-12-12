import { PrismaClient, TicketCategory } from '@prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const DAYS_AHEAD = 7;
// 서울 가상 지점. 좌표는 각 지역 대표 역 근처. 지점마다 상영 시각을 조금씩
// 밀어서(offsetMin) "가까운 지점"에 따라 답이 달라지게 한다.
const BRANCHES = [
  { name: '강남', address: '서울특별시 강남구 (가상) 플라이로 1', lat: 37.4979, lng: 127.0276, offsetMin: 0 },
  { name: '홍대', address: '서울특별시 마포구 (가상) 플라이로 2', lat: 37.5572, lng: 126.9245, offsetMin: 10 },
  { name: '잠실', address: '서울특별시 송파구 (가상) 플라이로 3', lat: 37.5133, lng: 127.1001, offsetMin: 20 },
  { name: '여의도', address: '서울특별시 영등포구 (가상) 플라이로 4', lat: 37.5216, lng: 126.9243, offsetMin: 30 },
];
const COLS = 14;
const OCCUPANCY_RATIO = 0.1;
// 로컬 시연용 더미 계정 비밀번호. 실제 서비스라면 시드에 두지 않을 값이지만,
// 처음 실행한 사람도 관람 이력이 있는 화면을 바로 볼 수 있어야 해서 README와 함께 공개한다.
const DEMO_PASSWORD = '!flytheater12';

// Mirrors seatLabels() in src/routes/bookings.ts — kept as a small local
// copy so the seed script doesn't depend on route module internals.
function seatLabels(totalSeats: number, cols: number): string[] {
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

// Mirrors ticketPricesFor() in src/routes/bookings.ts — kept as a small local
// copy for the same reason as seatLabels() above.
function ticketPricesFor(startAt: Date): Record<TicketCategory, number> {
  const hour = startAt.getHours();
  if (hour < 10) return { ADULT: 11000, TEEN: 8000, SENIOR: 7000, DISABLED: 5000 };
  if (hour >= 23) return { ADULT: 9000, TEEN: 9000, SENIOR: 7000, DISABLED: 5000 };
  return { ADULT: 15000, TEEN: 12000, SENIOR: 7000, DISABLED: 5000 };
}

// Mirrors priorityDisabledSeats() in src/routes/bookings.ts — 앞줄 가운데 두 자리는
// 우대(장애인) 전용석이다.
function priorityDisabledSeats(cols: number): Set<string> {
  if (cols < 4) return new Set();
  const mid = Math.floor(cols / 2);
  return new Set([`A${mid}`, `A${mid + 1}`]);
}

function pickRandomSeats(totalSeats: number, cols: number, ratio: number): string[] {
  // 우대 전용석은 미리 채우지 않는다. 시드가 채우는 좌석은 모두 일반(ADULT)
  // 예매인데 앱은 이 자리에 일반 예매가 들어오는 것을 막고 있어, 그대로 두면
  // 시드가 자기 규칙을 어긴 데이터를 만들게 된다. 덤으로 이 자리가 항상 비어
  // 있어 우대석 동작을 언제든 확인할 수 있다.
  const priority = priorityDisabledSeats(cols);
  const all = seatLabels(totalSeats, cols).filter((label) => !priority.has(label));
  const count = Math.round(all.length * ratio);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, count);
}

// 박스오피스 1~2위(블랙 활주로/내일은 맑음)는 상영관을 2개씩 써서(9층
// 1·2관, 10층 3·4관) 청소·환기 버퍼를 제대로 두면서도 회차를 넉넉히 연다.
// 관 간격은 "러닝타임 + 20분 버퍼"를 5분 단위로 올린 값이다(러닝타임에 딱
// 붙이면 상영 종료 직후 다음 회차가 시작하는 꼴이 되어 실제로는 불가능하다).
// 같은 영화 안에서는 두 관을 절반 간격만큼 어긋나게 배치해 회차 수를 늘리고,
// 네 영화 전체(24개 회차)의 시작 시각이 서로 겹치지 않도록 오프셋을
// 직접 탐색해서 확정했다.
const RUNWAY_HALL1_TIMES = ['10:00', '13:15', '16:30', '19:45', '23:00']; // 9층 1관, 195분 간격
const RUNWAY_HALL2_TIMES = ['11:20', '14:35', '17:50', '21:05']; // 9층 2관, 195분 간격(80분 오프셋)
const SUNNY_HALL1_TIMES = ['09:00', '11:45', '14:30', '17:15', '20:00', '22:45']; // 10층 3관, 165분 간격
const SUNNY_HALL2_TIMES = ['10:10', '12:55', '15:40', '18:25', '21:10']; // 10층 4관, 165분 간격(70분 오프셋)

// 상영관별 좌석 수. 67은 COLS의 배수가 아니라 그 관의 마지막 줄은 일부만
// 채워진다(src/routes/bookings.ts의 seatLabels 참고).
// 영화는 모두 가상의 작품이고, 포스터·상세 이미지는 AI로 생성했다.
const movieData = [
  {
    title: '블랙 활주로',
    genre: '액션',
    runningTimeMin: 172,
    ageRating: '15',
    posterUrl: '/posters/1.jpg',
    detailImageUrl: '/details/1.jpg',
    description: `폭풍이 몰아치는 밤, 활주로 하나에 모든 것이 걸렸다!

은퇴를 앞둔 공항 보안팀장 '강도윤'은
마지막 야간 근무 날, 관제 시스템이 정체불명의 조직에 장악된 것을 알아챈다.
착륙을 기다리는 여객기는 열두 대, 남은 연료는 한 시간.

외부와의 연락이 모두 끊긴 공항 안에서
도윤은 신입 관제사 '한서진'과 단 둘이
시스템을 되찾기 위한 싸움에 뛰어드는데…`,
    totalSeats: 84,
    halls: [
      { theaterName: '9층 · 1관', times: RUNWAY_HALL1_TIMES },
      { theaterName: '9층 · 2관', times: RUNWAY_HALL2_TIMES },
    ],
    satisfactionPercent: 98,
    bookingRatePercent: 69.5,
    cumulativeViewers: '780.6만',
  },
  {
    title: '내일은 맑음',
    genre: '드라마',
    runningTimeMin: 145,
    ageRating: '12',
    posterUrl: '/posters/2.jpg',
    detailImageUrl: '/details/2.jpg',
    description: `포기하기엔, 아직 내일이 남았다.

문을 닫기 직전의 작은 섬마을 분교.
마지막 남은 학생 여섯 명과 새로 부임한 기간제 교사 '윤하'는
분교를 지키기 위해 전국 합창대회 출전을 결심한다.

악보도, 반주자도, 버스비도 없는 상황.
하지만 아이들의 노래가 하나씩 섬 밖으로 퍼져 나가면서
누구도 예상하지 못한 일들이 일어나기 시작하는데…`,
    totalSeats: 84,
    halls: [
      { theaterName: '10층 · 3관', times: SUNNY_HALL1_TIMES },
      { theaterName: '10층 · 4관', times: SUNNY_HALL2_TIMES },
    ],
    satisfactionPercent: 97,
    bookingRatePercent: 10.7,
    cumulativeViewers: '829.7만',
  },
  {
    title: '우리 집 마당의 여름',
    genre: '가족',
    runningTimeMin: 111,
    ageRating: 'ALL',
    posterUrl: '/posters/3.jpg',
    detailImageUrl: '/details/3.jpg',
    description: `할머니 집에서 보낸 그해 여름, 우리 가족은 다시 한 팀이 되었다.

바쁜 엄마 아빠 대신 시골 할머니 댁에 맡겨진 남매 '지우'와 '지안'.
휴대폰도 잘 안 터지는 마을에서 지루한 방학을 보내던 남매는
마당 한편의 낡은 창고에서 할아버지가 남긴 보물지도를 발견한다.

지도를 따라 떠난 작은 모험에
뒤늦게 합류한 엄마 아빠까지,
온 가족의 가장 시끄럽고 따뜻한 여름이 시작된다!`,
    totalSeats: 42,
    // 러닝타임(111분)+버퍼 20분을 5분 단위로 올린 135분 간격.
    halls: [{ theaterName: '11층 · 5관', times: ['11:15', '13:30', '15:45', '18:00'] }],
    satisfactionPercent: 93,
    bookingRatePercent: 3.5,
    cumulativeViewers: '6.7만',
  },
  {
    title: '구름 우체부 포포',
    genre: '애니메이션',
    runningTimeMin: 99,
    ageRating: 'ALL',
    posterUrl: '/posters/4.jpg',
    detailImageUrl: '/details/4.jpg',
    description: `하늘 위 구름 마을에 편지를 배달하는 꼬마 우체부 '포포'.

어느 날 바람에 날려 땅으로 떨어진 편지 한 통을 되찾기 위해
포포는 생애 처음으로 구름 아래 세상으로 내려간다.

말하는 고양이 '모카'와 함께 도시를 누비며
편지의 주인을 찾아가는 포포의 대모험!
편지 속에 담긴 마지막 한 줄은 과연 누구에게 닿을까?`,
    totalSeats: 67,
    // 러닝타임(99분)+버퍼 20분을 5분 단위로 올린 120분 간격. 아침 9시대 시작.
    halls: [{ theaterName: '11층 · 6관', times: ['09:05', '11:05', '13:05', '15:05'] }],
    satisfactionPercent: 85,
    bookingRatePercent: 2.9,
    cumulativeViewers: '4.3만',
  },
];

async function main() {
  // Movie/Showtime을 참조하는 행을 먼저 비운다. 앱을 한 번이라도 써보면
  // 좋아요·후기·결제시도가 쌓이는데, 그 상태로 재시딩하면 외래키 위반(P2003)으로
  // 실패하기 때문에 삭제 순서를 참조 방향의 역순으로 맞춰야 한다.
  await prisma.movieReview.deleteMany();
  await prisma.movieLike.deleteMany();
  await prisma.checkoutAttempt.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.showtime.deleteMany();
  await prisma.movie.deleteMany();
  await prisma.branch.deleteMany();

  // Owns the randomly pre-filled seats below so the demo doesn't show every
  // hall as completely empty. Not meant to be logged into.
  const seedUser = await prisma.user.upsert({
    where: { username: 'seed_seat_filler' },
    update: {},
    create: {
      username: 'seed_seat_filler',
      email: 'seed_seat_filler@internal.local',
      phone: '010-0000-0001',
      passwordHash: await bcrypt.hash(Math.random().toString(36), 10),
    },
  });

  const branches = [];
  for (const b of BRANCHES) {
    const { offsetMin, ...data } = b;
    branches.push({ ...(await prisma.branch.create({ data })), offsetMin });
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (const m of movieData) {
    const movie = await prisma.movie.create({
      data: {
        title: m.title,
        genre: m.genre,
        runningTimeMin: m.runningTimeMin,
        ageRating: m.ageRating,
        posterUrl: m.posterUrl,
        detailImageUrl: m.detailImageUrl,
        description: m.description,
        satisfactionPercent: m.satisfactionPercent,
        bookingRatePercent: m.bookingRatePercent,
        cumulativeViewers: m.cumulativeViewers,
      },
    });

    const showtimeData = [];
    for (const branch of branches) {
      for (let dayOffset = 0; dayOffset < DAYS_AHEAD; dayOffset++) {
        for (const hall of m.halls) {
          for (const time of hall.times) {
            const [hour, minute] = time.split(':').map(Number);
            const startAt = new Date(today);
            startAt.setDate(startAt.getDate() + dayOffset);
            startAt.setHours(hour, minute + branch.offsetMin, 0, 0);
            showtimeData.push({
              movieId: movie.id,
              branchId: branch.id,
              // 기존 화면이 theaterName을 그대로 보여 주므로 지점명을 앞에 붙여
              // 화면 수정 없이 지점이 드러나게 한다.
              theaterName: `${branch.name} · ${hall.theaterName}`,
              startAt,
              totalSeats: m.totalSeats,
              cols: COLS,
            });
          }
        }
      }
    }
    await prisma.showtime.createMany({ data: showtimeData });

    const createdShowtimes = await prisma.showtime.findMany({ where: { movieId: movie.id } });
    const bookingData: { showtimeId: number; seatLabel: string; userId: number; category: TicketCategory; price: number }[] = [];
    for (const st of createdShowtimes) {
      pickRandomSeats(st.totalSeats, st.cols, OCCUPANCY_RATIO).forEach((seatLabel) => {
        bookingData.push({ showtimeId: st.id, seatLabel, userId: seedUser.id, category: 'ADULT', price: ticketPricesFor(st.startAt).ADULT });
      });
    }
    if (bookingData.length > 0) {
      await prisma.booking.createMany({ data: bookingData });
    }
  }

  // 마이페이지의 "내가 본 영화"·"나의 영화일기"는 상영이 끝난 예매가 있어야
  // 내용이 보이는데, 지난 회차는 예매 자체가 막혀 있어 새로 가입한 사람은
  // 두 탭을 영원히 빈 화면으로만 보게 된다. 그래서 관람 이력이 이미 있는
  // 데모 계정을 하나 만들어 둔다(README에 로그인 정보 안내).
  const demoUser = await prisma.user.upsert({
    where: { username: 'flytheater' },
    update: {},
    create: {
      username: 'flytheater',
      email: 'flytheater@flytheater.local',
      phone: '010-0000-0002',
      passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10),
    },
  });

  // 어제 회차를 직접 만들어 관람 이력으로 쓴다. "오늘 지나간 회차"를 고르면
  // 새벽에 시딩할 때 아직 지난 회차가 없어 이력이 비므로, 시딩 시각과 무관하게
  // 항상 같은 결과가 나오도록 어제로 고정한다. 상영시간표는 오늘부터 보여주므로
  // 이 회차가 예매 화면에 섞여 보이지는 않는다.
  const watchedMovies = await prisma.movie.findMany({ orderBy: { id: 'asc' }, take: 2 });
  const pastShowtimes = [];
  for (const movie of watchedMovies) {
    // 상영관·좌석수는 그 영화의 다른 회차와 똑같이 맞춘다(영화마다 상영관이 다름).
    const sample = await prisma.showtime.findFirst({ where: { movieId: movie.id } });
    if (!sample) continue;
    const startAt = new Date(today);
    startAt.setDate(startAt.getDate() - 1);
    startAt.setHours(19, 30, 0, 0);
    const st = await prisma.showtime.create({
      data: {
        movieId: movie.id,
        branchId: sample.branchId,
        theaterName: sample.theaterName,
        startAt,
        totalSeats: sample.totalSeats,
        cols: sample.cols,
      },
    });
    pastShowtimes.push(st);
    await prisma.booking.create({
      data: {
        showtimeId: st.id,
        seatLabel: 'G7',
        userId: demoUser.id,
        category: 'ADULT',
        price: ticketPricesFor(startAt).ADULT,
        reservationNo: `G-DEMO-${st.id}`,
        paymentMethod: 'CARD',
      },
    });
  }
  // 한 편은 평점·한줄평까지 남겨둬서 후기가 있는 상태와 없는 상태를 모두 보여준다.
  if (pastShowtimes.length > 0) {
    await prisma.movieReview.create({
      data: { userId: demoUser.id, movieId: pastShowtimes[0].movieId, rating: 4, comment: '기대한 만큼 재미있었어요.' },
    });
  }

  console.log(`시딩 완료: 영화 ${movieData.length}개, ${DAYS_AHEAD}일치 상영시간표, 회차별 좌석 ${Math.round(OCCUPANCY_RATIO * 100)}% 랜덤 예약`);
  console.log(`데모 계정: flytheater / ${DEMO_PASSWORD} (관람 이력 ${pastShowtimes.length}건 — 마이페이지 확인용)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
