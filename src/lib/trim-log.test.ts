import { expect, test } from "vitest";
import { MAX_CHARS, trimLog } from "./trim-log";

const at = Date.parse("2026-01-02T05:05:06Z");
const spring = (level: string, text: string, logger = "c.s.b.SampleService") =>
  `2026-01-02T14:05:06.123+09:00 ${level.padStart(5)} 1 --- [sample-app] [           main] ${logger} : ${text}`;
const frames = (count: number) => Array.from({ length: count }, (_, i) => `\tat com.sample.Service.run${i}(Service.java:${i})`);
const trim = (lines: string[]) => trimLog(lines.map((message) => ({ at, message })));

test("원인이 적힌 WARN과 예외 메시지, Caused by를 원래 줄 번호로 남기고 스택은 센다", () => {
  const noise = Array.from({ length: 40 }, () => spring("INFO", "noise"));
  const { lines, text } = trim([
    spring("INFO", "Running default command line with: [baseAt=SCHEDULED]", "o.s.JobLauncherApplicationRunner"),
    ...noise,
    spring("WARN", "문서 등록 실패: payKey=sample, status=500"),
    "java.lang.IllegalStateException: 응답을 해석하지 못했습니다. doc_no=12",
    ...frames(61),
    spring("ERROR", "Encountered an error executing step aStep in job aJob"),
    ...frames(3),
    "Caused by: java.lang.IllegalArgumentException: 틀림",
    "\t... 17 common frames omitted",
    ...noise,
  ]);
  expect(lines[0]).toEqual({
    n: 1,
    time: "14:05:06",
    level: "INFO",
    logger: "JobLauncherApplicationRunner",
    text: "Running default command line with: [baseAt=SCHEDULED]",
  });
  expect(lines).toContainEqual(expect.objectContaining({ n: 42, level: "WARN", text: "문서 등록 실패: payKey=***, status=500" }));
  expect(lines.map(({ n }) => n)).toEqual(expect.arrayContaining([41, 43, 105, 109]));
  expect(text).toContain("(스택 61줄 생략)\n105 14:05:06 ERROR SampleService: Encountered");
  expect(text).toContain("109 14:05:06 Caused by: java.lang.IllegalArgumentException: 틀림\n(스택 1줄, 다른 줄 25줄 생략)");
  expect(text).not.toMatch(/sample-app|com\.sample/);
});

const BLOCKS: [name: string, lines: string[], leaked: RegExp, marker: string][] = [
  ["Bearer 토큰", ["Authorization: Bearer firstPart", "secretTailAlpha"], /firstPart|secretTail/, "(값 1줄 생략)"],
  ["JWT", ["Caused by: JwtException: eyJhbGciOiJub25lIn0.", "YWJjZGVmZ2hpamts.bXlTaWc"], /eyJ|YWJj/, "(값 1줄 생략)"],
  [
    "PEM",
    ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG/wBAQEFAASCBKcwggSjAgEAAoIBAQC", "abcd", "-----END PRIVATE KEY-----"],
    /MIIE|abcd/,
    "(값 3줄 생략)",
  ],
  ["빈 비밀번호 다음 줄", ["password=", "admin!"], /admin/, "(값 1줄 생략)"],
  ["빈 비밀번호 다음 줄의 공백", ["password:", "", "admin user"], /admin/, "(값 2줄 생략)"],
  ["빈 비밀번호 다음 줄의 한글", ["password=", "하늘바다!"], /하늘/, "(값 1줄 생략)"],
  ["빈 라벨 다음 줄", ["orderNo=", "foo bar"], /foo|bar/, "(값 1줄 생략)"],
  ["JSON 본문", ["responseBody={", ' "names":[', ' "KIM_MIN_SU",', " 234,", " 345", " ]", "}"], /KIM|234|345/, "responseBody=(본문 7줄 생략)"],
  ["라벨 없는 JSON", ["보낸 값", "{", '  "receiver": "x",', "  홍길동", "}"], /홍길동/, "(본문 4줄 생략)"],
  ["앞에 진단이 있는 본문", ['응답 오류 status=500 responseBody={"a":1,', ' "b":"홍길동"}'], /홍길동/, "응답 오류 status=500 responseBody=(본문 2줄 생략)"],
  ["XML 본문", ["requestBody=", "<orders>", "<name>", "홍길동", "</name>", "</orders>"], /홍길동/, "requestBody=(본문 6줄 생략)"],
  ["날짜로 시작하는 본문", ["requestBody=", "2026-01-02 00:00:00,park.Hana,123"], /2026-01-02 00|park|Hana/, "requestBody=(본문 2줄 생략)"],
  ["###이 든 본문", ["responseBody=", "### PAYLOAD", "李小龍", "END"], /李|PAYLOAD/, "responseBody=(본문 4줄 생략)"],
  ["PEM 끝 표시가 든 본문", ["requestBody=", "a", "-----END X-----", "park.Hana"], /park|Hana/, "requestBody=(본문 4줄 생략)"],
  ["날짜와 예외 이름이 든 JSON", ["responseBody={", "2026-01-01 00:00 홍길동", "AliceException", "minsu_user", "}"], /홍길동|Alice|minsu/, "(본문 5줄 생략)"],
  ["첫 줄 뒤쪽에서 시작한 본문", [`${"가 ".repeat(2_000)}responseBody={`, ' "a":"홍길동", 김가나', "}"], /홍길동|김가나/, "(본문 3줄 생략)"],
  ["URL 인코딩 본문", ["sent name%3Dhong%26a%3Db", "%26phone%3D01012345678 hong"], /hong|0101/, "(본문 2줄 생략)"],
  [
    "SQL",
    ["### SQL: select customer from orders", " WHERE customer_id IN (12,34,56)", "   and name = 홍길동"],
    /12,34|홍길동/,
    "(SQL 2줄 생략)",
  ],
  ["여러 줄로 찍은 SQL", ["Hibernate:", "    select", "        a.id", "    where a.name = '홍길동'"], /홍길동/, "(SQL 3줄 생략)"],
  ["MyBatis 파라미터", ["==> Parameters: 홍길동(String), 첫 줄", "둘째 줄 김가나(String)"], /홍길동|김가나|둘째/, "(값 1줄 생략)"],
  ["라벨 다음 줄의 값", ["receiver:", "  김가나 010"], /김가나|010/, "(값 1줄 생략)"],
  ["여러 줄 메시지", ['java.lang.IllegalStateException: message="홍길동', "김가나 010", '이영희"'], /홍길동|김가나|이영희/, "(값 2줄 생략)"],
];
const AFTER = "Caused by: java.lang.IllegalStateException: 틀림";
test.each(BLOCKS)("줄을 나눠 찍은 값은 통째로 뺀다: %s", (_, block, leaked, marker) => {
  const [first, ...rest] = block;
  // 한 이벤트에 모두 담겨도, 줄마다 이벤트가 나뉘어도, 첫 줄이 Spring 형식이어도, 뒤에 오는 것이 새 기록이어도 같다.
  for (const after of [AFTER, spring("ERROR", "틀림")]) {
    const whole = [spring("ERROR", "실패"), ...block, after];
    for (const { text } of [trim(whole), trimLog([{ at, message: whole.join("\n") }]), trim([spring("ERROR", first), ...rest, after])]) {
      expect(text.replace(/^\d+ \d\d:\d\d:\d\d/gm, "")).not.toMatch(leaked);
      expect(text.replaceAll(" …(뒷부분 생략)", "")).toContain(marker);
      expect(text).toContain("틀림");
    }
  }
});

test.each([
  ["닫힌 JSON", ["requestBody={", ' "abc":123', "}"]],
  ["중괄호가 든 글", ["requestBody={", ' "abc":"}{ [",', ' "b": [1]', "}"]],
  ["닫힌 XML", ["requestBody=<a>", "<b>1</b>", "</a>"]],
  ["한 줄 본문", ['responseBody={"a":1}']],
  ["한 줄 글", ["memo=ok"]],
  ["빈 비밀번호", ["password=", "admin!"]],
  ["닫힌 따옴표", ['message="가', '나"']],
  ["SQL", ["### SQL: select a from t", " where b = 1"]],
])("끝난 값 뒤의 진짜 오류는 남긴다: %s", (_, block) => {
  const errors = ["ERROR: permission denied for table orders", 'ERROR: column "zip2" does not exist', "HTTP 500"];
  const { text } = trim([spring("ERROR", "실패"), ...block, ...errors]);
  for (const error of errors) expect(text).toContain(error);
});

const CAUSES: [name: string, lines: string[], kept: string[]][] = [
  [
    "파라미터 누락",
    [
      "Caused by: org.springframework.batch.core.job.parameters.InvalidJobParametersException: 전체 복사는 requestId와 dryRun=N을 같이 넣어야 합니다. requestId=771, dryRun=null",
    ],
    ["InvalidJobParametersException: 전체 복사는 requestId와 dryRun=N을 같이 넣어야 합니다. requestId=***, dryRun=null"],
  ],
  [
    "컬럼 없음",
    [
      '### Error updating database.  Cause: org.postgresql.util.PSQLException: ERROR: column "shade_type2" of relation "color_sample" does not exist',
      "### SQL: insert into color_sample as s (shade_no, shade_type2) values (?, ?)",
      " on conflict (shade_no) do update set shade_type2 = '비밀'",
      '### Cause: org.postgresql.util.PSQLException: ERROR: column "shade_type2" of relation "color_sample" does not exist',
    ],
    ['Cause: org.postgresql.util.PSQLException: ERROR: column "shade_type2" of relation "color_sample" does not exist', "### SQL: insert into color_sample as s (shade_no, shade_type2) values (?, ?)"],
  ],
  [
    "권한 없음",
    [
      "a.b.AccessDeniedException: User: arn:aws:sts::123456789012:assumed-role/sample/abc is not authorized to perform: s3:GetObject on resource: arn:aws:ecs:r:123456789012:task/c/t because no identity-based policy allows the s3:GetObject action",
      "ERROR: permission denied for table orders",
    ],
    ["is not authorized to perform: s3:GetObject on resource: ********************…(35자) because no identity-based policy allows", "ERROR: permission denied for table orders"],
  ],
  [
    "외부 API 500",
    [
      spring("WARN", "문서 등록 실패: payKey=sample_abc, amount=35000, status=500, code=REQUEST_FAILED_ON_SERVER, message=조금 뒤에 다시 시도해 주십시오."),
      "java.lang.IllegalStateException: 등록 요청이 끝났는지 모릅니다(저장됐는지 불분명함). doc_no=2026123, code=UNKNOWN, message=HTTP_500 내부",
      '외부 창고 API 응답 500: {"Message":"Something went wrong"}',
    ],
    ["문서 등록 실패: payKey=***, amount=*****, status=500, code=REQUEST_FAILED_ON_SERVER", "등록 요청이 끝났는지 모릅니다(저장됐는지 불분명함). doc_no=*******, code=UNKNOWN, message=HTTP_500", "외부 창고 API 응답 500: ********************…(34자)"],
  ],
];
test.each(CAUSES)("가린 뒤에도 원인을 읽을 수 있다: %s", (_, block, kept) => {
  const { text } = trim([spring("ERROR", "Encountered an error executing step aStep in job aJob"), ...block]);
  for (const part of kept) expect(text).toContain(part);
  expect(text).not.toMatch(/771|비밀'|1234567|sample_abc|35000|2026123|Something/);
});

test("자바의 제네릭은 본문의 태그가 아니다", () => {
  expect(trim([spring("ERROR", "List<String> 변환 실패"), "다음 줄 설명"]).text).toMatch(/List<String> 변환 실패\n.*다음 줄 설명/);
});

test("본문이 닫힌 줄의 뒤에 붙은 오류도 남긴다", () => {
  const { text } = trim([spring("ERROR", "requestBody={"), ' "a":"홍길동"', "} ERROR: permission denied for table orders"]);
  expect(text).toContain("(본문 3줄 생략)");
  expect(text).toContain("ERROR: permission denied for table orders");
  expect(text).not.toContain("홍길동");
});

test("Spring Boot가 시작에 실패한 이유는 라벨 다음 줄이어도 남긴다", () => {
  const { text } = trim([spring("ERROR", ""), "APPLICATION FAILED TO START", "Description:", "", "Parameter 0 of constructor required a bean that could not be found."]);
  expect(text).toContain("Parameter 0 of constructor required a bean that could not be found.");
});

test("시작 줄이 뽑히지 않아도 이어지는 줄은 나가지 않는다", () => {
  const { text } = trim([
    spring("INFO", "responseBody={"),
    ...Array.from({ length: 30 }, () => ' "KIM_MIN_SU",'),
    spring("ERROR", "실패"),
  ]);
  expect(text).not.toContain("KIM");
});

test("로거 자리의 글도 가리고, 등급은 정해진 것만 받는다", () => {
  const { lines, text } = trim([
    "2026-01-01T00:00:00 ERROR 1 --- [app] [main] x.token=sharedSecret : broken",
    `2026-01-01T00:00:00 ${"A".repeat(25_000)} 1 --- [x] [y] Test : failed`,
    "2026-01-01T00:00:00 ERROR 1 --- [app] [main] x.AKIA0000000000000000 : broken",
    "2026-01-01T00:00:00 ERROR 1 --- [app] [main] x.KimMinSu : broken",
    "2026-01-01T00:00:00 KIMMINSU 1 --- [x] [y] Test : failed",
  ]);
  expect(text).not.toMatch(/sharedSecret|KIMMINSU|AAAA|AKIA|KimMinSu/);
  expect(lines.map(({ level }) => level)).toEqual(["ERROR", undefined, "ERROR", "ERROR", undefined]);
  expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
});

test("한도는 15,000자이고, 아무리 길어도 처음과 마지막 오류, Caused by, 끝줄을 남긴다", () => {
  expect(MAX_CHARS).toBe(15_000);
  const { lines, text } = trim([
    ...Array.from({ length: 3_000 }, () => spring("WARN", `지나침 ${"가".repeat(80)}`)),
    `Caused by: org.sample.SampleException: ${"긴 글 ".repeat(10_000)}끝`,
    ...Array.from({ length: 3_000 }, () => spring("ERROR", "실패")),
    spring("INFO", "Shutdown completed."),
  ]);
  expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
  expect(text.length).toBeGreaterThan(MAX_CHARS * 0.8);
  expect(lines.map(({ n }) => n)).toEqual(expect.arrayContaining([1, 3001, 6001, 6002]));
  expect(text).toMatch(/다른 줄 [\d,]+줄 생략/);
});

test("긴 줄이 많아도 서버를 오래 붙잡지 않는다", () => {
  const started = performance.now();
  trim(Array.from({ length: 200 }, () => spring("ERROR", "a-".repeat(50_000))));
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("한 이벤트에 여러 줄이 있거나 형식이 달라도 읽고, 제어 문자는 뺀다", () => {
  const { lines } = trim(["\u001b[31m첫 줄\u0000\u001b[0m\nException in thread main java.lang.OutOfMemoryError: heap\n", "2026-01-02 ERROR 실패"]);
  expect(lines.map(({ n, level, text }) => [n, level, text])).toEqual([
    [1, undefined, "첫 줄"],
    [2, undefined, "Exception in thread main java.lang.OutOfMemoryError: heap"],
    [3, "ERROR", "2026-01-02 ERROR 실패"],
  ]);
  expect(trim([]).lines).toEqual([]);
});

test("여러 줄에 걸친 Failing row는 닫는 괄호가 나오는 줄까지 뺀다", () => {
  const { text } = trim([
    "ERROR: null value in column\n  Detail: Failing row contains (1, 문 앞에 두세요\n홍길동 부재 시\n경비실에 맡겨 주세요, null).\n다음 줄",
  ]);
  expect(text).not.toMatch(/홍길동|경비실/);
  expect(text).toContain("(값 2줄 생략)");
  expect(text).toContain("다음 줄");
});

test.each([
  ["NUL", "password\u0000=\n하늘바다비밀"],
  ["C1 제어 문자", "password\u0085=\n하늘바다비밀"],
  ["폭이 없는 글자", "password\u200b=\n하늘바다비밀"],
  ["전각 글자", "ｐａｓｓｗｏｒｄ＝\n하늘바다비밀"],
  ["값 뒤의 제어 문자", "password=\u0007\n하늘바다비밀"],
])("보이지 않거나 모양이 다른 글자로 비밀 라벨을 숨기지 못한다: %s", (_, message) => {
  const { text } = trim([message]);
  expect(text).not.toContain("하늘");
  expect(text).toContain("(값 1줄 생략)");
});

const FAKES = ["Caused by: fake", "2026-01-02 INFO memo line", spring("INFO", "memo"), "ERROR: fake", "a.b.FakeException: x", "\tat com.sample.A.run(A.java:1)", "### Error x"];
test.each(FAKES)("값 안에 로그처럼 생긴 줄이 있어도 닫히는 곳까지 뺀다: %s", (fake) => {
  for (const block of [
    ["ERROR: null value", "  Detail: Failing row contains (1, 메모 첫줄", fake, "현관 비밀번호 문앞 배송요청, null)."],
    ["ERROR: null value", "  Detail: Failing row contains (1, 메모 첫줄 (문앞)", fake, "현관 배송요청 (뒷문)", "현관 배송요청, null).; nested exception is X"],
    ["requestBody={", ' "memo":"첫줄', fake, "고객 배송메모 문앞 현관", "}"],
    ["requestBody=", "{", fake, "고객 배송메모 문앞 현관", "}"],
    ["requestBody=<order>", "<memo>", fake, "고객 배송메모 문앞 현관", "</memo>", "</order>"],
    ['requestBody=<?xml version="1.0"?>', "<order>", fake, "고객 배송메모 문앞 현관", "</order>"],
    ["-----BEGIN PRIVATE KEY-----", fake, "현관", "-----END PRIVATE KEY-----"],
  ]) {
    const { text } = trim([spring("ERROR", "실패"), ...block, AFTER, "ERROR: permission denied for table orders"]);
    expect(text).not.toMatch(/현관|배송/);
    expect(text).toContain(AFTER);
    expect(text).toContain("ERROR: permission denied for table orders");
  }
});

test("끝내 닫히지 않는 본문은 진짜 기록이 나오면 끝난 것으로 본다", () => {
  for (const open of ['requestBody={"a":1,', "requestBody=<a>", "-----BEGIN PRIVATE KEY-----", "Failing row contains (1, 가"]) {
    const { text } = trim([spring("ERROR", open), spring("ERROR", 'responseBody={"b":2}'), AFTER, ...frames(3), spring("ERROR", "Batch entry 203 was aborted")]);
    expect(text).toContain(AFTER);
    expect(text).toContain("Batch entry 203 was aborted");
  }
});

test.each(["{", "requestBody={", "<a>", '<?xml version="1.0"?>', "<a></b>", "<a", "</a><a>", "<a></a>", "-----BEGIN X-----", "Failing row contains (1", "password=", "[ }"])("닫히지 않는 값이 줄마다 있어도 금방 끝난다: %s", (part) => {
  const lines = Array.from({ length: 20_000 }, () => spring("ERROR", part));
  const started = performance.now();
  trim(lines);
  expect(performance.now() - started).toBeLessThan(2_000);
});

test("시각이 없거나 이상한 이벤트가 있어도 던지지 않고 시각만 비운다", () => {
  for (const time of [undefined, null, NaN, Infinity, 9e15] as number[]) {
    const { lines, text } = trimLog([{ at: time, message: "ERROR: permission denied for table orders" }, { at, message: "Caused by: java.lang.IllegalStateException: 틀림" }]);
    expect(lines.map(({ time }) => time)).toEqual(["--:--:--", "14:05:06"]);
    expect(text).toContain("1 --:--:-- ERROR: permission denied for table orders");
  }
});

test.each(["Secret Key", "API 키", "시크릿", "패스워드"])("띄어 쓰거나 한글로 적은 비밀 이름 뒤에서 나뉜 값도 뺀다: %s", (name) => {
  for (const block of [[`${name}:`, "rainbow", "server"], [`${name}: rainbow`, "server"]]) expect(trim(block).text).not.toMatch(/rainbow|server/);
});

test.each(["(1, kim)", "(1, kim (a))", "(1, kim).", "(1, kim) in table t", "(1, kim); SQL state 23502"])("한 줄 안에서 닫힌 Failing row 뒤의 오류는 남긴다: %s", (row) => {
  const errors = ["ERROR: permission denied for table orders", AFTER];
  const { text } = trim(["ERROR: null value in column", `  Detail: Failing row contains ${row}`, ...errors, "응답을 해석하지 못했습니다(등록됐는지 불분명함)."]);
  for (const error of errors) expect(text).toContain(error);
  expect(text).not.toContain("kim");
});

test.each(["(1, 메모 첫줄", "(1, 메모 (문앞)", "(1, 메모 :) 첫줄, 둘째", "(1, 메모 (앞) 첫줄"])("여러 줄로 이어지는 행 안의 가짜 오류는 계속 뺀다: %s", (row) => {
  const { text } = trim(["ERROR: null value in column", `  Detail: Failing row contains ${row}`, "Caused by: fake", "현관 배송요청, null).", AFTER]);
  expect(text).not.toMatch(/현관|fake/);
  expect(text).toContain(AFTER);
});

const LOST = [spring("ERROR", "Connection is not available, request timed out after 30000ms"), "java.sql.SQLTransientConnectionException: pool is empty", ...frames(2)];
const keepsLost = (text: string) => {
  expect(text).toContain("Connection is not available");
  expect(text).toContain("java.sql.SQLTransientConnectionException: pool is empty");
};
const log = (lines: string[]) => [spring("INFO", lines[0]), ...lines.slice(1)];

test.each([
  ["여러 줄", ["응답: <response>", "<item>홍길동</item>", "<item>현관</it"], ["응답: <response>", "<item>1</item>", "</response>"]],
  ["한 줄", ["응답: <response><item>현관</it"], ["응답: <response><item>1</item></response>"]],
  ["이름공간", ["응답: <soap:Envelope>", "<soap:Body>현관"], ["응답: <soap:Envelope>", "<soap:Body/>", "</soap:Envelope>"]],
  ["XML 선언", ['응답: <?xml version="1.0"?>', "<response>", "<item>현관</it"], ['응답: <?xml version="1.0"?>', "<response>", "</response>"]],
  ["XML 선언만 남음", ["responseBody=<?xml version='1.0'?>"], ["responseBody=<response>", "</response>"]],
  ["라벨 다음 줄", ["responseBody=", "<response>", "<item>현관</it"], ["responseBody=", "<response>", "</response>"]],
  ["루트의 속성에서 잘림", ["responseBody=<response id='현관"], ["responseBody=<response id='1'>", "</response>"]],
  ["속성이 여러 줄", ["응답: <response>", '<item memo="현관'], ["responseBody=<response", ' id="1"', ">", "</response>"]],
  ["스스로 닫은 루트", ["responseBody=<response/>"], ["응답: <response>", "</response>"]],
  ["뿌리가 다른 XML", ["응답: <order>", "<memo>현관"], ["응답: <orders>", "<order>", "</order>", "</orders>"]],
])("잘린 XML 뒤에 같은 태그가 또 나와도 그 사이의 오류를 남긴다: %s", (_, cut, whole) => {
  const { text } = trim([...log(cut), ...LOST, ...log(whole), ...log(cut), ...LOST, ...log(whole), AFTER]);
  keepsLost(text);
  expect(text.match(/Connection is not available/g)).toHaveLength(2);
  expect(text).not.toMatch(/홍길동|현관/);
  expect(text).toContain(AFTER);
});

test.each(["<?xml version='1.0'?>", "<response/>"])("XML 선언만 남기고 잘린 본문은 다음 응답에서 이름을 찾지 않는다: %s", (next) => {
  keepsLost(trim([spring("INFO", "responseBody=<?xml version='1.0'?>"), ...LOST, spring("INFO", `responseBody=${next}`), "</response>"]).text);
});

test.each(FAKES)("본문 안에 태그처럼 생긴 글이 있어도 닫히는 곳까지 빼고, 그 뒤의 오류는 남긴다: %s", (fake) => {
  for (const inner of [
    ["<order@example.com>", "<order(1)>", "<order한글>", "<orders>", "<order-item>"],
    ["<?example text='<order>'?>"],
    ["<!--", "<order>", "-->"],
    ["<![CDATA[", "<order>", "]]>"],
    ["<memo>문의: <order</memo>", "<item url='/a<b"],
  ]) {
    for (const label of [["requestBody=<order>"], ["requestBody=", "<order>"], ["requestBody=<?xml version='1.0'?>", "<order>"]]) {
      // 앞에서 잘린 태그가 뒤의 본문을 바꾸지 않는다.
      for (const before of [[], [spring("INFO", "responseBody=<order id='"), ...LOST], [spring("INFO", "check failed: count<order")]]) {
        const { text } = trim([...before, ...log(label), ...inner, fake, "고객 배송메모 문앞 현관", "</order>", "ERROR: permission denied for table orders", "HTTP 500 Internal Server Error", AFTER]);
        expect(text).not.toMatch(/현관|배송/);
        for (const error of ["ERROR: permission denied for table orders", "HTTP 500 Internal Server Error", AFTER]) expect(text).toContain(error);
        // 본문 안에 로그 기록처럼 생긴 줄이 있으면 앞의 잘린 본문이 여기까지 이어진 것으로 본다.
        if (before.length > 1 && !/^(?:\d{4}-|###)/.test(fake)) keepsLost(text);
      }
    }
  }
});

test.each(["ERROR: permission denied for table orders", "HTTP 500 Internal Server Error", 'Exception in thread "main" x.y.Z: heap'])("닫히는 곳을 모르는 본문은 오류 문구로 시작하는 줄에서 끝난다: %s", (error) => {
  for (const open of [["responseBody=<response><item>현관"], ["responseBody=", "<response>", "현관"], ['responseBody={"memo":"현관",'], ["responseBody=", "{", '"memo":"현관"']]) {
    const { text } = trim([...log(open), "<message>ERROR: 배송", error, spring("INFO", "responseBody=<response>"), "</response>"]);
    expect(text).toContain(error.slice(0, 20));
    expect(text).not.toMatch(/현관|배송/);
  }
  // 정상 본문의 가운데에 있는 `<a/>`는 잘린 것이 아니다.
  expect(trim([spring("INFO", "응답: <order"), ' id="1">', "<item no='1'/>", error, "현관", "</order>", AFTER]).text).not.toMatch(/현관/);
  // 닫히는 곳을 알면 본문의 글이다.
  for (const [open, close] of [["<response>", "</response>"], ["{", "}"]]) expect(trim([spring("INFO", `responseBody=${open}`), error, "현관", close, AFTER]).text).toMatch(/^1 .*\(본문 4줄 생략\)\n5 /);
});
