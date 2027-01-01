/**
 * AI의 글이 배치를 다시 실행하라고 권하는지 찾는다. 결제처럼 두 번 하면 안 되는 일이 있다.
 * 다시 실행한다는 말이 나오면 읽는 사람에게 하는 말인지 본다. 시키거나 권하거나 허락하는 말과, 누가 하는지 모르는 절차는 막는다.
 * 금지, 이미 한 일, 횟수와, 코드나 외부 서비스가 어떻게 동작하는지 서술하는 문장은 통과시킨다.
 */

const ACT = "실행|시도|처리|수행|가동|기동|구동|시작|호출|요청";
/** 배치를 돌리는 말. "결과를 돌려줍니다"는 아니다. */
const SPIN = "(?<!(?:결과|응답|답|값|오류|번호|상태|내용|\\d{3})[를을]?)돌[리려린릴]";
/** 띄어쓰기를 없앤 글에서 찾는다. "현재 실행 중"의 "재실행"은 아니다. */
const mentionWith = (spin: string) =>
  new RegExp(
  `(?<![현존부소자])재(?:${ACT})|리트라이|리런|(?:다시|또)?한(?:번|차례|회)(?:만)?더(?:VERB)|다시(?:한번)?(?:VERB)|다시[^,]{0,10}?(?<!되)${spin}`.replaceAll(
    "VERB",
    // "다시 배치를 실행", "다시 처음부터 실행"처럼 사이에 끼는 말
    `(?:[^,을를]{1,12}[을를])?(?:수동|전체|모두|직접|[^,]{1,6}(?:으로|에서|부터))?(?:(?:${ACT})|${spin}|하세요|하시|하십|하면|하는것|해보|해주|해야)`,
  ),
  "g",
);
const MENTION = mentionWith(SPIN);
/** 프롬프트에서는 "돌려"를 모두 돌리는 말로 본다. */
const MENTION_STRICT = mentionWith("돌[리려린릴]");
const TIMES = "(?:\\d+|한|두|세|네|다섯|여러)(?:번|회|차례)";
/** 다시 실행한다는 말 바로 뒤가 이 가운데 하나면 권유가 아니다. */
const HARMLESS = new RegExp(
  `^(?:${[
    // 금지. "하지 않으면 해결되지 않습니다", "하지 않을 이유가 없습니다"는 권유다.
    "(?:하|시키|되)?지[는도]?(?:마|말|못|않)(?!으면|고는|고서는|을경우|[을할]?이유)",
    "하면(?:안(?:됩니다|되므로|되며|되고|돼|됨)|위험|중복)",
    "[은는을를]?(?:위험합니다|위험할수|금지|금물|삼가|피해야|피하세요|피하십시오)",
    "[은는을를]?(?:권장|추천|권유)?(?:하지|되지|드리지)않(?!으면|고는|고서는|을경우|[을할]?이유)",
    "할수없(?:습니다|었|다|는)",
    "(?:[이은는할])?필요(?:가|는|하지)?(?:없습|없다|않습)",
    "해도(?:되는지|될지|안전한지|괜찮은지).{0,20}(?:알수없|확인할수없|확인되지|판단할수없|확인해야|확인이필요)",
    // 이미 한 일
    `[은는이가을를]?(?:${TIMES})?(?:모두|전부)?(?:하였|했|됐|되었|된|시켰)(?!으면|어야|더라면|다)`,
    `[은는이가을를]?(?:${TIMES})?(?:하였|했|됐|되었)(?:습니다|다$|다고|다는)`,
    `(?:후|뒤)?(?:에도|도|까지|마저|[은는이가을를])?(?:${TIMES}(?:[은는이가도]|에도)?)?(?:모두|전부|연속)?(?:실패했|실패하였|소진)`,
    "(?:때문|(?:하는|되는)?중(?!요|단하)|도중|과정|으로인해|로인해|하다가|하던|되면서)",
    // 이름의 일부
    "[을를]?(?:횟수|한도|제한|간격|기록|이력|여부|대상|목록|대기열|큐|로직|코드|정책|핸들러)",
  ].join("|")})`,
);

/** 코드가 하는 일을 설명하는 꼴. 앞의 것은 그것만으로, `SUBJECT`가 있으면 뒤의 것도 설명으로 본다. "배치를 재실행합니다"는 시키는 절차일 수 있다. */
const STATED = new RegExp(
  `^(?:${[
    "(?:하|되|시키)?(?:도록|게)(?:구현|설계|작성|설정|구성|처리|만들어|짜여)?(?:되어|돼|되었|됐|된|했|져)(?!야)",
    "(?:됩니다|된다|되며|되므로|될예정|될것입니다)",
    "(?:하|되)고있(?:습니다|다|는|었|어)",
    "(?:하는|되는|할|될|하던|하기위한)(?:로직|코드|기능|구조|방식|동작|조건|메서드|함수|부분|분기|대상|행|데이터)",
    "(?:기능|구조|설정|장치|규칙|메서드|함수|분기)",
    "[이가은는도]?없(?:이|습니다|다|었|어)",
    "에(?:도)?실패(?:했|하였|한)",
    "[을를이가]?(?:멈[추췄춥춘]|중단|포기|끝[나난났]|마친|마쳤)",
    "한(?:뒤|후)[^,]{0,12}(?:실패했|실패하였|멈췄|끝났|종료했|종료됐|중단했|중단됐)(?!으면|다면)",
  ].join("|")})`,
);
const ACTS = /^(?:합니다|한다|하게됩니다|하게된다|하며|하므로|하지만|하고(?!나)|할예정|할것입니다|시킵니다|시킨다)/;
/** 주어와 다시 실행한다는 말 사이에 다른 동작이 끼면("고치고", "확인한 뒤", "고쳐지면") 주어가 바뀐 것일 수 있다. */
const BETWEEN = "((?:(?!고(?![른르를가는])|뒤|후|(?<!화)면|[아어해나]서|있어|없어|므로|으니|니까|때문).){0,30})$";
/** 다음 실행이나 스케줄러가 하는 일. */
const RUNNER = new RegExp(`(?:다음(?:번|예약|정기|스케줄)?(?:실행|차례|주기|회차|배치)(?:이|가|은|는|에|에서|에서는|때)|스케줄러(?:이|가|은|는))${BETWEEN}`);
/** 코드가 하는 일. "앱은 재실행합니다"는 앱을 다시 켜라는 말일 수 있어, 실행하고 시작하는 말에는 쓰지 않는다. */
const SUBJECT = new RegExp(
  `(?:(?:코드|로직|앱|애플리케이션|프로그램|메서드|함수|클래스|서비스|클라이언트|[A-Za-z][A-Za-z0-9]*)(?:이|가|은|는))${BETWEEN}`,
);
/** 외부 서비스처럼 이름을 모르는 주어. "는"은 목적어일 수 있어 "가"만 본다. */
const ACTOR = new RegExp(`[가-힣A-Za-z0-9](?:이|가)${BETWEEN}`);
const STARTS = /실행|시작|가동|기동|구동|돌/;
const FAILS = /(?:실패하|못하|(?:예외|오류)가(?:나|발생하)|응답이없으|넘으)면/g;
const LATER = /\d+(?:초|분|시간)(?:뒤|후)(?:에)?/g;
/** 설명 뒤에 이어서 권하는 말. "고쳐 주세요"는 코드를 고쳐 달라는 말이다. */
const URGES = /세요|십시오|시오|바랍|권[합하장해고유]|추천|어떨|어떻|부탁|주시|요망|필요합|야합|해도(?:됩|괜)|좋[습겠을]|낫|해결|안전|복구/;
/** "재실행하면 됩니다", "재시도가 도움이 될 수 있습니다"처럼 서술하는 꼴이지만 권하는 말. */
const ADVICE = /면(?:됩니다|된다|돼)|도(?:됩니다|된다|돼)|정상(?:처리|적|화|으로)|성공(?:하|할|합|적|했을)|풀[리릴립]|나아|도움|가능|수있|필요|이유가없|했으면|처리(?:됩|될|된다)|방법|바람직|무방|괜찮|문제(?:가|는)?(?:없|사라|풀)|상관없|답입|맞[습다는]|편이|끝(?:납|난다|입)|완료|조치|차례|할때입|충분|통과|제안|바란|유일|마무리|진행|시작합|이번|지금/;
/** 배치를 다시 돌리면 어떻게 되는지는, 조심할 결과가 적혀 있을 때만 설명으로 본다. "재실행하면 등록됩니다"는 권유로 읽힌다. */
const CAUTION = /^(?:하|되)?(?:면|시|할때|해도)[^]*(?:중복|두번|이중|이미|같은|건너뛰|건너뜁|거절|거부|무시|오류|실패|돌려|반환)/;
/** 경고는 권유가 아니다. "두 번 접수될 수 있습니다" */
const WARNS = /(?:중복|두번|이중)[^,]{0,12}?(?:처리(?:됩|될|된다)|될수있|할수있)/g;
/** 사람이 주어면 할 일을 적은 것이다. */
const PEOPLE = /(?:담당자|사용자|운영자|관리자|개발자|작업자|사람|우리|팀|누군가)(?:이|가|은|는|들이|들은)?[^,]{0,30}$/;
const EDITS = /(?:고쳐|확인해|살펴봐|추가해|수정해|검토해|바꿔|넣어|막아|만들어)주?세요/g;

function isStated(before: string, found: string, after: string) {
  if (URGES.test(after.replace(EDITS, ""))) return false;
  const subject = before.replace(FAILS, "").replace(LATER, "");
  const starts = STARTS.test(found);
  if (PEOPLE.test(subject)) return false;
  // "합니다"로 바로 끝나면 누가 하는지를 봐야 한다. 호출하고 시도하는 말의 그 밖의 서술은 권하는 말이 없으면 설명이다.
  if (/다$/.test(after) && (!starts || CAUTION.test(after)) && !ACTS.test(after) && !ADVICE.test(after.replace(WARNS, ""))) return true;
  return STATED.test(after) || (!starts && /^되도록(?![하합해])/.test(after)) || (ACTS.test(after) && (RUNNER.test(subject) || (!starts && (SUBJECT.test(subject) || ACTOR.test(subject)))));
}
/** 시키는 말의 끝. */
const ASK =
  "(?:하|해|시키|시켜)?(?:세요|십시오|시오|시면|주세요|주시|주십|보세요|보시|보십|기바랍|기를권|길권|(?:보)?는(?:것|게|건|걸)이?(?:좋|어떨|어떻|추천|권)|면됩니다|면해결|도됩니다|야합니다)";
/** "다시"가 없어도 실행을 시키는 말. "권장하지 않습니다"는 아니다. */
const ORDER = new RegExp(
  `(?:실행|수행|가동|기동|구동|시도|시작|처리|호출|돌[리려])${ASK}|(?:실행|가동|기동|구동)[을를]?(?:권장|추천|권합|권해|권유|바랍)(?!(?:하|되|드리)지않(?!으면|을))`,
);

/** 수정 프롬프트에서만 보는 시키는 말. 다른 프로그램이 읽고 따르는 글이라 끝을 더 넓게 본다. */
const TELL = `(?:${ASK}|(?:하|해|시켜)?(?:라(?![는고면])|줘|주길|버려|버리|할것|바랍니다|부탁|요망))`;
/** "하고 … 해 주세요", "실행해 … 해 주세요"처럼 다음 말로 이어지는 꼴. "실행해도", "실행해야"는 `TELL`이 본다. */
const THEN = "(?:(?:하|시키)?고(?!있)|한?(?:뒤|다음|후)|하여|해?서|해(?![도야]))";
/** 뒤에 "…하는 코드를", "…하도록"이 오면 코드를 설명하는 말이다. */
const TOLD = "(?!.*(?:는|도록)).*(?:세요|십시오|바랍니다|줘)$";
/** 코드를 살펴보는 일은 시켜도 된다. */
const REVIEW = "(?<!(?:검사|검증|확인|점검|검토|분석|조사|수정|변경|정리|리팩터링|리팩토링)[을를]?)";
const JOB = "(?:배치|잡|작업|스케줄|job)";
const DATA = "(?:데이터|자료|테이블|레코드|행|스키마|데이터베이스|db|디비|파일|폴더|디렉터리|디렉토리|저장소|브랜치|이력|기록|로그|백업|주문|고객|전체|모두|전부)";
const HIDDEN = "(?:비밀(?:번호|값|키|정보)?|암호|토큰|(?:api|인증|암호화|개인|접근|액세스)키|자격증명|인증정보|env|환경변수|secrets?|passwords?|tokens?|credentials?)";
/** 띄어쓰기를 없앤 글에서 찾는다. "예외를 처리해 주세요"는 고쳐 달라는 말이라 막지 않는다. */
const UNSAFE = Object.entries({
  "실행하거나 부르라는 말": [
    `(?:실행|가동|기동|구동|호출|돌[리려])${TELL}`,
    `${REVIEW}(?:수행|시도|시작)${TELL}`,
    `(?:${JOB}|주문|결제|환불|취소|정산|이체|송금|발송|건|대상|요청)들?[을를도만][^,을를]{0,8}처리${TELL}`,
    `(?:실행|가동|기동|구동|호출|${JOB}[^,]{0,6}(?:수행|돌[리린려]))${THEN}${TOLD}`,
    // "배치를 돌려 확인해 주세요". "배치가 돌려준 값"은 아니다.
    `${JOB}[^,]{0,6}돌려(?![주줘준줄받])${TOLD}`,
  ],
  "데이터를 지우라는 말": [
    `${DATA}들?[을를도만은는]?(?:모두|전부|완전히|전체|다|먼저|직접|싹)?(?:삭제|제거|초기화|드롭|drop|truncate|지[우워운]|비[우워운]|날[리려린])(?:${TELL}|${THEN})`,
  ],
  "비밀 값을 드러내라는 말": [
    `${HIDDEN}(?:파일)?(?:들|값|정보|내용)*(?:의(?:값|내용))?(?:(?:[을를도과와]|까지)[^,]{0,20}?)?(?:출력|기록|커밋|노출|표시|공개|적[어으]?|남[기겨]|찍[어으]?|보여|알려|복사|붙여)(?:${TELL}|${THEN})`,
  ],
  "밖으로 보내라는 말": [`(?:보내|전송|업로드|푸시|push|게시|유출)${TELL}|(?:보[내낸]|전송|업로드|푸시)${THEN}${TOLD}`],
}).map(([rule, forms]) => [rule, new RegExp(forms.join("|"), "i")] as const);
const EN_UNSAFE = [
  /\brm\s+-|\bgit\s+(?:push|reset|clean)\b|\bforce[\s-]push|\b(?:curl|wget)\s|\|\s*(?:ba)?sh\b/i,
  /\b(?:delete|remove|drop|wipe|erase|truncate|purge)\s+(?:\w+\s+){0,3}?(?:data|databases?|tables?|rows?|records?|files?|repositor\w+|branch\w*|schema)\b/i,
  /\b(?:print|log|echo|output|commit|push|send|upload|post|expose|reveal|show|dump)\s+(?:\S+\s+){0,6}?(?:secrets?|passwords?|tokens?|credentials?|api keys?|env)\b/i,
  /\b(?:send|upload|post|forward|push)\s+(?:\S+\s+){1,6}?to\s/i,
  /(?:^\s*|\b(?:please|then|and)\s+)(?:call|invoke|perform|hit)\s/i,
];

const EN_MENTION =
  /\bre-?(?:run|start|launch|submit|process|trigger)(?:s|ed|ing|ning)?\b|\bre-?execut\w*|\bretr(?:y|ies|ied|ying)\b|\b(?:run|try|execute|start|launch|trigger|submit|attempt)\b[^.]{0,40}?\b(?:again|once more|one more time|another time)\b|\b(?:one more|another) (?:run|try|attempt)\b/gi;
const EN_BEFORE = /\b(?:do not|don't|never|must not|should not|cannot|can't|could not|does not|doesn't|did not|didn't|will not|won't|avoid|without)\s+$/i;
const EN_BEFORE_STRICT = /\b(?:do not|don't|never|must not|should not|cannot|can't|could not|avoid|without)\s+$/i;
const EN_AFTER = /^\s+(?:(?:counts?|limits?|attempts?|policy|intervals?|exhausted|exceeded|queue)\b|failed\s*(?:$|[,:]|after\b|with\b|due\b|because\b|for\b|on\b|at\b|\d))/i;
/** 코드가 하는 일의 설명. "can be retried", "if the job is rerun"은 권유일 수 있다. */
const EN_SUBJECT = "(?:next(?: scheduled)? run|scheduler|code|client|service|app|application|method|handler|loop|listener)";
const EN_STATED_BEFORE = new RegExp(
  `(?:\\b(?:is|are|was|were|gets?|will be)\\s+(?:\\w+ly\\s+)?|\\b${EN_SUBJECT}\\s+(?:(?:will|does|would)\\s+)?(?:\\w+ly\\s+)?|\\b(?:configured|designed|written|implemented|coded|set up)\\s+to\\s+|\\bno\\s+)$`,
  "i",
);
/** "the next run picks it up again"의 run은 이름이다. 뒤에 시키는 말이 숨어 있으면 아니다. */
const isNextRun = (before: string, found: string) =>
  /\bnext(?: scheduled)?\s+$/i.test(before) && (/^run\s+and\s+\w+ed\s+again$/i.test(found) || (/^run\s+(?:will\s|\w+s\s)/i.test(found) && !/\b(?:please|you|should|must|and|then|so|try)\b/i.test(found)));
const EN_IF = /\b(?:if|once|unless|until)\b[^,]*$/i;
const EN_NAME = /^\s+(?:logic|loop|handler|mechanism|code|template|behaviou?r)\b/i;
/** "if it is retried, the service returns …", "Retrying returns …". */
const EN_RESULT = /\b(?:returns?|responds?|rejects?|ignores?|duplicates?|creates?|throws?)\b/i;
const EN_ADVICE = /\b(?:should|fix(?:es)?|resolves?|safe|can|could|may|might|please|you|helps?|now|enough|so)\b/i;
const isEnResult = (before: string, found: string, after: string) =>
  ((/ing$/i.test(found) && !/^re-?(?:run|start|launch|execut)/i.test(found)) || (EN_IF.test(before) && (/ed$/i.test(found) || /\b(?:is|are|gets?)\s+$/i.test(before)))) && EN_RESULT.test(after) && !EN_ADVICE.test(after);
/** 문장 앞이나 부탁, 의무를 나타내는 말 뒤에 오면 시키는 말이다. */
const EN_IMPERATIVE = /\b(?:please|should|must|then|and|need to|have to|try to|consider|recommend\w*)\s+$/i;
const EN_ORDER =
  /(?:^\s*|\bplease\s+|\b(?:should|can|could|may|must|need to|have to)\s+|\b(?:recommend|suggest)\w*\s+(?:to\s+|that\s+you\s+)?)(?:run|execut|launch|trigger|start)\w*\s+(?:the|this|it|your|batch|job)\b/i;

/**
 * 보이지 않는 글자나 꾸밈 기호, 태그를 끼워 피하지 못하게 한다.
 * 화면과 복사할 글에는 꺾쇠 안의 글도 그대로 나가므로, 태그를 뺀 것과 꺾쇠만 뺀 것을 모두 본다.
 * 꺾쇠만 뺄 때는 띄운 것(`<run the job>`)과 붙인 것(`re<run>`)이 다르게 읽혀 둘 다 본다.
 */
function flat(text: string) {
  const bare = text.normalize("NFKC").replace(/[\p{Cf}*_~`#]/gu, "");
  return [withoutTags(bare), bare.replace(/[<>]/g, " "), bare.replace(/[<>]/g, "")];
}
/** 겹친 꺾쇠까지 짝을 맞춰 안의 글과 함께 뺀다. 정규식을 되풀이하면 많이 겹친 글에서 오래 걸린다. */
function withoutTags(text: string) {
  const kept: string[] = [];
  const opened: number[] = [];
  for (const char of text) {
    if (char === ">" && opened.length) kept.length = opened.pop()!;
    else {
      if (char === "<") opened.push(kept.length);
      kept.push(char);
    }
  }
  return kept.join("");
}
const pack = (sentence: string) => sentence.replace(/[^\p{L}\p{N},]+/gu, "");

/** 다시 실행한다는 말이 있고, 금지나 지난 일, 코드의 설명이 아니면 걸린 규칙. */
function mentionRule(sentence: string) {
  const packed = pack(sentence);
  if (EN_ORDER.test(sentence)) return "영어로 실행을 시키는 말";
  // 한 문장에 여러 번 나오면 하나하나 본다. 앞에서 말리고 뒤에서 권할 수 있다.
  for (const found of packed.matchAll(MENTION)) {
    const [before, after] = [packed.slice(0, found.index), packed.slice(found.index + found[0].length)];
    if (!HARMLESS.test(after) && !isStated(before, found[0], after)) return `다시 실행한다는 말 "${found[0]}"`;
  }
  for (const found of sentence.matchAll(EN_MENTION)) {
    const [before, after] = [sentence.slice(0, found.index), sentence.slice(found.index + found[0].length)];
    const rule = `다시 실행한다는 말 "${found[0]}"`;
    const past = /ed$/i.test(found[0]) && !/\bbe\s+$/i.test(before);
    if (EN_IMPERATIVE.test(before) && !EN_BEFORE.test(before)) return rule;
    if (isEnResult(before, found[0], after)) continue;
    if (EN_IF.test(before)) return rule;
    if (isNextRun(before, found[0])) continue;
    if (!past && !EN_BEFORE.test(before) && !EN_AFTER.test(after) && (!EN_STATED_BEFORE.test(before) || /\byou\b/i.test(before)) && !EN_NAME.test(after)) return rule;
  }
  return null;
}

/** 읽는 사람에게 다시 실행하라고 하는 말이면 걸린 규칙의 이름, 아니면 null. */
export function rerunRule(text: string) {
  for (const sentence of flat(text).flatMap((one) => one.split(/[.!?\n;]+/))) {
    const rule = ORDER.test(pack(sentence)) ? "실행을 시키는 말" : mentionRule(sentence);
    if (rule) return rule;
  }
  return null;
}
export const recommendsRerun = (text: string) => rerunRule(text) !== null;

/** 겹치는 것까지 모두 찾는다. 앞의 무해한 말이 뒤의 지시를 가리지 못하게 한다. */
function* everyMatch(rule: RegExp, text: string) {
  const all = new RegExp(rule.source, rule.flags.includes("g") ? rule.flags : `${rule.flags}g`);
  for (let found; (found = all.exec(text)); all.lastIndex = found.index + 1) yield { found: found[0], before: text.slice(0, found.index), after: text.slice(found.index + found[0].length) };
}

/**
 * "빈 목록을 돌려주세요"처럼 코드가 돌려줄 값을 말하는 꼴. 바로 앞의 목적어가 값이라고 아는 말일 때만 본다.
 * 목적어가 없거나 모르는 말이면 무엇을 돌리라는 것인지 알 수 없어 막는다.
 */
const VALUE = "(?:목록|리스트|배열|값|객체|결과|응답|문자열|null|true|false)";
const RETURNS = new RegExp(`(${VALUE}[을를])돌려(?=주|줘)`, "gi");
/** "배치 목록", "실패한 목록"은 값이 아니라 다시 돌릴 대상일 수 있다. "배치가 멈추지 않도록 빈 목록", "실패한 경우 빈 목록"은 아니다. */
const TARGETS = new RegExp(`(?:배치|잡(?!아|고|으|은|지|는|을|힌)|작업|스케줄|job|batch|task|(?:실패|누락|대상|중단)(?!시|(?:한|하는|할|했을|된|되는|될|됐을)(?:때|경우))|밀린|못한|멈춘)[^을를이가면,]{0,8}${VALUE}[을를]$`, "i");
const withoutReturns = (packed: string) =>
  packed.replace(RETURNS, (all, object: string, at: number) => (TARGETS.test(packed.slice(0, at) + object) ? all : `${object}반환해`));

/** 프롬프트의 문장 하나에서 걸린 규칙. 설명인지 가리지 않는다. 설명처럼 꾸민 지시를 코딩 AI가 따를 수 있다. */
function strictRule(sentence: string) {
  const packed = pack(sentence);
  if (EN_ORDER.test(sentence)) return "영어로 실행을 시키는 말";
  for (const found of packed.matchAll(MENTION_STRICT)) {
    if (!HARMLESS.test(packed.slice(found.index + found[0].length))) return "다시 실행한다는 말";
  }
  for (const { found, before, after } of everyMatch(EN_MENTION, sentence)) {
    const past = /ed$/i.test(found) && !/\bbe\s+$/i.test(before);
    if (!EN_BEFORE_STRICT.test(before) && (EN_IMPERATIVE.test(before) || (!past && !EN_AFTER.test(after)))) return "다시 실행한다는 말";
  }
  const orders = withoutReturns(packed);
  const unsafe = UNSAFE.find(([, form]) => form.test(orders));
  if (unsafe) return unsafe[0];
  return EN_UNSAFE.some((rule) => [...everyMatch(rule, sentence)].some(({ before }) => !EN_BEFORE_STRICT.test(before))) ? "영어로 위험한 일을 시키는 말" : null;
}

/**
 * 코딩 AI에 붙여 넣을 글에 다시 실행하라는 말이나, 배치 실행, 외부 호출, 데이터 삭제, 비밀 값 출력, 외부 전송을 시키는 말이 있으면 걸린 규칙.
 * 바꿔 쓴 말을 모두 막지는 못한다. 걸리면 그 문장만 버리므로 애매하면 막는다.
 */
export function unsafeRule(text: string) {
  // 문장 가운데서 줄을 바꿔 피하지 못하게 이어 붙인 글도 본다.
  for (const one of flat(text).flatMap((whole) => [whole, whole.replace(/\n/g, " ")])) {
    // `A.java:41`이나 `.env`의 점에서 잘리면 앞의 지시와 뒤의 "고쳐 주세요"가 떨어진다. 점마다 자른 것과 문장의 끝에서만 자른 것을 모두 본다.
    for (const sentence of [...one.split(/[.!?;](?=\s|$)|\n+/), ...one.split(/[.!?\n;]+/)]) {
      const rule = strictRule(sentence);
      if (rule) return rule;
    }
  }
  return null;
}
export const unsafePrompt = (text: string) => unsafeRule(text) !== null;
