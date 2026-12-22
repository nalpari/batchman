// 지난밤 실행 기록. 모두 가상 데이터이고, 실패는 sample-data.js 의 BI.all 에서 가져온다.
(() => {
  const TODAY = '2026-12-22';
  const NOW = 520; // 08:40, 자정부터 센 분
  const OBJECT = {
    '데이터 길이 초과': ['length', '좁은 투입구에 걸려 구겨진 긴 종이'],
    '외부 API 응답 없음': ['timeout', '받지 않아 늘어진 수화기'],
    '메모리 부족': ['memory', '구슬이 넘쳐흐른 상자'],
    '중복 데이터': ['duplicate', '이미 찬 구멍에 얹힌 마개'],
    '분석 중': ['analyzing', '종이를 들여다보는 돋보기'],
  };
  const object = (kind) => ({ src: `assets/${OBJECT[kind][0]}.webp`, alt: OBJECT[kind][1] });

  const toMin = (t) => { const [h, m, s = 0] = t.split(':').map(Number); return h * 60 + m + s / 60; };
  const hm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
  const span = (min) => {
    const s = Math.round(min * 60);
    if (s < 60) return `${s}초`;
    if (s < 3600) return s % 60 && s < 600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.round(s / 60)}분`;
    const m = Math.round(s / 60);
    return m % 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m / 60}시간`;
  };
  const day = (d) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일`;
  const dates = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 11, 9 + i)).toISOString().slice(0, 10));

  const wob = (i) => 1 + 0.09 * Math.sin(i * 2.1);
  const every = (gap, dur) => Array.from({ length: Math.floor((NOW - 1) / gap) + 1 }, (_, i) => ({ at: i * gap, dur: dur * wob(i) }));
  const once = (at, dur) => [{ at: toMin(at), dur }];

  const jobs = [
    { job: 'stockSyncJob', title: '재고 동기화', when: '10분마다', runs: every(10, 0.7), usual: 0.7 },
    { job: 'notificationRetryJob', title: '알림 다시 보내기', when: '30분마다', runs: every(30, 1.4), usual: 1.4 },
    { job: 'exchangeRateJob', title: '환율 갱신', when: '매시 정각', runs: every(60, 0.2), usual: 0.2 },
    { job: 'logArchiveJob', title: '로그 보관', when: '매일 00:20', runs: once('00:20', 192), usual: 188 },
    { job: 'dailySettlementJob', title: '일 정산 집계', when: '매일 01:00', runs: once('01:00', 72), usual: 69 },
    { job: 'searchIndexJob', title: '검색 색인 갱신', when: '매일 02:00', runs: once('02:00', 48), usual: 50 },
    { job: 'dormantMemberJob', title: '휴면 회원 전환', when: '매일 02:30', runs: once('02:30', 9), usual: 9 },
    { job: 'partnerOrderImportJob', title: '제휴사 주문 가져오기', when: '매일 03:10', usual: 2.8 },
    { job: 'shippingStatusSyncJob', title: '배송 상태 동기화', when: '매일 04:00', usual: 1.6 },
    { job: 'recommendItemJob', title: '추천 상품 계산', when: '매일 04:30', runs: once('04:30', 55), usual: 53 },
    { job: 'memberGradeRecalcJob', title: '회원 등급 재계산', when: '매일 05:20', usual: 1.6 },
    { job: 'dailySalesReportJob', title: '일 매출 보고서', when: '매일 06:30', usual: 3 },
    { job: 'consentCleanupJob', title: '수신 동의 정리', when: '매일 07:10', runs: once('07:10', 4), usual: 4 },
    { job: 'couponIssueJob', title: '쿠폰 발급', when: '매일 09:00', runs: [], usual: 0.7 },
  ].map((j) => {
    const fail = BI.all.find((f) => f.job === j.job && f.date === TODAY);
    if (fail) {
      const at = toMin(fail.stepAt ?? '06:30:05');
      fail.stopMin = toMin(fail.stopAt);
      j.runs = [{ at, dur: fail.stopMin - at, fail }];
    }
    const past = dates.map((d) => ({ date: d, fail: BI.all.find((f) => f.job === j.job && f.date === d) }));
    return { ...j, fail, past };
  });
  const fails = jobs.filter((j) => j.fail).map((j) => j.fail);
  const total = jobs.reduce((n, j) => n + j.runs.length, 0);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 계정 메뉴. 실제 앱에서는 supabase 세션의 user_metadata 로 이름, 이메일, 프로필 사진을 채운다.
  const user = { name: '김하늘', email: 'haneul.kim@example.com' };
  document.querySelector('.top').insertAdjacentHTML('beforeend', `<details class="account">
    <summary aria-label="계정 메뉴, ${user.name}"><span>${user.name[0]}</span></summary>
    <div><b>${user.name}</b><p>${user.email}</p><a class="btn line" href="login.html#signedout">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2H2v12h4M6 8h8M11 5l3 3-3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>로그아웃</a></div></details>`);
  const account = document.querySelector('.account');
  document.addEventListener('click', (e) => { if (!account.contains(e.target)) account.open = false; });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !account.open) return;
    account.open = false;
    account.firstElementChild.focus();
  });

  window.APP = { TODAY, NOW, object, hm, span, day, jobs, fails, total, still };
})();
