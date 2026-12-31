import { expect, test } from "vitest";
import { MAX_LINE, maskLine } from "./mask-log";

// 값은 모두 지어낸 것이다. 실제 로그를 옮겨 적지 않는다.
test.each([
  // 비밀 값
  ["결제키 abcdefg", /abcdefg/],
  ['Caused by: PaymentException: 결제키 abcdefg, message="홍길동"', /abcdefg|홍길동/],
  ["PAYKEY fooBAR", /fooBAR/],
  ["결제키 [fooBAR]", /fooBAR/],
  ["토큰 abcdefghijklmnop", /abcdef/],
  ["password = hello world", /hello|world/],
  ["password=p@ss,w0rd", /p@ss|w0rd/],
  ["db.password: my;secret", /my|;secret/],
  ["client_secret=abc def ghi", /abc|def|ghi/],
  ["password hunter2x", /hunter/],
  ["비밀번호는 hunter 입니다", /hunter/],
  ["결제키 tviva_abcDEFghi", /tviva|DEF/],
  ["Authorization: Bearer abc.def-123, X-Api-Key: k1", /abc|k1/],
  ['accessToken=abc== password: p@ss "secret":"s3" pwd=\'a b\'', /abc|p@ss|s3|a b/],
  ["key AKIAEXAMPLEEXAMPLE00 sk_test_abcdefgh eyJhbGciOi.eyJzdWIi.c2ln", /AKIA|abcdefgh|eyJ/],
  ["문서 등록 실패: payKey=sample_pk_x, amount=35000, status=500", /sample|35000/],
  // 요청과 응답 본문
  ["message=payKey%3DAbcdefgh%26ordNo%3DAB", /Abcdefgh|DAB/],
  ["sent %7B%22name%22%3A%22hong%22%7D", /hong/],
  ['response: {"name":"홍길동","items":[{"id":1}]} 끝', /홍길동|items/],
  ['sent {"name":"홍길동","pri', /홍길동/],
  ['  "receiver" : "홍길동",', /홍길동/],
  ["got <r><name>홍길동</name></r>", /홍길동/],
  ["requestBody=홍길동 서울 a b c", /홍길동|서울/],
  ["==> Parameters: 홍길동(String), ORD123(String)", /홍길동|ORD123/],
  // 사람
  ["name=KIM_MIN_SU,customerName=KIM_MIN_SU", /KIM/],
  ["받는 사람: 홍길동, 수령자: 김가나", /홍길동|김가나/],
  ["고객명은 홍길동", /홍길동/],
  ["수령인: 홍길동 / 주문자 김철수, 이영희님", /홍길동|김철수|이영희/],
  ["고객명 홍길동, 고객 김철수 처리", /홍길동|김철수/],
  ["Order(id=1, name=홍길동, address=서울시 강남구 어딘가로 1, memo=문 앞에 놔 주세요)", /홍길동|서울|문 앞|id=1/],
  ["Caused by: a.b.SampleException: 홍길동", /홍길동/],
  ["User kimminsu not found", /kimminsu/],
  ["Invalid user KimMinSu for kimMinSu", /im ?Min/i],
  ["message=홍길동 고객의 주문이 없습니다", /홍길동/],
  ["reason: 홍길동 요청", /홍길동/],
  ["작업자 김철수가 요청", /김철수/],
  ["홍길동 주문 처리 실패", /홍길동/],
  ["요청 실패: 홍길동, 서울시 강남구", /홍길동|강남/],
  ["우리은행 110-123-456789 홍길동", /110|456789|홍길동/],
  ["  홍길동", /홍길동/],
  ["고객 홍길동(010-1234-5678)의 주문 A-1029 결제 실패", /홍길동|5678|1029/],
  ["SELECT * FROM member WHERE name = '홍길동' AND tel like '%5678'", /홍길동|5678/],
  ["Order[id=12, items=[Item[name=비밀상품, price=1200]]]", /12|비밀상품/],
  ["파일이 없습니다: /data/in/hong_20261221.csv", /hong|2026/],
  // 전화, 이메일, 주소
  ["tel 010-1234-5678 / 01012345678 / +82 10 1234 5678 / 02) 123-4567", /1234|5678|4567/],
  ["010(1234)5678, 010·1234·5678, 010 1234  5678", /1234|5678/],
  ["send to hong.gildong+a@example.co.kr failed", /hong|example/],
  ["배송지 서울특별시 강남구 테헤란로 12 3층", /강남|테헤란|12/],
  ["배송지 서울 강남구 테헤란로 12", /강남|테헤란|12/],
  ["message=서울 강남구 테헤란로 12 배송 불가", /강남|테헤란|12/],
  ["경기 성남시 분당구 어느길 7 로 보냄", /성남|분당|어느길/],
  // 식별자와 금액
  ["doc_no=ABC_DEF, slip_no=ORD_ABC", /ABC/],
  ["doc_no=77, slip_no=88, 원거래=A9, 금액=1200, tmp_log_no=5", /77|88|A9|1200|=5/],
  ["번호=[[101, 102]] 주문번호: 103, 104 주문 105 처리", /10[1-5]/],
  ["Order #1234 failed for customer 77, ordNo 991, 주문(55)", /1234|77|991|55/],
  ["PO-20261221-18204 ORD1234AB 550e8400-e29b-41d4-a716-446655440000", /1820|1234|e29b/],
  ["no such 12345678, 1234번 주문", /1234/],
  ["1234-5678-9012-3456 900101-1234567 1990-01-01", /1234|9001|1990/],
  ["35,000원 1,234,567 3만 원", /35|234|3만/],
  ["foo=bar grade=vip", /bar|vip/],
  ["비고: 홍길동 요청", /홍길동/],
  // 서버
  ["taskArn=arn:aws:ecs:ap-1:123456789012:task/c/abc, account 123456789012", /123456789012|arn:aws/],
  ["Database: jdbc:postgresql://db.sample.internal:5432/orders (PostgreSQL 18.3)", /sample|orders|5432/],
  ['I/O error on POST request for "http://10.1.2.3:8080/api/x?user=kim": 10.1.2.3:8080', /10\.1|8080|kim/],
  ["Connection to db-1.sample.internal:5432 refused, sample-host/10.0.0.1:443", /sample|10\.0|443/],
  ["java.net.UnknownHostException: samplehost", /samplehost/],
  // SQL과 DB 오류
  ["Caused by: SQLIntegrityConstraintViolationException: Duplicate entry 'KIM_MIN_SU' for key x", /KIM/],
  ["### SQL: insert into t (a,b) values ($$홍길동$$, 12)", /홍길동|12/],
  ["### SQL: insert into t (a, b) values ('홍길동', 12, 'x''y') where c = 34", /홍길동|12|x|34/],
  ["### SQL: select a from t where b = 'hong", /hong/],
  ["update t set a = kim where b = $1$비밀$1$", /kim|비밀/],
  ["Detail: Key (email, no)=(kim, 7) already exists.", /kim|7/],
  ["Failing row contains (1, kim)", /kim|1/],
  ['For input string: "12a"', /12a/],
  // 이름표가 붙은 자리의 값은 모양이 어떻든 가린다.
  ["password: null!admin", /admin/],
  ["password: null-admin", /admin/],
  ['customerName="alice.Kim"', /alice|Kim/],
  ["username=park.Hana", /park|Hana/],
  ["doc_no=foo.Bar", /foo|Bar/],
  ["name=AliceError", /Alice/],
  ["name=Kim.java:1234", /Kim/],
  ["name=AliceJob", /Alice/],
  ["name: AliceStep, customer:AliceException", /Alice/],
  ["주문번호:12345678 주문 실패", /1234/],
  ["orderId:12345678건 처리", /1234/],
  ["주문번호=2026건 처리", /2026/],
  ["상품명=무선 이어폰 블루", /무선|이어폰|블루/],
  ["상품명: 무선 이어폰, 블루 색상", /무선|이어폰|블루/],
  ["title=select KIMMINSU from t where a = 1", /KIMMINSU/],
  ["status=KIM_MIN_SU, state=HongGildong, job=HongGildong, step=minsu", /KIM|Hong|minsu/],
  ["admin=1234567, items=1234567", /1234/],
  ["User 李小龍 not found", /李|小|龍/],
  ["user José Пётр 田中さん rejected", /Jos|é|П|田|さ/],
  // 앞에 무엇인지 적혀 있어도 식별자로 보이지 않으면 가린다.
  ["index 'KIMMINSU', type \"hunter\", property 'minsu_kim'", /KIM|hunter|minsu/],
  ["user_minsu hong_user", /minsu|hong/],
  ["user alice.Kim rejected", /alice|Kim/],
  // SQL처럼 보이는 영어 문장
  ["Failed to select member KIMMINSU from cache", /KIMMINSU/],
  ["with customer minsu paid by Hilton", /minsu|Hilton/],
  ["bad SQL grammar [select a from t where b=?]; user Minsu Kim rejected", /Minsu|Kim/],
  ["insert into t (a) values (1) ORD20251234", /2025/],
  ['select * from orders where name = "KIMMINSU"', /KIMMINSU/],
  ['insert into t (a) values ("KIMMINSU")', /KIMMINSU/],
  // 건수로 보이는 번호와 다른 구분 기호
  ["주문번호 202512345 건 처리 실패", /2025/],
  ["승인번호 12345678 건 실패", /1234/],
  ["결제 12345678건 취소", /1234/],
  ["홍길동|01012345678|서울", /홍길동|0101/],
  ["{홍길동=3, 김가나=4}", /홍길동|김가나/],
  ["홍길동\t김가나", /홍길동|김가나/],
  // 앞쪽에서 잘려도 값이 남지 않는다.
  [`${"가 ".repeat(MAX_LINE / 2 - 10)}password=abcdefghijklmnopqrstuvwxyz`, /abc/],
])("가린다: %s", (line, leaked) => {
  expect(maskLine(line)).not.toMatch(leaked);
});

test.each([
  "Running default command line with: [baseAt=2026-01-02T03:21:07, dryRun=null]",
  "Job: [SimpleJob: [name=sampleJob]] launched with the following parameters: [{JobParameter{name='baseAt', value=2026-01-02T14:05, type=class java.lang.String, identifying=true}}]",
  "Job: [SimpleJob: [name=sampleJob]] completed with the following parameters: [{}] and the following status: [FAILED] in 2s31ms",
  "Encountered an error executing step sampleStep in job sampleJob",
  "작업 준비 단계의 오류를 기록했습니다. jobName=sampleJob, errorType=MISSING_ARGUMENT",
  "전체 복사는 requestId와 dryRun=N을 같이 넣어야 합니다.",
  "재고 맞춤 확인 문서 1건, 변경 0건, 제외 0건, 오류 1건",
  "문서 등록 실패: status=500, code=REQUEST_FAILED",
  "응답을 해석하지 못했습니다(등록됐는지 불분명함). code=UNKNOWN",
  'Caused by: org.postgresql.util.PSQLException: ERROR: column "note_text" of relation "sample_note" does not exist',
  'Caused by: org.postgresql.util.PSQLException: ERROR: column "zip2" of relation "sales_2025" does not exist',
  "java.sql.SQLSyntaxErrorException: Unknown column 'zip2' in 'field list'",
  "jobName=Order2026Job, exit_code=137, at A.java:1234",
  "ERROR: value too long for type character varying(100)",
  "Connection is not available, request timed out after 30001ms (total=10, active=10, idle=0, waiting=3)",
  "java.lang.OutOfMemoryError: Java heap space",
  "java.net.SocketTimeoutException: Read timed out",
  "500 Internal Server Error",
  "외부 API가 500 응답을 돌려줬습니다. 3번 재시도했습니다.",
  "Step: [sampleStep] executed in 412ms",
  "### SQL: insert into sales_2025 as s (shade_no, zip2) values (?, ?)",
  "Application run failed",
  "Batch entry 203 was aborted",
  'Cannot invoke "com.sample.Order.getId()" because "order" is null',
  "PreparedStatementCallback; SQL [insert into sample_note (note_no, memo) values (?, ?)]; ERROR: value too long for type character varying(100)",
  "SQL state [42P01]; error code [0]",
  "ORA-00942: table or view does not exist",
  "Skip limit of '10' exceeded",
  // 지어낸 원인 네 가지. 가린 뒤에도 무엇이 잘못됐는지 읽을 수 있어야 한다.
  "Caused by: org.springframework.batch.core.job.parameters.InvalidJobParametersException: 전체 복사는 requestId와 dryRun=N을 같이 넣어야 합니다. dryRun=null",
  "ERROR: permission denied for table orders",
  "문서 등록 실패: status=500, code=REQUEST_FAILED_ON_SERVER",
  "확인 주문 12건, 결제 4건, 1,300개 중 2회 오류",
  "bad SQL grammar [select a, b from t where b = ? and c in (?, ?) order by a]",
  "거래처 안내 문구 저장 실패 (길이 142자, 최대 120자)",
  "외부 창고 API 응답 500: The request has failed.",
])("원인을 아는 데 필요한 글은 남긴다: %s", (line) => {
  expect(maskLine(line)).toBe(line);
});

test.each([
  ["memo=가나다라마바사", "memo=*******"],
  ["foo=abcde", "foo=*****"],
  ["foo=12345678", "foo=********"],
  ["doc_no=12345, 금액=35000, 휴대폰: 010-1234-5678", "doc_no=*****, 금액=*****, 휴대폰: 010-****-****"],
  ["수령인: 홍길동, email=a@example.com, address=서울 강남구", "수령인: ***, email=*@*******.***, address=** ***"],
  ["url=http://a.example/x token=abc", "url=****://*.*******/* token=***"],
  ["message=HTTP_500 내부 시스템 오류", "message=HTTP_500 ** *** **"],
  ["상품명=무선 이어폰 블루, status=500", "상품명=** *** **, status=500"],
  ["주문번호:12345678 주문 실패", "주문번호:******** 주문 실패"],
  ["password=null, token: null", "password=null, token: null"],
  ["insert into t (memo) values ('가나다라마')", "insert into t (memo) values ('*****')"],
  ["Failing row contains (1, 가나)", "Failing row contains (*, **)"],
  [
    "User: arn:aws:sts::123456789012:assumed-role/r/s is not authorized to perform: s3:GetObject on resource: arn:aws:ecs:r:1:task/x because no identity-based policy allows the s3:GetObject action",
    "User: ********************…(42자) is not authorized to perform: s3:GetObject on resource: ********************…(22자) because no identity-based policy allows the s3:GetObject action",
  ],
  ['requestBody={"a":1}', 'requestBody={"*":*}'],
])("값의 자리만 바뀌고 이름표와 문구는 그대로다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test.each([
  ["name=홍길동", "name=***"],
  ["code_no=PO-20261221-18204", "code_no=**-********-*****"],
  ["email=hong@example.com", "email=****@*******.***"],
  ["전화 010-1111-1111, 01012345678, 02) 123-4567, 031.123.4567", "전화 010-****-****, 010********, 02) ***-****, 031.***.****"],
  ["tel=+82 10 1234 5678", "tel=+82 ** **** ****"],
  // 전화번호로 알아본 것만 앞을 남긴다.
  ["doc_no=010-1111-1111", "doc_no=***-****-****"],
  ["User kimminsu parkhana rejected", "User ******** ******** rejected"],
  ["name=李小龍 name=José name=👍🏽가", "name=*** name=**** name=**"],
  [`memo=${"가".repeat(20)}`, `memo=${"*".repeat(20)}`],
  [`memo=${"가-".repeat(70)}`, "memo=********************…(140자)"],
])("글자마다 별 하나로 바꾸고 구분 기호는 남긴다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test.each([
  ["password=a", "password=***"],
  ["password=abcdefghijklmnopqrstuvwxyz-0123456789", "password=***"],
  ["Authorization: Bearer abc.def-ghi", "Authorization: ***"],
  ["key eyJhbGciOi.eyJzdWIi.c2ln 끝", "key *** 끝"],
  ["payKey=ab-cd, status=500", "payKey=***, status=500"],
  ["token=abc%3D%3Dx, status=500", "***, status=500"],
  ["sent password%3Dabcdef%26a%3Db", "sent ***"],
  ["password is hunter2", "password is ***"],
  ["secret was abcdef", "secret was ***"],
  ["password not hunter2longer", "password not ***"],
  ["password mismatch: expected hunter2", "password mismatch: expected ***"],
  ["password changed to abcdef123", "password *** to ***"],
  ["password invalid secret summer", "password invalid secret ***"],
  ["api.key=abcdef123456", "api.key=***"],
  ["session.id=abcdef123456", "session.id=***"],
])("비밀 값은 길이도 모양도 알리지 않는다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test.each([
  ["password is invalid", "password is invalid"],
  ["token expired at 2026-12-28 10:00:00", "token expired at 2026-12-28 10:00:00"],
  ["password must be at least 8 characters", "password must be at least 8 characters"],
  ["token invalid: 401 Unauthorized", "token invalid: 401 Unauthorized"],
  ["password is invalid, userId=abc123", "password is invalid, userId=******"],
])("비밀 라벨 뒤의 정해진 문구는 남긴다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test.each([
  ["memo=확인…요망", "memo=**…**"],
  ["memo=㈜가나", "memo=***"],
  [`memo=${"가…".repeat(15)}`, "memo=********************…(30자)"],
  ["ｐａｓｓｗｏｒｄ＝ｈｕｎｔｅｒ２", "password=***"],
  ["메일 발송 실패: 홍길동@example.com", "메일 발송 실패: ***@*******.***"],
])("가린 글자 수는 원래 글자 수와 같다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test("비밀 값이 더 긴 값 안에 있어도 그 길이가 드러나지 않는다", () => {
  for (const line of [(v: string) => `message=오류 token ${v}x1`, (v: string) => `requestBody={"password":"${v}"}`, (v: string) => `url=https://user:${v}@a.example/x`]) {
    expect(maskLine(line("ab"))).toBe(maskLine(line("abcdefghijklmnop")));
  }
});

test("잘린 줄의 끝까지 이어진 값은 더 있었다고 적는다", () => {
  expect(maskLine(`memo=${"가".repeat(5_000)}`)).toMatch(/^memo=\*{20}…\([\d,]+자 이상\) …\(뒷부분 생략\)$/);
});

test.each([
  ["name=***홍길동", /홍길동/],
  ["name=*** 홍길동 ***", /홍길동/],
  ["password=***hunter", /hunter/],
  ["password: (본문 3줄 생략) hunter", /hunter/],
  ["memo=\ue000\ue001 가나다", /가나다|[\ue000-\uf8ff]/],
  ["*** kimminsu ***", /kimminsu/],
  ["name=홍길동…(3자) 김가나", /홍길동|김가나/],
])("로그에 표시와 같은 글이 있어도 값을 숨겨 내보내지 못한다: %s", (line, leaked) => {
  expect(maskLine(line)).not.toMatch(leaked);
});

test("너무 긴 줄은 앞만 보고 나머지는 뺐다고만 적는다", () => {
  const masked = maskLine(`오류 ${"가".repeat(5_000)} 끝`);
  expect(masked.length).toBeLessThan(MAX_LINE + 50);
  expect(masked).toMatch(/ …\(뒷부분 생략\)$/);
});

test.each(["'", '"', '{"a":', "a=", "a.", "1,", "주문 ", "<a>", "select ", "(a)=(", "a-", "가", "a@", "%3D", "010-", "서울 강남구 ", "a:", "[", "a ", "$$"])(
  "아주 긴 줄도 금방 끝난다: %j",
  (part) => {
    const started = performance.now();
    maskLine(part.repeat(2_000_000 / part.length));
    expect(performance.now() - started).toBeLessThan(200);
  },
);

test.each([
  // 값 안의 `,키:`나 `;키=`에서 끝나지 않는다.
  ["password=abc123,오류:실제비밀뒷부분", "password=***"],
  ["password=p@ss;test:admin-server-order", "password=***"],
  ["password=p@ss,하늘바다:admin", "password=***"],
  ["password=p@ss,zxqv=admin", "password=***"],
  ["password=p@ss,하늘바다token=admin", "password=***"],
  ["password = 'my;오류:비밀뒷부분'", "password = ***"],
  ["password = 'my,a=b,secretTail'", "password = ***"],
  ["password = 'my,status=1,secretTail', status=500", "password = ***, status=500"],
  [String.raw`password="my\",status=1,secretTail", status=500`, "password=***, status=500"],
  ["password='my,status=1,secretTail", "password=***"],
  // 기호 없이 이어 쓴 값의 `=`
  ["token is secretPart=tailPart", "token is ***"],
  ["password is admin=myRealPass", "password is ***"],
  ["password is myBase64Val==", "password is ***"],
  ["password is passwordTail123", "password is ***"],
  ["password changed to admin=myRealPass", "password *** to ***"],
  ["password is invalid, zxqv=admin", "password is invalid, ***"],
  // 다음 이름표는 그대로 알아본다.
  ["token expired status=401", "token expired status=401"],
  ["password=abc, requestId=77, status=500", "password=***, requestId=**, status=500"],
  ["password=abc, 주문번호: 77", "password=***, 주문번호: **"],
  ["password=abc, java.lang.IllegalStateException: 실패", "password=***, java.lang.IllegalStateException: 실패"],
  ["password=abc, SampleException: status=500", "password=***, SampleException: status=500"],
  ["password=abc, A.java:12", "password=***, A.java:12"],
])("비밀 값 안에 다음 이름표처럼 생긴 글이 있어도 끝까지 가린다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test("주소의 비밀번호에 @나 /가 있어도 길이가 드러나지 않는다", () => {
  for (const line of [(v: string) => `https://user:p@ssword${v}@db.example.com/app`, (v: string) => `https://user:pa/ss${v}@db.example.com/app`]) {
    expect(maskLine(line("1"))).toBe(maskLine(line("1234567890")));
  }
});

test.each([
  [
    "SQL [select a from t where x = 1]; Caused by: SQL [insert into t values ($$홍길동$$)]",
    "SQL [select a from t where x = *]; Caused by: SQL [insert into t values ('***')]",
  ],
  ["SQL [select a from t where x = 1]; SQL [select a from t where x = 2]; SQL [update t set a = $$가나$$]", "SQL [select a from t where x = *]; SQL [select a from t where x = *]; SQL [update t set a = '**']"],
])("한 줄에 SQL이 여러 번 나와도 모두 가린다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test.each(["password=", "password=a,", "password='", "password is ", "password a=b ", "token token ", "://a:", "://a:@", "://a:b@c", "SQL [select a from t where x = 1]; ", "password is a,status=1 ", ",a:", '\\"'])(
  "비밀 값을 찾는 규칙도 아주 긴 줄에서 금방 끝난다: %j",
  (part) => {
    for (const head of ["", "password=", "password is ", "https://a:"]) {
      const started = performance.now();
      maskLine(head + part.repeat(2_000_000 / part.length));
      expect(performance.now() - started).toBeLessThan(200);
    }
  },
);

test.each(["API Key", "API key", "api  key", "API 키", "Access Key", "액세스 키", "접근 키", "시크릿", "시크릿 키", "Secret Key", "secret key", "비밀 키", "비밀키", "개인 키", "private key", "암호화 키", "패스워드", "비번"])("띄어 쓰거나 한글로 적은 비밀 이름도 알아본다: %s", (name) => {
  for (const value of ["server", "rainbow", "admin1234", "무지개다리"]) {
    for (const sign of [": ", "=", " = "]) expect(maskLine(`요청 실패 ${name}${sign}${value}, status=500`)).toBe(`요청 실패 ${name}${sign}***, status=500`);
  }
});

test.each([
  "ERROR: duplicate key value violates unique constraint",
  "기본 키 누락, 외래 키 오류",
  "비밀번호 무지개다리",
])("비밀이 아닌 키와 문구는 전과 같다: %s", (line) => {
  expect(maskLine(line)).toBe(line);
});

test.each(["access keycloak: abc12", "primary key: abc12", "foreign key: abc12", "Redis key: abc12", "준비번호: abc12", "개인 키워드: abc12", "PIN: abc12"])("비슷하게 생긴 이름은 비밀 이름이 아니다: %s", (line) => {
  // 비밀 값이면 `***`이고, 다른 값이면 글자 수만큼 별이 남는다.
  expect(maskLine(line)).toMatch(/: \*{5}$/);
});

test.each(["api key", "secret ", "private   ", "비밀 키", "api key: ", "access "])("띄어 쓴 이름을 찾아도 아주 긴 줄에서 금방 끝난다: %j", (part) => {
  const started = performance.now();
  maskLine(part.repeat(2_000_000 / part.length));
  expect(performance.now() - started).toBeLessThan(200);
});

const PSQL = 'nested exception is org.postgresql.util.PSQLException: ERROR: column "nick" does not exist';
test.each([
  `PreparedStatementCallback; bad SQL grammar [select id from members where password = ?]; ${PSQL}`,
  `bad SQL grammar [select id, password from members where id = ? and token = ?]; ${PSQL}`,
  `bad SQL grammar [insert into members (id, password) values (?, ?)]; ${PSQL}`,
  "### SQL: update members set token = ? where id = ? ### Cause: org.postgresql.util.PSQLException: ERROR: deadlock detected",
  'SQL [select id from members where token = ?]; ERROR: relation "members" does not exist',
])("SQL의 자리 표시자와 비밀 이름의 컬럼은 값이 아니라 뒤의 원인을 남긴다: %s", (line) => {
  expect(maskLine(line)).toBe(line);
});

test.each([
  ['login failed password="hunter" java.net.ConnectException: Connection refused', "login failed password=*** java.net.ConnectException: Connection refused"],
  ["Connection(password='hunter') failed: timeout", "Connection(password=***) failed: timeout"],
  ["Login failed with password='hunter'. Connection timeout", "Login failed with password=***. Connection timeout"],
  ["password='it's,a=b' failed: timeout", "password=*** failed: timeout"],
  // 값 안의 따옴표에서 끝난 것으로 보지 않는다. 짝이 없는 닫는 따옴표가 뒤에 있으면 거기까지가 값이다.
  ["password='my' server' failed: timeout", "password=*** failed: timeout"],
  ["password='my, server failed: timeout", "password=***"],
  // 따옴표 쌍으로 시작하는 값
  [`password="a"}=server`, "password=***"],
  [`password='a'&오류하늘바다`, "password=***"],
  [`password="" server tail`, "password=***"],
  [`password="a";server, status=500`, "password=***, status=500"],
  [`{password="hunter"}, failed: timeout`, "{password=***}, failed: timeout"],
  [`bad SQL grammar [select id from members where password = 'abc' and id = ?]; ${PSQL}`, `bad SQL grammar [select id from members where password = *** and id = ?]; ${PSQL}`],
])("닫힌 따옴표 뒤의 원인은 남기고 값은 가린다: %s", (line, expected) => {
  expect(maskLine(line)).toBe(expected);
});

test.each([
  ["### SQL: update members set token = server where id = 1", /server/],
  ["### SQL: update members set token = ?server where id = 1", /server/],
  ["### SQL: select a from t where password like 'server'", /server/],
  ["### SQL: select a from t where password in ('server')", /server/],
  ["### SQL: select a from t where id = ? ### Cause: user minsu rejected", /minsu/],
  ["### SQL: update t set token = ? ### Cause: token server", /server/],
  ["password = ? server", /server/],
])("SQL에 적힌 진짜 값과 SQL 밖의 값은 계속 가린다: %s", (line, leaked) => {
  expect(maskLine(line)).not.toMatch(leaked);
});

test.each(["token = ? ", "select password from t; ", "password='a' ", "' ", "'a' b' ", "### ", "### SQL: update t set token = ? "])("원인을 남기는 규칙도 아주 긴 줄에서 금방 끝난다: %j", (part) => {
  for (const head of ["", "password='", "### SQL: update t set token = ? where "]) {
    const started = performance.now();
    maskLine(head + part.repeat(2_000_000 / part.length));
    expect(performance.now() - started).toBeLessThan(200);
  }
});
