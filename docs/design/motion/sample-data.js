// 시안 세 개가 함께 쓰는 가상 데이터. 실제 잡, 로그, 고객 정보가 아니다.
(() => {
  const nf = new Intl.NumberFormat('ko-KR');
  const fmt = (n) => nf.format(n);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const pad = (n) => String(Math.floor(n)).padStart(2, '0');
  const clock = (base, sec) => {
    const [h, m, s] = base.split(':').map(Number);
    const t = h * 3600 + m * 60 + s + sec;
    return `${pad(t / 3600)}:${pad((t / 60) % 60)}:${pad(t % 60)}`;
  };

  const L = (sec, lv, logger, msg, ev) => ({ sec, lv, logger, msg, ev });
  const S = (msg, ev) => ({ msg, ev, stack: true });
  const F = (label, lines) => ({ fold: label, lines });
  const frames = (list) => list.map((f) => S(`    at ${f}`));

  const SPRING = frames([
    'org.springframework.batch.core.step.item.ChunkOrientedStep.writeChunk(ChunkOrientedStep.java:614)',
    'org.springframework.batch.core.step.item.ChunkOrientedStep.processChunkSequentially(ChunkOrientedStep.java:462)',
    'org.springframework.transaction.support.TransactionTemplate.execute(TransactionTemplate.java:140)',
    'org.springframework.batch.core.step.AbstractStep.execute(AbstractStep.java:229)',
    'org.springframework.batch.core.job.SimpleStepHandler.handleStep(SimpleStepHandler.java:131)',
    'org.springframework.batch.core.job.AbstractJob.execute(AbstractJob.java:307)',
    'org.springframework.boot.batch.autoconfigure.JobLauncherApplicationRunner.run(JobLauncherApplicationRunner.java:203)',
  ]);

  // 청크마다 걸린 시간(초)에서 누적 진행을 만든다.
  const progress = (durations, chunk, total) => {
    let t = 0;
    return [[0, 0], ...durations.map((d, i) => [(t += d), Math.min((i + 1) * chunk, total)])];
  };
  const wobble = (i, k = 0) => 1 + 0.06 * Math.sin(i * 1.7 + k * 2.3);
  const steady = (n, d, k) => Array.from({ length: n }, (_, i) => d * wobble(i, k));

  function build(c) {
    const chunks = Math.ceil(c.total / c.chunk);
    const done = c.durations.length;
    const run = progress(c.durations, c.chunk, c.total);
    const saved = done * c.chunk;
    const undone = Math.min(c.chunk, c.total - saved);
    const last = run[run.length - 1];
    const stopSec = last[0] + c.stallSec;
    const usual = [0.95, 0.99, 1.01, 1.04, 1.08].map((k, i) => {
      const total = Math.round(c.total * [0.97, 1, 0.95, 0.99, 0.98][i]);
      return progress(steady(Math.ceil(total / c.chunk), c.usualSec * k, i + 1), c.chunk, total);
    });
    const chunkLines = (from, to) =>
      run.slice(from, to + 1).map(([sec, cum], i) =>
        L(sec, 'INFO', c.writer, `청크 ${from + i} 저장 완료, ${fmt(c.chunk)}건, 누계 ${fmt(cum)}건${c.chunkNote ? c.chunkNote(cum) : ''}`));

    // 줄 번호와 시각을 붙인다. 접힌 줄도 번호를 차지한다.
    let n = 0;
    let sec = -9;
    const put = (r) => {
      if (r.outside) return { ...r, time: clock(c.stepAt, r.sec) };
      n += 1;
      if (r.sec !== undefined) sec = r.sec;
      return { ...r, n, sec, time: clock(c.stepAt, sec) };
    };
    const log = c.log({ run, stopSec, chunkLines }).map((r) => (r.fold ? { fold: r.fold, lines: r.lines.map(put) } : put(r)));
    const flat = log.flatMap((r) => (r.fold ? r.lines : [r]));
    const evidence = c.evidence.map((e) => ({ ...e, row: flat.find((r) => r.ev === e.key) }));

    const out = { date: '2026-12-22', ...c, def: c, chunks, done, run, saved, undone, unread: c.total - saved - undone, stopSec, usual, log, lines: n, evidence };
    out.stopAt = clock(c.stepAt, stopSec);
    console.assert(out.saved + out.undone + out.unread === c.total, `${c.job}: 건수 합이 맞지 않음`);
    console.assert(evidence.every((e) => e.row), `${c.job}: 로그에 없는 근거`);
    return out;
  }

  const cases = [
    build({
      id: '48213', job: 'partnerOrderImportJob', title: '제휴사 주문 가져오기', step: 'importOrderStep', writer: 'PartnerOrderWriter',
      stepAt: '03:10:08', total: 31712, chunk: 500, usualSec: 2.6,
      durations: steady(36, 2.6, 0), stallSec: 2.5, exit: '1',
      kind: '데이터 길이 초과',
      headline: '배송 메모 한 건이 컬럼보다 길어 저장이 멈췄습니다',
      short: '배송 메모 137자, 컬럼은 100자',
      why: [
        '주문 PO-20261221-18204의 배송 메모가 137자였습니다.{a} 이 주문은 37번째 청크의 204번째로 저장되다가 실패했습니다.{b}',
        '저장할 컬럼이 100자까지만 받기 때문입니다.{c} 같은 청크의 500건이 모두 되돌려졌습니다.',
      ],
      guess: '제휴사가 메모 입력 제한을 바꿨을 수 있습니다. 로그만으로는 알 수 없으니 제휴사에 확인하세요.',
      evidence: [
        { key: 'a', name: '긴 메모가 들어옴', note: '처리기가 137자 메모를 자르지 않고 넘겼습니다.' },
        { key: 'b', name: '저장 실패', note: 'Batch entry는 0부터 셉니다. 203은 청크의 204번째 주문입니다.' },
        { key: 'c', name: '최초 원인', note: 'varchar(100) 컬럼에 더 긴 값이 들어왔습니다.' },
      ],
      checks: [
        { name: '배송 메모 최대 길이', now: '137자', usual: '100자 이하', verdict: '이상', ev: ['a', 'c'] },
        { name: '저장 오류', now: '1건', usual: '0건', verdict: '이상', ev: ['b'] },
        { name: '입력 파일 건수', now: '31,712건', usual: '30,126~31,712건', verdict: '정상' },
        { name: '청크당 처리 시간', now: '2.6초', usual: '2.5~2.8초', verdict: '정상' },
      ],
      fix: [
        { title: '컬럼을 300자로 늘립니다', body: '운영 반영 전에 제휴사 메모의 최대 길이를 확인하세요.', code: 'alter table partner_order\n  alter column delivery_memo type varchar(300);' },
        { title: '같은 파라미터로 다시 실행합니다', body: '37번째 청크부터 이어서 처리합니다. 저장된 18,000건은 다시 넣지 않습니다.', code: 'java -jar batch.jar \\\n  --spring.batch.job.name=partnerOrderImportJob \\\n  fileDate=20261221', rerun: true },
      ],
      rerun: { label: '고친 뒤 재실행', text: '지금 다시 실행하면 같은 주문에서 또 실패합니다.' },
      log: ({ stopSec, chunkLines }) => [
        L(-9, 'INFO', 'BatchApplication', 'Starting BatchApplication using Java 21.0.9 with PID 1'),
        L(-9, 'INFO', 'BatchApplication', 'The following 1 profile is active: "prod"'),
        L(-6, 'INFO', 'HikariDataSource', 'HikariPool-1 - Start completed.'),
        L(-4, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=partnerOrderImportJob]] launched with parameters: [fileDate=20261221]'),
        L(-4, 'INFO', 'SimpleStepHandler', 'Executing step: [downloadFileStep]'),
        L(-1, 'INFO', 'PartnerFileClient', '파일을 받았습니다. partner-orders-20261221.csv, 31,712건'),
        L(-1, 'INFO', 'AbstractStep', 'Step: [downloadFileStep] executed in 3s'),
        L(0, 'INFO', 'SimpleStepHandler', 'Executing step: [importOrderStep]'),
        F('청크 1~36 저장 완료', chunkLines(1, 36)),
        L(stopSec - 1, 'WARN', 'PartnerOrderProcessor', '배송 메모가 깁니다. 원문 그대로 넘깁니다. 주문번호=PO-20261221-18204, 길이=137', 'a'),
        L(stopSec, 'ERROR', 'AbstractStep', 'Encountered an error executing step importOrderStep in job partnerOrderImportJob'),
        S('org.springframework.dao.DataIntegrityViolationException: PreparedStatementCallback; SQL [insert into partner_order (order_no, receiver_name, delivery_memo, ordered_at) values (?, ?, ?, ?)]'),
        S('    at com.example.batch.partnerorder.PartnerOrderWriter.write(PartnerOrderWriter.java:58)'),
        F('프레임워크 호출', SPRING),
        S('Caused by: java.sql.BatchUpdateException: Batch entry 203 insert into partner_order (...) was aborted', 'b'),
        S('Caused by: org.postgresql.util.PSQLException: ERROR: value too long for type character varying(100)', 'c'),
        F('드라이버 호출', frames([
          'org.postgresql.core.v3.QueryExecutorImpl.receiveErrorResponse(QueryExecutorImpl.java:2736)',
          'org.postgresql.core.v3.QueryExecutorImpl.processResults(QueryExecutorImpl.java:2421)',
          'org.postgresql.jdbc.PgStatement.executeBatch(PgStatement.java:923)',
          'com.zaxxer.hikari.pool.ProxyStatement.executeBatch(ProxyStatement.java:128)',
        ])),
        L(stopSec, 'INFO', 'AbstractStep', `Step: [importOrderStep] executed in ${Math.floor(stopSec / 60)}m${pad(stopSec % 60)}s`),
        L(stopSec, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=partnerOrderImportJob]] completed with status: [FAILED]'),
        L(stopSec + 1, 'INFO', 'HikariDataSource', 'HikariPool-1 - Shutdown completed.'),
      ],
    }),
    build({
      id: '48219', job: 'shippingStatusSyncJob', title: '배송 상태 동기화', step: 'syncStatusStep', writer: 'ShippingStatusWriter',
      stepAt: '04:00:06', total: 2400, chunk: 100, usualSec: 4.1,
      durations: steady(9, 4.1, 0), stallSec: 94, exit: '1',
      kind: '외부 API 응답 없음',
      headline: '택배사 API가 세 번 연속 응답하지 않아 멈췄습니다',
      short: '택배사 API 30초 제한 3회 초과',
      why: [
        '10번째 청크에서 택배사 조회가 30초 안에 끝나지 않았습니다.{a} 재시도도 같은 이유로 실패했습니다.{b}',
        '허용한 세 번을 모두 써서 스텝이 끝났습니다.{c} 앞선 아홉 청크는 정상 속도로 저장됐습니다.',
      ],
      guess: '우리 코드가 아니라 택배사 쪽 장애일 가능성이 큽니다. 같은 시각 다른 업체의 장애 공지를 확인하세요.',
      evidence: [
        { key: 'a', name: '첫 시간 초과', note: '여기서부터 진행이 멈췄습니다.' },
        { key: 'b', name: '마지막 재시도', note: '두 번 기다렸다가 다시 불렀지만 결과가 같습니다.' },
        { key: 'c', name: '최초 원인', note: '연결은 됐지만 응답이 오지 않았습니다.' },
      ],
      checks: [
        { name: '택배사 응답 시간', now: '30초 초과', usual: '1초 이내', verdict: '이상', ev: ['a', 'c'] },
        { name: '재시도', now: '3회 모두 실패', usual: '0회', verdict: '이상', ev: ['b'] },
        { name: '조회 대상 건수', now: '2,400건', usual: '2,280~2,400건', verdict: '정상' },
        { name: '멈추기 전 청크 시간', now: '4.1초', usual: '3.9~4.4초', verdict: '정상' },
      ],
      fix: [
        { title: '택배사 API가 돌아왔는지 확인합니다', body: '1초 안에 200이 오면 다시 실행해도 됩니다.', code: "curl -m 5 -o /dev/null -w '%{http_code} %{time_total}s' \\\n  https://api.courier.example/v2/health" },
        { title: '같은 파라미터로 다시 실행합니다', body: '10번째 청크부터 이어서 처리합니다. 저장된 900건은 건너뜁니다.', code: 'java -jar batch.jar \\\n  --spring.batch.job.name=shippingStatusSyncJob \\\n  runAt=2026-12-22T04:00', rerun: true },
      ],
      rerun: { label: 'API 확인 후 재실행', text: '코드를 고칠 필요는 없습니다. 택배사 API가 돌아왔는지만 보세요.' },
      log: ({ run, stopSec, chunkLines }) => {
        const t = run[run.length - 1][0];
        return [
          L(-9, 'INFO', 'BatchApplication', 'Starting BatchApplication using Java 21.0.9 with PID 1'),
          L(-6, 'INFO', 'HikariDataSource', 'HikariPool-1 - Start completed.'),
          L(-1, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=shippingStatusSyncJob]] launched with parameters: [runAt=2026-12-22T04:00]'),
          L(0, 'INFO', 'SimpleStepHandler', 'Executing step: [syncStatusStep]'),
          F(`청크 1~${run.length - 1} 저장 완료`, chunkLines(1, run.length - 1)),
          L(t + 30, 'WARN', 'CourierClient', '배송 조회 시간 초과. 시도 1/3, 제한 30초, 2초 뒤 재시도', 'a'),
          L(t + 62, 'WARN', 'CourierClient', '배송 조회 시간 초과. 시도 2/3, 제한 30초, 2초 뒤 재시도'),
          L(t + 94, 'WARN', 'CourierClient', '배송 조회 시간 초과. 시도 3/3, 제한 30초, 더 시도하지 않음', 'b'),
          L(stopSec, 'ERROR', 'AbstractStep', 'Encountered an error executing step syncStatusStep in job shippingStatusSyncJob'),
          S('org.springframework.web.client.ResourceAccessException: I/O error on GET request for "https://api.courier.example/v2/status": Read timed out'),
          S('    at com.example.batch.shipping.CourierClient.fetchStatus(CourierClient.java:91)'),
          F('프레임워크 호출', SPRING),
          S('Caused by: java.net.SocketTimeoutException: Read timed out', 'c'),
          L(stopSec, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=shippingStatusSyncJob]] completed with status: [FAILED]'),
          L(stopSec + 1, 'INFO', 'HikariDataSource', 'HikariPool-1 - Shutdown completed.'),
        ];
      },
    }),
    build({
      id: '48226', job: 'memberGradeRecalcJob', title: '회원 등급 재계산', step: 'recalcGradeStep', writer: 'MemberGradeWriter',
      stepAt: '05:20:07', total: 88000, chunk: 1000, usualSec: 1.1,
      durations: Array.from({ length: 52 }, (_, i) => 1.1 * wobble(i) + Math.max(0, i - 30) ** 2 * 0.0125), stallSec: 48, exit: '137',
      chunkNote: (cum) => `, 등급 캐시 ${fmt(cum)}건`,
      kind: '메모리 부족',
      headline: '메모리가 부족해 컨테이너가 강제로 종료됐습니다',
      short: '메모리 한도 초과, 종료 코드 137',
      why: [
        '청크가 점점 느려지다가{a} DB 연결 관리 스레드가 48초 동안 멈췄습니다.{b}',
        '그 뒤 로그가 오류 없이 끊겼고, ECS는 메모리 초과로 태스크를 종료했다고 기록했습니다.{c}',
      ],
      guess: '등급 캐시가 청크마다 1,000건씩 늘기만 합니다. 이 캐시가 메모리를 채웠을 가능성이 크지만, 힙 덤프가 없어 확정하지 못했습니다.',
      evidence: [
        { key: 'a', name: '느려진 청크', note: '평소 1.1초이던 청크가 6초를 넘겼습니다. 캐시도 52,000건까지 늘었습니다.' },
        { key: 'b', name: '스레드 멈춤', note: '메모리 회수에 시간을 다 쓸 때 자주 보이는 경고입니다.' },
        { key: 'c', name: '종료 사유', note: '애플리케이션 로그가 아니라 ECS 태스크 기록입니다.' },
      ],
      checks: [
        { name: '컨테이너 종료 코드', now: '137', usual: '0', verdict: '이상', ev: ['c'] },
        { name: '마지막 청크 시간', now: '6.5초', usual: '1.0~1.2초', verdict: '이상', ev: ['a'] },
        { name: '스레드 멈춤', now: '48초', usual: '없음', verdict: '이상', ev: ['b'] },
        { name: '대상 회원 수', now: '88,000명', usual: '83,600~88,000명', verdict: '정상' },
      ],
      fix: [
        { title: '등급 캐시를 청크마다 비웁니다', body: '추정한 원인입니다. 고치기 전에 힙 덤프로 확인하면 확실합니다.', code: '// MemberGradeWriter.java\n  writeGrades(chunk);\n+ gradeCache.clear();' },
        { title: '멈춘 실행 기록을 닫습니다', body: '강제 종료라 기록이 STARTED로 남았습니다. 닫지 않으면 재실행이 거절됩니다.', code: "update batch_step_execution\n   set status = 'FAILED', exit_code = 'FAILED', end_time = now()\n where job_execution_id = 48226 and status = 'STARTED';\n\nupdate batch_job_execution\n   set status = 'FAILED', exit_code = 'FAILED', end_time = now()\n where job_execution_id = 48226;" },
        { title: '같은 파라미터로 다시 실행합니다', body: '53번째 청크부터 이어서 처리합니다.', code: 'java -jar batch.jar \\\n  --spring.batch.job.name=memberGradeRecalcJob \\\n  baseDt=20261222', rerun: true },
      ],
      rerun: { label: '기록을 닫은 뒤 재실행', text: '실행 기록이 STARTED로 남아 있어 지금은 재실행이 거절됩니다.' },
      log: ({ run, stopSec, chunkLines }) => {
        const last = chunkLines(52, 52)[0];
        return [
          L(-9, 'INFO', 'BatchApplication', 'Starting BatchApplication using Java 21.0.9 with PID 1'),
          L(-6, 'INFO', 'HikariDataSource', 'HikariPool-1 - Start completed.'),
          L(-1, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=memberGradeRecalcJob]] launched with parameters: [baseDt=20261222]'),
          L(0, 'INFO', 'SimpleStepHandler', 'Executing step: [recalcGradeStep]'),
          F('청크 1~49 저장 완료', chunkLines(1, 49)),
          ...chunkLines(50, 51),
          { ...last, ev: 'a' },
          L(stopSec, 'WARN', 'HikariPool', 'HikariPool-1 - Thread starvation or clock leap detected (housekeeper delta=48s12ms).', 'b'),
          { outside: 'ECS', sec: stopSec, msg: 'OutOfMemoryError: Container killed due to memory usage, exitCode=137', ev: 'c' },
        ];
      },
    }),
    { id: '48231', date: '2026-12-22', job: 'dailySalesReportJob', title: '일 매출 보고서', pending: true, kind: '분석 중', short: '로그 1,204줄을 읽는 중', stopAt: '06:30:41', headline: '로그를 읽고 있습니다', lines: 1204 },
  ];

  // 같은 배치의 지난 실패. 정의를 다시 쓰고 날짜와 건수 문구만 바꾼다.
  const again = (id, over, swaps) => {
    const { def, ...c } = build({ ...cases.find((x) => x.id === id).def, ...over });
    return JSON.parse(swaps.reduce((t, [a, b]) => t.replaceAll(a, b), JSON.stringify(c)));
  };
  const history = [
    again('48219', { id: '48160', date: '2026-12-21', durations: steady(14, 4.1, 2), resolvedAt: '12월 21일 05:12' },
      [['2026-12-22', '2026-12-21'], ['10번째', '15번째'], ['아홉 청크', '열네 청크'], ['저장된 900건', '저장된 1,400건']]),
    build({
      id: '48087', date: '2026-12-19', resolvedAt: '12월 19일 10:26', job: 'couponIssueJob', title: '쿠폰 발급', step: 'issueCouponStep', writer: 'CouponIssueWriter',
      stepAt: '09:00:05', total: 12000, chunk: 500, usualSec: 1.8,
      durations: steady(7, 1.8, 0), stallSec: 1, exit: '1',
      kind: '중복 데이터',
      headline: '이미 발급한 쿠폰을 다시 넣으려다 멈췄습니다',
      short: '같은 회원에게 같은 쿠폰 중복 발급',
      why: [
        '대상 파일에 같은 회원이 두 번 들어 있었습니다.{a} 8번째 청크에서 두 번째 쿠폰을 저장하다가 실패했습니다.{b}',
        '한 회원은 같은 쿠폰을 한 장만 가질 수 있기 때문입니다.{c} 같은 청크의 500건이 모두 되돌려졌습니다.',
      ],
      guess: '대상 파일을 만들 때 중복이 걸러지지 않은 이유는 이 로그에 없습니다. 파일을 만든 쪽에 확인하세요.',
      evidence: [
        { key: 'a', name: '중복 대상', note: '건너뛰지 않고 경고만 남겼습니다.' },
        { key: 'b', name: '저장 실패', note: '중복된 회원이 들어 있는 청크입니다.' },
        { key: 'c', name: '최초 원인', note: '회원과 쿠폰의 조합은 하나만 저장할 수 있습니다.' },
      ],
      checks: [],
      fix: [
        { title: '대상 파일에서 중복 회원을 지웁니다', body: '회원 번호가 첫 번째 열에 있는 파일 기준입니다.', code: "awk -F, '!seen[$1]++' coupon-target-20261219.csv \
  > coupon-target-20261219.dedup.csv" },
        { title: '중복을 지운 파일로 새로 실행합니다', body: '파일이 바뀌면 이어서 처리할 수 없습니다. 먼저 저장된 3,500건을 대상에서 빼세요.', code: 'java -jar batch.jar \
  --spring.batch.job.name=couponIssueJob \
  targetFile=coupon-target-20261219.dedup.csv', rerun: true },
      ],
      rerun: { label: '고친 뒤 재실행', text: '같은 파일로 다시 실행하면 같은 회원에서 또 실패합니다.' },
      log: ({ stopSec, chunkLines }) => [
        L(-9, 'INFO', 'BatchApplication', 'Starting BatchApplication using Java 21.0.9 with PID 1'),
        L(-6, 'INFO', 'HikariDataSource', 'HikariPool-1 - Start completed.'),
        L(-1, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=couponIssueJob]] launched with parameters: [targetFile=coupon-target-20261219.csv]'),
        L(0, 'INFO', 'SimpleStepHandler', 'Executing step: [issueCouponStep]'),
        F('청크 1~7 저장 완료', chunkLines(1, 7)),
        L(stopSec, 'WARN', 'CouponIssueProcessor', '대상 파일에 같은 회원이 있습니다. 회원=M0029184, 첫 줄=1207, 현재 줄=3811', 'a'),
        L(stopSec, 'ERROR', 'AbstractStep', 'Encountered an error executing step issueCouponStep in job couponIssueJob'),
        S('org.springframework.dao.DuplicateKeyException: PreparedStatementCallback; SQL [insert into member_coupon (member_no, coupon_no, issued_at) values (?, ?, ?)]', 'b'),
        S('    at com.example.batch.coupon.CouponIssueWriter.write(CouponIssueWriter.java:44)'),
        F('프레임워크 호출', SPRING),
        S('Caused by: org.postgresql.util.PSQLException: ERROR: duplicate key value violates unique constraint "uk_member_coupon"', 'c'),
        L(stopSec, 'INFO', 'JobOperator', 'Job: [SimpleJob: [name=couponIssueJob]] completed with status: [FAILED]'),
        L(stopSec + 1, 'INFO', 'HikariDataSource', 'HikariPool-1 - Shutdown completed.'),
      ],
    }),
    again('48219', { id: '48044', date: '2026-12-18', durations: steady(6, 4.1, 3), resolvedAt: '12월 18일 04:51' },
      [['2026-12-22', '2026-12-18'], ['10번째', '7번째'], ['아홉 청크', '여섯 청크'], ['저장된 900건', '저장된 600건']]),
    again('48226', { id: '47921', date: '2026-12-16', resolvedAt: '12월 16일 09:40' }, [['20261222', '20261216'], ['48226', '47921']]),
  ];
  const all = [...cases, ...history].sort((a, b) => (b.date + b.stopAt).localeCompare(a.date + a.stopAt));

  const current = () => cases.find((c) => c.id === location.hash.slice(1)) ?? cases[0];

  // [data-copy] 버튼 하나로 복사와 완료 표시를 처리한다.
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const text = b.closest('[data-code]').querySelector('code').textContent;
    const label = b.dataset.label ?? (b.dataset.label = b.textContent);
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = '복사됨';
    } catch {
      getSelection().selectAllChildren(b.closest('[data-code]').querySelector('code'));
      b.textContent = '선택됨. 직접 복사하세요';
    }
    setTimeout(() => (b.textContent = label), 1600);
  });

  window.BI = { all, cases, current, fmt, esc, clock };
})();
