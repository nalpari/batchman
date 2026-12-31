import { isLogWord } from "./log-words";

/**
 * 배치 로그 한 줄에서 안전하다고 아는 것만 남긴다. 남기는 것은 정해진 문구, 클래스·잡·단계 이름, 테이블·컬럼 이름,
 * 상태와 종료 코드, 소스 줄 번호, 건수와 걸린 시간이다. 값은 글자마다 `*`로 바꿔 길이와 구분 기호만 남긴다. 비밀 값은 길이도 남기지 않고 `***`로 적는다.
 * 이름표(`키=값`, `라벨: 값`)가 붙은 자리를 먼저 정한다. 그 안의 값은 클래스나 잡 이름처럼 보여도 남기지 않는다.
 * 여러 줄에 걸친 값은 `trim-log.ts`가 먼저 뺀다. 규칙은 okf/development/ai-analysis.md에 적는다.
 */

/** 이보다 긴 줄은 앞만 본다. 정규식이 읽는 길이를 묶어 긴 줄이 서버를 붙잡지 못하게 한다. */
export const MAX_LINE = 1_500;
/** 비밀 값을 대신하는 글. 길이와 모양도 알리지 않는다. */
const SECRET_MARK = "***";
/** 이보다 긴 값은 별을 줄이고 글자 수를 적는다. */
const MAX_STARS = 20;
/** 잘린 줄의 끝. 여기까지 이어진 값은 뒤에 더 있었다. */
const CUT = "\uf8ff";

const graphemes = new Intl.Segmenter("ko", { granularity: "grapheme" });
/** 글자와 숫자를 하나씩 `*`로 바꾸고 구분 기호와 공백은 남긴다. 그림 문자도 내용이라 바꾼다. */
export function stars(value: string) {
  const open = value.endsWith(CUT);
  const letters = Array.from(graphemes.segment(open ? value.slice(0, -1) : value), ({ segment }) => segment);
  if (open || letters.length > MAX_STARS) {
    return `${"*".repeat(MAX_STARS)}…(${letters.length.toLocaleString("ko-KR")}자${open ? " 이상" : ""})`;
  }
  return letters.map((letter) => (/^[\s\p{P}\p{Sm}\p{Sc}]$/u.test(letter) ? letter : "*")).join("");
}

const PHONE = String.raw`(?<![\w.:-])(?:\+82[\s.·-]{0,2}\(?0?\d{1,2}|\(?0\d{1,2})[\s().·-]{0,3}\d{3,4}[\s().·-]{0,3}\d{4}(?!\d)`;
/** 전화번호는 `010`, 지역번호, 국가번호까지만 남긴다. */
const phone = (value: string) => {
  const head = value.match(/^(?:\+82|\(?(?:02|0\d\d)\)?)/)?.[0] ?? "";
  return head + stars(value.slice(head.length));
};

/** 띄어 쓰거나 한글로 적은 비밀의 이름. "중복 키", "cache key", "access keycloak", "개인 키워드"는 아니다. */
const SPACED =
  "(?:api|access|private|secret|payment|client|encryption|signing|master)\\s{1,3}(?:keys?(?![a-z])|키(?!워드|보드|오스크|패드))|(?:api|(?:액|엑)세스|접근|시크릿|비밀|개인|암호화|서명)\\s?키(?!워드|보드|오스크|패드)|시크릿|패스워드|비번(?!호)";
/** 기호 없이 값이 이어질 때 보는 이름. 여기에 `SPACED`를 넣으면 "Access Key Id you provided" 같은 문구가 가려진다. */
const PLAIN_SECRET =
  "pass(?:word|wd|phrase)?|pwd|secret(?:[_.-]?key)?|token|credentials?|authorization|cookie|session[_.-]?id|signature|(?:api|access|private|payment|pay|client)[_.-]?(?:key|secret)|비밀번호|암호|토큰|인증\\s?(?:키|번호)|결제\\s?키|서명";
/** 비밀 값의 이름. `source.ts`와 `trim-log.ts`도 쓴다. */
export const SECRET = `${SPACED}|${PLAIN_SECRET}`;
/** 비밀 라벨 뒤에 와도 되는 낱말. "token expired"처럼 정해진 문구다. */
const SECRET_WORD =
  /^(?:is|was|has|not|no|expired?|invalid|missing|mismatch(?:ed)?|required|must|cannot|does|did|failed|failure|error|type|validation|encoder|manager|provider|and|or|for|from|in|at|of|to|store|null)$/i;

type Kind = "이름" | "전화" | "이메일" | "주소" | "금액" | "날짜" | "서버 주소" | "URL" | "글" | "식별자";
/** 라벨의 마지막 낱말로 값의 종류를 정한다. 앞에 적은 것이 먼저다. */
const KINDS: [Kind, RegExp][] = [
  ["전화", /^(?:phone|mobile|tel|cell|fax|hp)$|(?:전화|휴대폰|휴대전화|연락처|전화번호|휴대폰번호)$/],
  ["이메일", /^e?mail$|(?:이메일|메일)$/],
  ["주소", /^(?:addr|address|zip|zipcode|postal|street|city)$|(?:주소|배송지|우편번호)$/],
  ["금액", /^(?:amount|amt|price|fee|cost|balance|total)$|(?:금액|가격|단가|요금|합계|총액|원금|잔액|수수료)$/],
  ["날짜", /^(?:birth|birthday|birthdate|dob)$|(?:생년월일|생일)$/],
  ["서버 주소", /^(?:host|hostname|server|ip|port|domain)$|(?:서버|호스트|도메인)$/],
  ["URL", /^(?:url|uri|endpoint|href|link)$/],
  ["글", /^(?:memo|message|msg|reason|detail|description|desc|comment|note|title|content|text|remark)$|(?:메시지|사유|비고|메모|내용|상세|요청사항|제목)$/],
  ["식별자", /^(?:ids?|no|num|number|seq|key|card|order|orders|claim|refund|payment|account|serial|code)$|(?:번호|식별자|아이디|키|주문|클레임|반품|환불|결제|거래|승인|송장|운송장|카드|계좌|전표|쿠폰|상품|대상)$/i],
  ["이름", /^(?:name|user|username|member|customer|buyer|receiver|recipient|sender|owner|author|nick|nickname)$|(?:이름|성명|성함|사람|이|분|자|인|주|고객|회원|고객명|회원명|주문자명|수령인명|예금주명)$/],
];
/** `:` 앞의 한글이 이렇게 끝나면 라벨이 아니라 문구다. */
const EVENT = /(?:실패|오류|에러|예외|경고|원인|이유|결과|시작|종료|완료|성공|안내|알림|불가|거부|초과|중단|누락|중복|취소|상태|단계|잡|배치|작업|응답|요청|기본값|[다요음함됨])$/;

const CODE_KEY =
  /^(?:(?:http|response|result|err|error|exit|stop|종료|상태|응답|오류)?[_\s]?(?:status|code|코드)|status[_]?code|error_?type|sql_?state|state|상태|status)$/i;
const CODE = /^(?:-?\d{1,5}|HTTP_\d{3}|(?=[A-Z]*\d)[0-9A-Z]{5})$/;
const JOB_KEY = /^(?:job|step|schedule|batch|flow|bean|class|tasklet)[_]?names?$|^(?:job|step|잡|단계|배치)$/i;
/** `startedAt`, `end_time`처럼 때를 나타내는 이름. 생일은 `birthTime`이어도 아니다. */
const TIME_KEY = /^(?!birth)(?:\w*(?:[a-z]At|_at|Time|_time|timestamp)|value|time|date)$/;
/** 이름의 마지막 낱말. `admin`처럼 글자만 같은 것은 아니다. */
const COUNT_KEY =
  /^(?:count|cnt|size|active|idle|waiting|attempts?|retry|retries|timeout|elapsed|duration|limit|offset|page|chunk|read|write|commit|rollback|skip|filter|length|max|min|ms|millis|seconds)$|(?:건수|횟수|개수|길이|시간)$/i;

const DATE_TIME = String.raw`20\d\d-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:[.,]\d{1,9})?)?(?:Z|[+-]\d\d:?\d\d)?)?(?![\d-])`;
const IS_TIME = new RegExp(`^${DATE_TIME}`);
const JOB_NAME = /^[A-Za-z]\w{0,80}(?:Job|Step|Tasklet|Flow)(?:-[a-z]{1,20})?$/;
const IDENTIFIER = /^[A-Za-z_][\w$]{0,62}(?:\.[A-Za-z_][\w$]{0,62}){0,2}$/;
/** 라이브러리와 회사 코드의 패키지. 사람 이름을 점으로 이은 것과 구분한다. */
const PACKAGE = String.raw`(?:(?:java|javax|jakarta|org|com|net|io|kr|co|kotlin|scala|sun|jdk|software|ch|lombok|reactor)\.|(?:[a-z]\.)+)(?:[a-z_]\w*\.)*`;
const CLASS = new RegExp(`^(?:class |interface )?${PACKAGE}[A-Z][\\w$]*`);

const ITEM = String.raw`[\w."]+(?:\([^()]*\))?(?:\s+as\s+\w+)?`;
const SELECT = String.raw`select\s+(?:distinct\s+)?(?:\*|${ITEM}(?:\s*,\s*${ITEM})*)\s+from\s+[\w."]+`;
/** "Failed to select member … from cache" 같은 문장은 SQL이 아니다. 모양이 분명할 때만 SQL로 본다. */
const SQL = new RegExp(
  [
    String.raw`###\s*SQL:\s*|(?:Hibernate|Preparing):\s*|\bSQL(?:\s+grammar)?\s*\[(?=\s*(?:select|insert|update|delete|with|merge|call)\b)`,
    String.raw`\binsert\s+into\s+[\w."]+\s*(?:as\s+\w+\s*)?(?:\(|values\b|select\b)`,
    String.raw`\bupdate\s+[\w."]+\s+(?:(?:as\s+)?\w+\s+)?set\s+[\w."]+\s*=`,
    String.raw`\bdelete\s+from\s+[\w."]+(?:\s+where\b|\s*$)`,
    String.raw`\b${SELECT}(?:\s+(?:as\s+)?\w{1,20})?\s+(?:where|join|left|right|inner|order|group|limit|for)\b`,
    String.raw`^\s*${SELECT}\s*$|^\s*(?:with\s+\w+\s+as\s*\(|merge\s+into\s|values\s*\()`,
  ].join("|"),
  "i",
);
const SQL_VALUE = /^(?:null|true|false|current_\w+|now|default|select|any|all|exists|case|not|excluded)$/i;
/** 값 바로 뒤에 와도 SQL이 이어지는 낱말. 다른 낱말이 오면 SQL이 끝나고 보통 글이 시작된 것이다. */
const SQL_NEXT =
  /^(?:and|or|not|in|is|like|ilike|between|on|using|where|from|as|set|values|returning|order|group|by|having|limit|offset|union|all|select|join|left|right|inner|outer|full|cross|when|then|else|end|asc|desc|nulls|for|update|do|with|over|fetch|next|rows|only|escape|collate)$/i;

/** `from`부터 SQL이 시작하는 자리. 줄의 처음은 언제나 글 전체의 처음이다. */
export function findSql(text: string, from = 0) {
  const pattern = new RegExp(SQL, "gi");
  pattern.lastIndex = from;
  return pattern.exec(text)?.index ?? -1;
}

/** SQL의 자리 표시자. 비밀 값이 아니다. */
const PLACEHOLDER = String.raw`\?(?=$|[\s,;)\]])`;
/** SQL에서 컬럼 이름 바로 뒤에 오는 말. 값이 올 수 있는 `like`나 `in`은 넣지 않는다. */
const SQL_AFTER_COLUMN = /^(?:from|and|or|where|order|group|asc|desc|is|as|limit)$/i;
/** SQL인 자리와 아닌 자리를 나눠 바꾼다. */
function splitSql(text: string, change: (part: string, sql: boolean) => string) {
  const same = (part: string) => part;
  let out = "";
  let from = 0;
  for (let sql; (sql = findSql(text, from)) >= 0; ) {
    const end = sql + maskSql(text.slice(sql), { put: same, hide: same, hidePhone: same })[1];
    out += change(text.slice(from, sql), false) + change(text.slice(sql, end), true);
    from = end;
  }
  return out + change(text.slice(from), false);
}

/** 눈에 보이지 않거나 모양만 다른 글자를 없앤다. `trim-log.ts`도 라벨을 찾기 전에 쓴다. 두 곳이 같은 글을 봐야 한다. */
export const plainText = (text: string) =>
  text
    .replace(/[\ue000-\uf8ff]/g, "")
    .normalize("NFC")
    // 전각 글자처럼 한 글자로 바뀌는 것만 바꾼다. `…`→`...`처럼 늘어나는 글자는 두어 가린 글자 수가 원래와 같게 한다.
    .replace(/[^\x00-\x7f가-힣]/gu, (letter) => (letter.normalize("NFKC").length === 1 ? letter.normalize("NFKC") : letter))
    .replace(/\p{Cf}/gu, "");

/** 앞에 무엇의 이름인지 적힌 식별자. 테이블과 컬럼은 어떤 이름이든 남기고, 나머지는 아는 낱말로 된 것만 남긴다. */
const NAMED =
  /\b(?:(columns?|relation|table|constraint|for key)|schema|function|sequence|index|type|bean|field|property|class|parameter)(\s+(?:named\s+|with name\s+)?)(["'`[]?)([A-Za-z_][\w$.]*)(["'`\]]?)/gi;
const FIXED_QUOTE = /^(?:field list|where clause|order clause|on clause|group statement|debug)$/;

const COMMON = /^(?:정보|번호|이름|데이터|조회|확인|등급|상태|목록|연락처|주소|계정|인증|권한|누락|중복|불일치|처리|등록|삭제|수정|변경|없|미|별|수|조건|전체|모두|테이블|주문|결제|환불|배송|고객|회원)/;
const SURNAME =
  "[김이박최정강조윤장임한오서신권황안송전홍유고문양손배백허남심노하곽성차주우구민류나진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용]";
const PERSON =
  "(?:고객|회원|주문자|수령인|수취인|예금주|담당자|신청자|작성자|구매자|수령자|사용자|작업자|실행자|처리자|요청자|등록자|승인자|판매자|입금자)(?:명|\\s?이름|\\s?성함)?|성명|성함|이름|받는\\s?(?:분|사람|이)|보내는\\s?(?:분|사람|이)";
const PARTICLE = "(?:은|는|이|가|을|를|의)?";
/** 시·도로 시작하거나 구·군·시 뒤에 길 이름이 오면 주소로 본다. */
const REGION = "(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청?[남북]도?|전라?[남북]도?|경상?[남북]도?|제주)(?:특별자치)?(?:특별시|광역시|시|도)?";
const ADDRESS = new RegExp(
  String.raw`(?<![가-힣])(?:${REGION}\s+)?(?:[가-힣]{1,6}(?:시|군|구)\s+){1,2}[가-힣\d]{1,12}(?:로|길|동|읍|면|가|리)(?![가-힣])(?:\s?\d+(?:-\d+)?(?:길|번지|층|호|동)?)*|(?<![가-힣])${REGION}\s+[가-힣]{1,6}(?:시|군|구)(?![가-힣])`,
  "g",
);

const NUMBER_BEFORE =
  /(?:status|state|HTTP|code|exit|line|row|varying|char|numeric|decimal|length|index|column|position|attempt|step|entry|parameter|limit of|응답|size|count|상태|코드|줄|행|열|Java|PostgreSQL|SQL|version)\s*[:=(\[]*\s*$/i;
/** 단위 뒤에는 조사만 올 수 있다. "주문"의 "주"나 "건수"의 "건"은 단위가 아니다. */
const NUMBER_AFTER =
  /^\s?(?:(?:건|개|회|명|종|곳|줄|행|자|초|분|시간|일|주|개월|년)(?=$|[^가-힣]|(?:은|는|이|가|을|를|의|도|만|씩|째|까지|간|동안|에|로|으로|중|당|이상|이하|미만|초과|전|후|뒤|입니다|였|이었))|%|ms\b|s\b|sec|millis|minutes?\b|hours?\b|times?\b|rows?\b|bytes?\b|[KMG]i?B\b|chars?\b|characters?\b|records?\b|entries\b|attempts?\b|retries\b|parameters?\b|columns?\b|threads?\b|connections?\b|common\b)/;
/** 바로 앞이 이러면 "건"이 붙었어도 개수가 아니라 번호일 수 있다. */
const NUMBER_LABEL = /(?:번호|아이디|\b(?:id|no|number))\s*[#:]?\s*$/i;
const COUNTED_LABEL = /(?:주문|결제|승인|거래|회원|고객|카드|계좌|송장|환불|클레임|반품)\s*$/;
const STATUS_AFTER =
  /^\s+(?:Internal|Bad|Not|Service|Gateway|Forbidden|Unauthorized|Too|Conflict|Payment)\b|^(?:을|를|로|이|가)?\s*(?:응답|오류|에러|상태|돌려)/;

const digits = (text: string) => text.replace(/\D/g, "").length;

/** 줄 하나를 가린다. 가렸거나 남기기로 정한 자리는 글자 하나로 바꿔 두어 뒤의 규칙이 다시 건드리지 못한다. `more`는 받기 전에 이미 잘린 길이. */
export function maskLine(line: string, more = 0) {
  /** `text`는 내보낼 글, `raw`는 원래 글. 가린 자리를 품은 더 긴 값의 길이를 셀 때 원래 글을 쓴다. */
  const slots: { text: string; raw: string }[] = [];
  const slot = (c: string) => slots[c.charCodeAt(0) - 0xe000];
  const raw = (text: string) => text.replace(/[\ue000-\uf8fe]/g, (c) => slot(c)?.raw ?? "");
  const put = (text: string, original = text) => {
    slots.push({ text, raw: raw(original) });
    return String.fromCharCode(0xe000 + slots.length - 1);
  };
  const hide = (value: string) => put(stars(raw(value)), value);
  const hidePhone = (value: string) => put(phone(raw(value)), value);
  /** 비밀 값은 더 긴 값 안에 있어도 길이가 새지 않게 원래 글을 버린다. */
  const secret = () => put(SECRET_MARK);
  const SLOT = "[\ue000-\uf8ff]";

  const cut = Math.max(0, line.length - MAX_LINE) + more;
  let text = plainText(line.slice(0, MAX_LINE)).slice(0, MAX_LINE);
  if (cut) text += CUT;

  // 1. 비밀 값. 라벨 뒤는 쉼표나 &로 나뉜 다음 이름표가 나올 때까지 모두 가린다.
  text = text
    .replace(/-----BEGIN[^]*|-----END[^]*/g, secret)
    .replace(/\beyJ[\w-]{4,}[\w.-]*/g, secret)
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{8,}|\b(?:sk|pk|rk|ck|gh[a-z]|xox[a-z])[-_][\w-]{8,}/g, secret)
    .replace(/\b(Bearer|Basic)\s+[^\s,;"'\])]+/gi, secret)
    .replace(/(?<![\w%+=&.-])[\w%+=&.-]*%[0-9A-Fa-f]{2}[\w%+=&.-]*%[0-9A-Fa-f]{2}[\w%+=&.-]*/g, (all) => (new RegExp(SECRET, "i").test(all) ? secret() : hide(all)))
    // 비밀번호에도 `@`나 `/`가 온다. 포트 뒤의 경로는 비밀번호가 아니다.
    .replace(/(:\/\/[^\s/:@]*:)(?!\d{1,5}(?:[/?#]|$))\S+(?=@)/g, (_, user) => user + secret());
  text = splitSql(maskSecretPairs(text, secret), (part, sql) =>
    part.replace(
      new RegExp(String.raw`((?!(?:${SPACED})["'\]]?\s*[=:])(?:${PLAIN_SECRET})${PARTICLE}\s*)(\[[^\]]*\]?|\([^)]*\)?|"[^"]*"?|'[^']*'?|(?<=\s)(?![=:]\s*(?:${SLOT}|${PLACEHOLDER}))[!-~]+)((?:[ \t]+(?!(?:${PLAIN_SECRET})["'\])]*[,.:;=]*(?:\s|$|${SLOT}))[!-~]+)*)`, "gi"),
      // "password is hunter2"처럼 문구 뒤에 값이 오기도 한다. 뒤의 규칙이 글자마다 가릴 낱말은 여기서 길이까지 숨긴다.
      (all, label, value, rest: string, start: number, whole: string) =>
        // `select password from …`의 `password`는 컬럼 이름이다. SQL의 값은 뒤에서 가린다.
        sql && SQL_AFTER_COLUMN.test(value)
          ? all
          : label +
            (SECRET_WORD.test(value.replace(/[,.:;]+$/, "")) ? value : secret()) +
            rest.replace(/[!-~]+(?:[ \t]+=[ \t]+[!-~]+)?/g, (word, at: number) =>
              isPhrase(word, label + value + rest.slice(0, at), rest.slice(at + word.length) + whole.slice(start + all.length)) ? word : secret(),
            ),
    ),
  );

  // 2. 요청과 응답 본문. 시작한 곳부터 줄 끝까지 모두 뺀다.
  text = text
    .replace(/((?:\b\w*(?:body|payload)|본문|전문)\s*[=:]\s*)([^]+)$/i, (_, label, value) => label + hide(value))
    .replace(/(\bParameters:\s*)(?!\[)([^]+)$/, (_, label, value) => label + hide(value))
    .replace(/(?:\{\s*"|\[\s*[{"]\s*["}\]\w]*"|^\s*"[^"]*"\s*:)[^]*$/, hide)
    .replace(/(?<![\w.])<(?!(?:cl)?init>|local\d)[/?!A-Za-z][^<>]*>[^]*$/, hide);

  // 3. 서버와 사람을 가리키는, 모양이 분명한 값
  text = text
    .replace(/arn:aws[\w-]*:[^\s"'`,;()[\]]+/gi, hide)
    .replace(/\b(?:jdbc:[^\s,)\]"']+|[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>,)\]]+)/gi, hide)
    .replace(/(?<![\w가-힣.+%-])[\w가-힣.+%-]+@[\w-]+(?:\.[\w-]+)+/g, hide)
    .replace(/(?<![\w.$-])(?:[\w.-]+\/)?\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?![\w.])/g, hide)
    .replace(/(?<![\w:])(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}(?![\w:])/gi, hide)
    .replace(/(UnknownHostException:\s*)([^\s:]+)/g, (_, label, value) => label + hide(value))
    .replace(/(?<![\w.$-])(?:[a-z0-9_-]+\.)+(?:com|net|org|io|kr|jp|cn|dev|app|internal|local|cloud|aws)(?::\d+)?(?![\w.$(])/g, hide);

  // 4. DB 오류에 찍힌 행
  text = text
    .replace(/(\([\w", .]+\)\s*=\s*\()([^]*)\)/, (_, label, value) => `${put(label)}${hide(value)})`)
    .replace(/(Failing row contains\s*)([^]+)$/i, (_, label, value) => label + hide(value));

  // 5. 이름표가 붙은 값과 SQL. 뒤의 규칙은 이 밖에 남은 글만 본다.
  const marks = { put, hide, hidePhone };
  text = maskPairs(text, marks);

  // 6. 앞에 무엇의 이름인지 적힌 식별자와, 클래스, 소스 위치, AWS 동작의 이름
  text = text
    .replace(NAMED, (all, schema, gap, open, name, close) =>
      IDENTIFIER.test(name) && (schema ? open || !isLogWord(name) : (open && knownShare(name) === 1) || CLASS.test(name))
        ? all.slice(0, all.length - (gap + open + name + close).length) + gap + put(open + name + close)
        : all,
    )
    .replace(/\b([A-Z][\w$]*\.(?:java|kt|groovy|scala)(?::\d{1,6})?)(?!\w)/g, (all) => put(all))
    .replace(
      new RegExp(String.raw`(?<![\w.$])(${PACKAGE}[A-Z][\w$]*|(?:[a-z_]\w*\.)*[A-Z]\w*(?:Exception|Error)(?:\$\w+)?)(?![\w$])(@[0-9a-f]+)?`, "g"),
      (all, name, hash) =>
        // `c.h.b.Kim`처럼 줄인 패키지는 무엇이든 될 수 있어 클래스 이름이 아는 낱말일 때만 남긴다.
        /^(?:[a-z]\.)+[A-Z]/.test(name) && !/(?:Exception|Error)/.test(name) && knownShare(name.split(".").at(-1)!) <= 0.5
          ? all
          : put(name) + (hash ? hide(hash) : ""),
    )
    .replace(/\b(?:ecs|ecr|s3|logs|sts|iam|sqs|sns|kms|ssm|secretsmanager|rds|lambda|dynamodb|events|ses):[A-Z][A-Za-z]{2,60}\b/g, (all) => put(all));

  // 7. 따옴표 안의 글은 믿지 않는다. 닫히지 않았으면 끝까지 본다.
  text = text.replace(/(?<!\w)(["'])((?:(?!\1).)*)(?:\1(?!\w)|$)/g, (all, _, body, at, whole) =>
    new RegExp(`^(?:${SLOT}|[\\s,.:;])*$`).test(body) || FIXED_QUOTE.test(body) || isCode(body, whole.slice(Math.max(0, at - 24), at))
      ? put(all)
      : put(all[0]) + hide(body) + put(all[0]),
  );

  // 8. 라벨 없이 이어 쓴 것
  text = text
    .replace(new RegExp(PHONE, "g"), hidePhone)
    .replace(ADDRESS, hide)
    .replace(/\d[\d,.]*\s?(?:[천만억]\s?)?원(?![인본래])/g, hide)
    .replace(new RegExp(String.raw`((?:${PERSON})${PARTICLE}[\s(\[]+)([가-힣]{2,5})(?![가-힣])`, "g"), (all, label, value) =>
      COMMON.test(value) || !new RegExp(`^${SURNAME}`).test(value) ? all : label + hide(value),
    )
    .replace(/[가-힣]{2,4}(?=\s?(?:고객|회원)?님)/g, (all) => (/^(?:고객|회원)$/.test(all) ? all : hide(all)))
    .replace(new RegExp(String.raw`(?<![가-힣])${SURNAME}[가-힣]{2}(?=\s(?:고객|회원|씨)(?![가-힣]))`, "g"), hide)
    .replace(new RegExp(String.raw`(?<![가-힣])${SURNAME}[가-힣]{2}(?=\s(?:주문|결제|환불|배송)(?![가-힣]))`, "g"), (all) =>
      COMMON.test(all) || /[자사적된한할의은는을를이가로]$/.test(all) ? all : hide(all),
    );

  // 9. 한글과 영어가 아닌 글자는 정해진 문구에 나오지 않는다. 남은 영어와 숫자는 아는 것만 남긴다.
  // 낱말의 첫 글자에서만 찾기 시작한다. 긴 낱말에서 글자마다 다시 읽지 않는다.
  text = text.replace(/(?<![\p{L}\p{M}\p{N}_'-])[\p{L}\p{M}\p{N}_'-]*(?![A-Za-z가-힣])\p{L}[\p{L}\p{M}\p{N}_'-]*/gu, hide).replace(
    new RegExp(String.raw`(?<!\w)${DATE_TIME}|(?<![\w:])\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?![\w:])|[A-Za-z0-9_$][\w$]*(?:[.,:/+#~-][\w$]+)*`, "g"),
    (all: string, at: number, whole: string) => {
      if (/^20\d\d-\d\d-\d\d(?:[T ]|$)/.test(all) || /^\d\d:\d\d/.test(all)) return all;
      return token(all, whole.slice(Math.max(0, at - 24), at), whole.slice(at + all.length, at + all.length + 24), { put, hide });
    },
  );

  // 10. 가린 자리가 모두 정해진 뒤에 본다.
  text = text
    // 줄에 이름 같은 낱말 하나만 있거나 기호와 가린 자리 사이에 홀로 있으면 문구가 아니라 값이다.
    .replace(new RegExp(String.raw`(?<=^\s*|[:,/(\[|\t]\s*|${SLOT}\s*)${SURNAME}[가-힣]{2}(?=\s*(?:$|[,/)\]|\t]))`, "g"), (value) =>
      EVENT.test(value) || COMMON.test(value) ? value : hide(value),
    )
    .replace(new RegExp(String.raw`((?:^|:)\s*)(${SURNAME}[가-힣]{1,3})\s*$`), (all, label, value) =>
      EVENT.test(value) || COMMON.test(value) ? all : label + hide(value),
    );

  // 바꿔 둔 자리 안에 앞에서 바꿔 둔 자리가 또 있을 수 있다.
  const restore = (part: string): string => part.replace(/[\ue000-\uf8ff]/g, (c) => restore(slot(c)?.text ?? ""));
  const masked = restore(text);
  return cut ? `${masked} …(뒷부분 생략)` : masked;
}

/** 비밀 라벨 뒤의 값이 끝나고 다음 이름표가 시작하는지. 비밀번호의 일부일 수 있어 아는 이름만 이름표로 본다. */
const isNextLabel = (key: string, sign: string, rest: string) =>
  new RegExp(`^(?:${SECRET})$`, "i").test(key) ||
  // 예외의 종류와 소스 위치는 이름표가 아니어도 남겨야 원인을 안다.
  (sign === ":" && /^(?:[a-z]\w*\.)*[A-Z]\w*(?:Exception|Error)$|^[A-Z]\w*\.(?:java|kt|groovy|scala)$/.test(key)) ||
  ((sign === "=" || isField(key, kindOf(key), rest)) && (kindOf(key) !== undefined || CODE_KEY.test(key) || knownShare(key) === 1));

/** 따옴표로 시작한 값의 길이. 닫히지 않으면 0. 뒤에 짝이 없는 닫는 따옴표가 또 있으면 앞의 것은 값의 일부다. */
function quotedLength(text: string) {
  const quote = text[0];
  let end = 0;
  for (let i = 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] !== quote) continue;
    else if (/^(?:$|[\s,;&)\]}|.])/.test(text.slice(i + 1, i + 2))) end = i + 1;
    else if (end && /[\s=:,([{]/.test(text[i - 1])) break; // 다른 값이 시작한다.
  }
  return end;
}

/** `password=…`의 값을 가린다. 따옴표가 분명히 닫히면 거기까지, 아니면 다음 이름표까지다. */
function maskSecretPairs(text: string, secret: () => string) {
  const label = new RegExp(String.raw`(?:${SECRET})["'\]]?\s*[=:]\s*`, "gi");
  const placeholder = new RegExp(`^${PLACEHOLDER}`);
  const sql = findSql(text);
  let out = "";
  let from = 0;
  for (let found; (found = label.exec(text)); ) {
    const start = found.index + found[0].length;
    if (start === text.length) break;
    if (sql >= 0 && sql < start && placeholder.test(text.slice(start, start + 2))) continue;
    const quote = /["']/.test(text[start]);
    const length = quote ? quotedLength(text.slice(start)) : 0;
    // `"a"}=b`나 `"" b`처럼 따옴표 쌍으로 시작했을 뿐인 값도 있어, 뒤에서 말이 끊길 때만 닫힌 것으로 본다.
    const closed = length > 2 && /^[,;&)\]}|.]*(?:\s|$|(?<=,)["'])/.test(text.slice(start + length));
    let end = closed ? start + length : text.length;
    const next = /[,;&]\s*["']?([\w가-힣.-]{1,40})["']?\s*([=:])/g;
    next.lastIndex = !quote ? start + 1 : length ? start + length : text.length;
    for (let one; !closed && (one = next.exec(text)); next.lastIndex = one.index + 1) {
      if (!isNextLabel(one[1], one[2], text.slice(next.lastIndex))) continue;
      end = one.index;
      break;
    }
    const value = text.slice(start, end);
    out += text.slice(from, start) + (/^null\s*[)\]}.]*$/.test(value) ? value : secret());
    from = label.lastIndex = end;
  }
  return out + text.slice(from);
}

/** 비밀 라벨 뒤에 이어진 낱말이 뒤의 규칙도 남길 문구인지. */
const isPhrase = (word: string, before: string, after: string): boolean => {
  const equal = word.indexOf("=");
  if (equal >= 0 && word !== "=") {
    // `invalid,userId=a`는 쉼표에서 나눠 본다. "password is admin=x"의 `admin=`은 이름표가 아니라 비밀번호의 앞부분이다.
    const at = word.slice(0, equal).search(/[,;&][^,;&]*$/) + 1;
    const key = (word.slice(at) + after).match(/^["'([{]*([\w.-]{1,40})["']?\s*=(?!=)\s*(?=\S)/)?.[1];
    if (!key || !isNextLabel(key, "=", "")) return false;
    return at > 0 ? isPhrase(word.slice(0, at), before, word.slice(at)) : !/\b(?:is|was|are|be|to|as|not|expected|actual|got)[:,]?\s*$/i.test(before) || /,\s*$/.test(before);
  }
  const bare = word.replace(/^[("'[]+|[)\]"',.:;!?]+$/g, "");
  return !bare || IS_TIME.test(bare) || /^\d\d:\d\d/.test(bare) || token(bare, before, after, { put: (text) => text, hide: () => "" }) === bare;
};

/** 따옴표 안이 값이 아니라 코드인지. 자바의 NPE 메시지와 "limit of '10'"이 이렇다. */
const isCode = (body: string, before: string) =>
  (/\b(?:invoke|because|return value of|array)\s*$/.test(before) && /^[\w$.<>()[\],\ue000-\uf8ff]+$/.test(body)) ||
  (/\blimit of\s*$/.test(before) && /^\d{1,5}$/.test(body));

type Marks = Record<"put" | "hide" | "hidePhone", (text: string) => string>;

/** `orderNo`, `order_no`, `주문 번호`의 마지막 낱말. */
const lastWord = (key: string) => key.split(/[_.-]|(?<=[a-z0-9])(?=[A-Z])/).at(-1)!.toLowerCase();
const kindOf = (key: string) => KINDS.find(([, pattern]) => pattern.test(lastWord(key)))?.[0];

/** 열린 괄호에 맞는 닫는 괄호까지의 길이. 없으면 끝까지. */
function bracketed(text: string) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if ("[({".includes(text[i])) depth++;
    else if ("])}".includes(text[i]) && --depth === 0) return i + 1;
  }
  return text.length;
}

/** 다음 `키=`나 `라벨:`의 시작. */
const NEXT = /(?:[,;&|]\s*|\s)["']?[\w가-힣][\w가-힣.-]{0,40}["']?\s*(?:=(?!=)|:(?![/\d]))/;

/** 이름표가 붙은 값이 어디까지인지. 공백과 쉼표도 값의 일부라 다음 이름표나 닫는 괄호, 줄 끝까지 본다. */
function valueLength(text: string, kind: Kind | undefined) {
  if (/^["']/.test(text)) {
    const end = text.slice(1).search(new RegExp(`${text[0]}(?=$|[\\s,;&)\\]}|.])`));
    return end < 0 ? text.length : end + 2;
  }
  if (/^[[({]/.test(text)) return bracketed(text);
  const done = text.match(/^[\ue000-\uf8ff]+/)?.[0].length;
  if (done) return done;
  // 번호와 금액에는 공백이 없다. 뒤에 이어지는 문구는 남긴다.
  if (kind === "식별자") {
    const id = text.match(/^#?(?=[\w-]*\d)[\w-]+(?![\w.@%+/-])(?:,\s*[\w-]*\d[\w-]*(?![\w=:.-]))*/)?.[0].length;
    if (id) return id;
  }
  if (kind === "금액") {
    const amount = text.match(/^-?\d(?:[\d,.]*\d)?\s?원?(?![\w-])/)?.[0].length;
    if (amount) return amount;
  }
  const next = text.search(NEXT);
  const end = next < 0 ? text.length : next;
  let depth = 0;
  for (let i = 0; i < end; i++) {
    if ("[({".includes(text[i])) depth++;
    else if ("])}".includes(text[i]) && --depth < 0) return i;
  }
  return end;
}

/** 이름이 정해진 자리에서 남겨도 되는 값의 길이. 없으면 0. 이름표의 종류와 값의 모양이 모두 맞아야 한다. */
function safeLength(key: string, before: string, rest: string, kind: Kind | undefined) {
  const END = "(?=$|[\\s,;&)\\]}|.])";
  const plain = rest.match(new RegExp(`^(?:(?:null|true|false|[YN])(?=[가-힣]{0,2}(?:$|[\\s,;&)\\]}|.]))|\\[\\s*\\]|\\(\\s*\\)|\\[\\{\\}\\]|\\?${END})`));
  if (plain) return plain[0].length;
  if (/JobParameter\{$/.test(before)) return rest.match(/^'[A-Za-z]\w{0,40}'/)?.[0].length ?? 0;
  const [all, , value] = rest.match(new RegExp(`^(["'[]?)([^\\s,;&)\\]}|"'가-힣]+)["'\\]]?(?=[가-힣]|$|[\\s,;&)\\]}|.])`)) ?? ["", "", ""];
  const bare = value.replace(/\.$/, "");
  const length = all.length - (value.length - bare.length);
  if (CODE_KEY.test(key)) return CODE.test(bare) || (/^[A-Z][A-Za-z_]*\d{0,3}$/.test(bare) && knownShare(bare) > 0.5) ? length : 0;
  if (JOB_KEY.test(key) || (/^name$/i.test(key) && /Job: \[$/.test(before))) {
    const named = /Name$|_name$/i.test(key) || /^name$/i.test(key);
    return (named && JOB_NAME.test(bare)) || knownShare(bare) === 1 ? length : 0;
  }
  // 때 대신 예약어(`SCHEDULED`)를 적기도 한다. 아는 낱말일 때만 남긴다.
  if (TIME_KEY.test(key)) return rest.match(IS_TIME)?.[0].length ?? (/^[A-Z]{2,20}$/.test(bare) && isLogWord(bare) ? length : 0);
  if (/^total$/i.test(key)) return /^\d{1,3}$/.test(bare) ? length : 0;
  if (kind) return 0;
  if (/^type$/i.test(key)) return rest.match(CLASS)?.[0].length ?? 0;
  return COUNT_KEY.test(lastWord(key)) && /^-?\d{1,7}(?:ms|s|m|[KMG]B)?$/.test(bare) ? length : 0;
}

/** `키=값`과 `라벨: 값`, SQL을 앞에서부터 하나씩 본다. 값 안에 든 SQL은 값이다. */
function maskPairs(text: string, marks: Marks) {
  const { put, hide, hidePhone } = marks;
  const pair = /(?<![\w가-힣.-])(["']?)([\w가-힣][\w가-힣.-]*)\1(\s*=(?![=>])\s*|\s*:(?![:/])\s*)/g;
  let sql = findSql(text);
  let out = "";
  let from = 0;
  const skipSql = () => {
    const [query, length] = maskSql(text.slice(sql), marks);
    out += text.slice(from, sql) + query;
    from = pair.lastIndex = sql + length;
    sql = findSql(text, from);
  };
  for (let found; (found = pair.exec(text)); ) {
    if (sql >= 0 && sql < from) sql = findSql(text, from);
    if (sql >= from && found.index + found[0].length > sql) {
      skipSql();
      continue;
    }
    const [whole, , key, sign] = found;
    const start = found.index + whole.length;
    const rest = text.slice(start);
    const kind = kindOf(key);
    // `args=mode=…`은 안쪽의 짝을 본다.
    if (/^[\w가-힣.-]+=[^=\s]/.test(rest) || rest === "") {
      pair.lastIndex = start;
      continue;
    }
    if (sign.includes(":") && !isField(key, kind, rest)) {
      pair.lastIndex = start;
      continue;
    }
    // 이름표는 남긴다. 뒤의 영어 규칙이 가리지 못하게 한다.
    // `{홍길동=3}`처럼 이름표 자리에 온 사람 이름은 가린다.
    const person = !kind && new RegExp(`^${SURNAME}[가-힣]{2}$`).test(key) && !COMMON.test(key) && !EVENT.test(key);
    out += text.slice(from, found.index) + (person ? whole.replace(key, hide(key)) : whole.replace(/[A-Za-z][\w.-]*/, (name) => put(name)));
    const safe = safeLength(key, text.slice(Math.max(0, found.index - 24), found.index), rest, kind);
    const length = safe || valueLength(rest, kind);
    const value = rest.slice(0, length).trimEnd();
    from = pair.lastIndex = start + value.length;
    if (safe || /^[\ue000-\uf8ff]+$/.test(value)) out += safe ? put(value) : value;
    else if (kind === "글") {
      const status = value.match(/^HTTP_\d{3}(?!\w)\s*/)?.[0] ?? "";
      out += (status && put(status)) + (value.length > status.length ? hide(value.slice(status.length)) : "");
    } else out += kind === "전화" && new RegExp(`^["']?${PHONE}["']?$`).test(value) ? hidePhone(value) : hide(value);
  }
  if (sql >= 0 && sql < from) sql = findSql(text, from);
  while (sql >= 0) skipSql();
  return out + text.slice(from);
}

/** `:` 앞의 말이 값의 이름표인지. 아니면 "저장 실패: …", "Caused by: …" 같은 문구다. */
function isField(key: string, kind: Kind | undefined, rest: string) {
  if (/^\d|\.(?:java|kt|groovy|scala)$|(?:Job|Step|Exception|Error)$/.test(key)) return false;
  if (/[가-힣]$/.test(key)) return !EVENT.test(key);
  if (kind === "글" && /^Key [\ue000-\uf8ff]/.test(rest)) return false;
  return kind !== undefined || CODE_KEY.test(key) || /[a-z][A-Z]|_/.test(key);
}

/** 줄이 값 없이 이름표로 끝나는지. 값이 다음 줄에 있을 수 있다. `Description:`은 Spring Boot의 제목이다. */
export function endsWithLabel(line: string): "비밀" | "값" | null {
  if (/^\s*(?:Description|Action|Reason):\s*$/.test(line)) return null;
  const found = line.match(/(?<![\w가-힣.-])([\w가-힣][\w가-힣.-]*)["']?\s*([=:])\s*["']?\s*$/);
  if (!found) return null;
  const [, key, sign] = found;
  // `Secret Key:`처럼 띄어 쓴 이름은 앞의 낱말까지 본다.
  if (new RegExp(`(?:${SECRET})$`, "i").test(line.slice(0, found.index! + key.length))) return "비밀";
  return sign === "=" || isField(key, kindOf(key), "") ? "값" : null;
}

/** SQL의 구조와 이름은 남기고 값만 가린다. 가린 글과 SQL의 길이를 돌려준다. */
function maskSql(text: string, { put, hide }: Marks): [string, number] {
  const part =
    /\s+|'(?:[^']|'')*(?:'|$)|\$(\w*)\$[^]*?(?:\$\1\$|$)|"[^"]*(?:"|$)|--.*$|\/\*[^]*?(?:\*\/|$)|\d+(?:\.\d+)?(?!\w)|[A-Za-z_\d][\w$.]*|[^\x00-\x7f\ue000-\uf8ff]+|[^]/y;
  const head = text.match(/^(?:###\s*SQL:|(?:Hibernate|Preparing):|SQL(?:\s+grammar)?\s*\[)\s*/i)?.[0] ?? "";
  let out = put(head);
  let at = head.length;
  let depth = 0;
  /** 값의 목록이 시작된 괄호의 깊이. */
  let values = 0;
  let last = "";
  /** 방금 값이 끝났다. */
  let operand = false;
  for (part.lastIndex = at; at < text.length; at = part.lastIndex) {
    const [all] = part.exec(text)!;
    if (/^(?:\s|--|\/\*)/.test(all)) {
      out += /^\s/.test(all) ? all : "";
      continue;
    }
    if (all === ";" || (all === "]" && depth === 0) || (all === ")" && depth === 0) || (all === "#" && text.startsWith("###", at))) break;
    const compared = /^(?:=|<|>|like|ilike)$/i.test(last);
    if (/^[A-Za-z_]/.test(all)) {
      if (operand && !SQL_NEXT.test(all)) break;
      operand = compared && !SQL_VALUE.test(all) && !/^[.(]/.test(text.slice(part.lastIndex)) && !all.includes(".");
      out += operand ? hide(all) : put(all);
    } else if (/^['$]./.test(all)) {
      out += put("'") + hide(all.replace(/^'|'$|^\$\w*\$|\$\w*\$$/g, "")) + put("'");
      operand = true;
    } else if (all[0] === '"') {
      operand = compared || values > 0;
      out += operand ? put('"') + hide(all.replaceAll('"', "")) + put('"') : put(all);
    } else if (/^\d/.test(all)) {
      out += /(?:char|varying|numeric|decimal)$/i.test(text.slice(0, at).replace(/\($/, "")) ? put(all) : hide(all);
      operand = true;
    } else if (/^[^\x00-\x7f]/.test(all) && !/^[\ue000-\uf8ff]/.test(all)) {
      out += hide(all);
      operand = true;
    } else {
      if (all === "(") {
        depth++;
        if (/^values$/i.test(last)) values = depth;
      } else if (all === ")") {
        operand = values === depth;
        if (values === depth) values = 0;
        depth--;
      }
      if (all !== ")") operand = all === "?" || /^[\ue000-\uf8ff]/.test(all);
      out += /^[\ue000-\uf8ff]/.test(all) ? all : put(all);
    }
    last = all;
  }
  return [out, at];
}

/** 이름(`requestId`, `line_no`, `NOT_FOUND`)을 이루는 낱말 중 아는 것의 비율. */
function knownShare(text: string) {
  const parts = text.split(/[_$.\d-]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  return parts.length ? parts.filter(isLogWord).length / parts.length : 0;
}

function token(text: string, before: string, after: string, { put, hide }: Pick<Marks, "put" | "hide">): string {
  if (/^\d[\d,.]*$/.test(text)) {
    const tail = text.match(/[.,]+$/)?.[0] ?? "";
    const number = tail ? text.slice(0, -tail.length) : text;
    if (NUMBER_AFTER.test(after) && !NUMBER_LABEL.test(before) && digits(number) <= (COUNTED_LABEL.test(before) ? 4 : 6)) return text;
    if (/^\s?번(?!호)/.test(after) && digits(number) <= 2) return text;
    if (NUMBER_BEFORE.test(before) && digits(number) <= 5) return text;
    if (/^[1-5]\d\d$/.test(number) && STATUS_AFTER.test(after)) return text;
    return hide(number) + tail;
  }
  if (/^(?:\d+(?:ms|s|m|h))+$/.test(text) || /^HTTP_?\d{3}$|^HTTP\/[\d.]+$|^(?:UTF|SHA|MD|IPv)-?\d{1,3}$|^[A-Z]\w*(?:Job|Step|Exception|Error)$|^(?:ORA|PLS|SQL)-\d{3,5}$/.test(text)) return text;
  if (/SQL\s?state\s*[:=[(]*\s*$/i.test(before) && /^[0-9A-Z]{5}$/.test(text)) return text;
  if (/^[A-Za-z]+-\d{1,2}$/.test(text)) return /^(?:\w*Pool|thread|main|exec|worker|partition)-/i.test(text) ? text : hide(text);
  // 기호로 이은 것은 조각마다 본다.
  if (/[.,:/+#~-]/.test(text) && !/\d/.test(text)) {
    return text.replace(/[\w$]+/g, (part) => token(part, "", "", { put, hide }));
  }
  if (/\d/.test(text)) {
    const [head, ...others] = text.split(/[,:/]/);
    // `실패,3건`처럼 쉼표로만 붙은 것은 나눠 본다.
    if (others.length && !/\d/.test(head)) return text.replace(/[^,:/]+/g, (part) => token(part, before, after, { put, hide }));
    return isLogWord(text) ? text : hide(text);
  }
  if (knownShare(text) === 1 || JOB_NAME.test(text)) return text;
  return hide(text);
}

/** 로거 이름의 마지막 부분. 클래스 이름 모양이고 아는 낱말이 절반을 넘어야 남긴다. 아니면 다른 글처럼 가린다. */
export function maskLogger(logger: string) {
  const name = logger.split(".").at(-1)!;
  return /^[A-Z][A-Za-z]*\d{0,2}(?:\$[A-Z][A-Za-z]*)*$/.test(name) && name.length <= 80 && knownShare(name) > 0.5 ? name : maskLine(logger);
}
