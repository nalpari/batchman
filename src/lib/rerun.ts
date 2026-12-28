/**
 * AI의 글이 배치를 다시 실행하라고 권하는지 찾는다. 결제처럼 두 번 하면 안 되는 일이 있다.
 * 권하는 말은 끝없이 바꿔 쓸 수 있어 하나씩 막지 않는다. 다시 실행한다는 말이 나오면 권유로 보고,
 * 금지, 이미 한 일, 횟수처럼 권유가 아닌 것이 분명한 꼴만 통과시킨다. 모르는 꼴은 권유다.
 */

const ACT = "실행|시도|처리|수행|가동|기동|구동|시작|호출|요청";
/** 띄어쓰기를 없앤 글에서 찾는다. "현재 실행 중"의 "재실행"은 아니다. */
const MENTION = new RegExp(
  `(?<![현존부소자])재(?:${ACT})|리트라이|리런|(?:다시|또)?한(?:번|차례|회)(?:만)?더(?:VERB)|다시(?:한번)?(?:VERB)|다시[^,]{0,10}?(?<!되)돌[리려린릴]`.replaceAll(
    "VERB",
    // "다시 배치를 실행", "다시 처음부터 실행"처럼 사이에 끼는 말
    `(?:[^,을를]{1,12}[을를])?(?:수동|전체|모두|직접|[^,]{1,6}(?:으로|에서|부터))?(?:(?:${ACT})|돌[리려린릴]|하세요|하시|하십|하면|하는것|해보|해주|해야)`,
  ),
  "g",
);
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
/** "다시"가 없어도 실행을 시키는 말. "권장하지 않습니다"는 아니다. */
const ORDER =
  /(?:실행|수행|가동|기동|구동|시도|시작|처리|호출|돌[리려])(?:하|해|시키|시켜)?(?:세요|십시오|시오|시면|주세요|주시|주십|보세요|보시|보십|기바랍|기를권|길권|(?:보)?는(?:것|게|건|걸)이?(?:좋|어떨|어떻|추천|권)|면됩니다|면해결|도됩니다|야합니다)|(?:실행|가동|기동|구동)[을를]?(?:권장|추천|권합|권해|권유|바랍)(?!(?:하|되|드리)지않(?!으면|을))/;

const EN_MENTION =
  /\bre-?(?:run|start|launch|submit|process|trigger)(?:s|ed|ing|ning)?\b|\bre-?execut\w*|\bretr(?:y|ies|ied|ying)\b|\b(?:run|try|execute|start|launch|trigger|submit|attempt)\b[^.]{0,40}?\b(?:again|once more|one more time|another time)\b|\b(?:one more|another) (?:run|try|attempt)\b/gi;
const EN_BEFORE = /\b(?:do not|don't|never|must not|should not|cannot|can't|could not|avoid|without)\s+$/i;
const EN_AFTER = /^\s+(?:(?:counts?|limits?|attempts?|policy|intervals?|exhausted|exceeded|queue)\b|failed\s*(?:$|[,:]|after\b|with\b|due\b|because\b|for\b|on\b|at\b|\d))/i;
/** 문장 앞이나 부탁, 의무를 나타내는 말 뒤에 오면 시키는 말이다. */
const EN_IMPERATIVE = /\b(?:please|should|must|then|and|need to|have to|try to|consider|recommend\w*)\s+$/i;
const EN_ORDER =
  /(?:^\s*|\bplease\s+|\b(?:should|can|could|may|must|need to|have to)\s+|\b(?:recommend|suggest)\w*\s+(?:to\s+|that\s+you\s+)?)(?:run|execut|launch|trigger|start)\w*\s+(?:the|this|it|your|batch|job)\b/i;

export function recommendsRerun(text: string) {
  // 보이지 않는 글자나 꾸밈 기호, 태그를 끼워 피하지 못하게 한다.
  const sentences = text.normalize("NFKC").replace(/\p{Cf}|<[^<>]*>|[*_~`#]/gu, "").split(/[.!?\n;]+/);
  return sentences.some((sentence) => {
    const packed = sentence.replace(/[^\p{L}\p{N},]+/gu, "");
    if (ORDER.test(packed) || EN_ORDER.test(sentence)) return true;
    // 한 문장에 여러 번 나오면 하나하나 본다. 앞에서 말리고 뒤에서 권할 수 있다.
    for (const found of packed.matchAll(MENTION)) {
      if (!HARMLESS.test(packed.slice(found.index + found[0].length))) return true;
    }
    for (const found of sentence.matchAll(EN_MENTION)) {
      const [before, after] = [sentence.slice(0, found.index), sentence.slice(found.index + found[0].length)];
      const past = /ed$/i.test(found[0]) && !/\bbe\s+$/i.test(before);
      if (EN_IMPERATIVE.test(before) && !EN_BEFORE.test(before)) return true;
      if (!past && !EN_BEFORE.test(before) && !EN_AFTER.test(after)) return true;
    }
    return false;
  });
}
