import { endsWithLabel, findSql, MAX_LINE, maskLine, maskLogger, plainText, SECRET } from "./mask-log";

/** CloudWatch의 이벤트 하나. */
export type LogEvent = { at: number; message: string };

/** 가린 로그 한 줄. `n`은 스트림 안의 줄 번호, `time`은 한국 시간. */
export type LogLine = { n: number; time: string; level?: string; logger?: string; text: string };

/** AI에 보내는 글의 최대 길이. */
export const MAX_CHARS = 15_000;
/** 줄마다 붙는 번호, 시각, 등급의 길이. 생략 표시까지 더해 넘치면 마지막에 뺀다. */
const LINE_COST = 25;

const FRAME = /^\s*(?:at\s+[^\s(]+\(|\.{3} \d+ (?:common frames omitted|more))/;
const CAUSE = /^\s*(?:Caused by|Suppressed):/;
const EXCEPTION = /^\s*(?:Exception in thread|[\w.$]+(?:Exception|Error)\b)/;
const JOB = /Running default command line|(?:launched|completed) with the following|Encountered an error executing step|jobName=|scheduleName=/;
/** Spring Boot의 기본 형식. PID, 앱 이름, 스레드는 버린다. */
const SPRING = /^\d{4}-\d\d-\d\d[T ]\S+\s+(TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s+\d+\s+---\s+(?:\[[^\]]*\]\s*)*(\S+)\s*:\s?(.*)$/;
const LEVEL = /^\[?\d{4}-\d\d-\d\d.{0,60}?\b(TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\b/;
const BAD = /^(?:WARN|ERROR|FATAL)$/;
// 색 표시와 제어 문자. NUL이 섞이면 DB가 받지 않는다.
const COLOR = /\u001b\[[\d;]*m/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** 앞에 붙는 시각과 로거를 떼고도 `MAX_LINE`이 남는 길이. */
const KEEP = 2 * MAX_LINE;

/** 시각이 없는 이벤트 하나 때문에 분석을 그만두지 않는다. */
function clock(at: number) {
  const date = new Date(Number.isFinite(at) ? at + 9 * 60 * 60_000 : NaN);
  return Number.isNaN(date.getTime()) ? "--:--:--" : date.toISOString().slice(11, 19);
}

/** 진짜 로그 기록이나 MyBatis가 나눠 찍는 오류의 시작. 날짜만 있는 줄은 본문일 수 있어 넣지 않는다. */
const isRecord = (line: string) => SPRING.test(line) || LEVEL.test(line) || /^### (?:Error|Cause|SQL|The error)/.test(line);
/** 값이 끝나지 않았어도 여기서는 끝난 것으로 본다. */
const isTrace = (line: string) => FRAME.test(line) || CAUSE.test(line) || /^\s*(?:[a-z]\w*\.)+[A-Z]\w*(?:Exception|Error)(?::|\s*$)/.test(line);
/** 라벨 없이 이어지는 오류 문구. 끝을 알 수 없는 본문과 SQL은 여기서도 끝난다. */
const DIAGNOSTIC = /^\s*(?:ERROR|FATAL|WARN(?:ING)?|DETAIL|HINT|Detail|Hint|Position)\b\s*:|^\s*HTTP(?:\/[\d.]+)?[ _]\d{3}\b/;
/** 닫히는 곳을 모르는 XML과 JSON은 이렇게 시작하는 줄에서도 끝난다. */
const isError = (line: string) => DIAGNOSTIC.test(line) || /^\s*Exception in thread\b/.test(line);

const SQL_OPEN = /(?:^|:)\s*(?:select|insert|update|delete|with|values)\s*$|(?:Hibernate|Preparing):\s*$/i;
/** 다음 줄로 이어질 수 있는 토큰으로 끝난 줄과, 이어지는 줄. */
const TOKEN_END = new RegExp(String.raw`\b(?:Bearer|Basic)\s+\S+$|\beyJ[\w.-]+$|(?:${SECRET})["']?\s*[=:]\s*\S+$`, "i");
const TOKEN_REST = /^\s*[^\s가-힣]{4,}\s*$/;

const BODY_LABEL = /(?:\b\w{0,40}(?:body|payload)|본문|전문)\s*[=:]\s*/i;
/** 라벨이 없어도 본문인 것. JSON, XML, URL 인코딩 */
const BODY_START = /[{[]\s*$|[{[]\s*["{[]|(?<![\w.])<(?:\?xml|[A-Za-z][\w:.-]*)(?:\s[^<>]*)?>|(?:%[0-9A-Fa-f]{2}[^\s%]*){2}/;

/** `more`는 버린 뒷부분의 길이. `marker`는 여러 줄을 대신하는 표시, `tail`은 가린 글 뒤에 붙이는 표시라 둘 다 가리지 않는다. */
type Line = { n: number; at: number; line: string; more: number; marker?: true; tail?: string };

/** `depth`만큼 열린 괄호가 이 줄에서 모두 닫히면 그 자리를, 아니면 -1을 준다. `net`은 줄을 지나며 바뀐 깊이, `low`는 닫는 괄호 뒤의 가장 낮은 깊이다. */
function brackets(line: string, depth: number) {
  let quoted = false; // JSON의 글은 줄을 넘지 않는다.
  let net = 0;
  let low = Infinity;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (line[i] === "{" || line[i] === "[") net++;
    else if (line[i] === "}" || line[i] === "]") {
      low = Math.min(low, --net);
      if (depth + net <= 0) return { at: i + 1, net, low };
    }
  }
  return { at: -1, net, low };
}

/** 괄호나 태그가 닫히는 곳을 찾는다. 여러 줄을 이어서 읽는다. */
function closer(start: string) {
  const root = start.match(/^<(?!\?)([A-Za-z][\w:.-]*)/)?.[1];
  if (start[0] === "<") {
    let name = root;
    return (line: string) => {
      name ??= line.match(/<(?!\?)([A-Za-z][\w:.-]*)/)?.[1];
      const at = name ? line.indexOf(`</${name}`) : -1;
      return at < 0 ? -1 : (line.indexOf(">", at) + 1 || line.length);
    };
  }
  if (!/^[{[]/.test(start)) return null;
  let depth = 0;
  return (line: string) => {
    const { at, net } = brackets(line, depth);
    depth += net;
    return at;
  };
}

/** 줄 안에서 본문이 시작하는 곳. 라벨이 있으면 라벨 바로 뒤다. */
function bodyStart(line: string): { at: number } | null {
  const label = line.match(BODY_LABEL);
  if (label) return { at: label.index! + label[0].length };
  const at = line.search(BODY_START);
  if (at < 0) return null;
  // URL 인코딩은 `%` 앞의 글자도 값이다.
  return { at: line[at] === "%" ? line.lastIndexOf(" ", at) + 1 : at };
}

/**
 * 여러 줄에 걸친 값 하나. `end`는 이 줄에서 값이 끝난 자리를, 이어지면 -1을, 이 줄이 값이 아니면 null을 준다.
 * `until`은 값이 닫히는 줄. 그 앞의 줄은 로그 기록이나 오류처럼 생겼어도 값이다. 닫히는 곳을 모르면 -1이다.
 */
type Block = { kind: string; end: (line: string) => number | null; until?: number; body?: { entry: Line; count: number; cut: boolean } };

/** PostgreSQL이 찍는 행의 끝. 뒤에 Spring이 글을 이어 붙이기도 한다. */
const ROW_CLOSE = /\)\.(?:\s*$|;)/;

/** 행이 이 줄에서 닫혔으면 닫는 괄호 뒤의 글, 아니면 null. */
function afterRow(row: string) {
  let depth = 0;
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "(") depth++;
    else if (row[i] === ")" && --depth === 0) return row.slice(i + 1);
  }
  return null;
}

function openBlock(line: string, message: string, i: number, ahead: ReturnType<typeof closings>): Omit<Block, "body"> | null {
  if (/-----BEGIN(?!.*-----END)/.test(line)) return { kind: "값", until: ahead.pem(i), end: (next) => (/-----END/.test(next) ? next.length : -1) };
  // PostgreSQL이 찍는 행은 값에 줄바꿈이 있으면 여러 줄이다. 닫는 괄호로 끝나는 줄까지가 행이다.
  const ROW_END = /\)\.?\s*$/;
  const row = message.match(/Failing row contains\s*(?=\()/i);
  const rest = row && afterRow(message.slice(row.index! + row[0].length));
  if (row && !ROW_CLOSE.test(message) && !(rest !== null && /^\s*(?:$|;)/.test(rest))) {
    // `(1, :) 메모, 둘째`처럼 닫는 괄호 뒤에 쉼표가 또 있으면 괄호는 값의 일부다. 쉼표가 없으면 행이 끝나고 붙은 설명으로 본다.
    const until = rest !== null && !rest.includes(",") ? -1 : ahead.row(i);
    if (until >= 0 || !ROW_END.test(message)) {
      return { kind: "값", until, end: (next) => (DIAGNOSTIC.test(next) ? null : ROW_END.test(next) ? next.length : -1) };
    }
  }
  const label = endsWithLabel(message.slice(-200));
  if (label) {
    // 바로 다음 줄은 어떤 글자든 값이다. 비밀 값은 그 뒤에도 이어질 수 있다.
    let seen = false;
    return {
      kind: "값",
      end: (next) => {
        if (seen) return label === "비밀" && TOKEN_REST.test(next) && !DIAGNOSTIC.test(next) ? -1 : null;
        seen = next.trim() !== "";
        return -1;
      },
    };
  }
  const loose = (next: string) => (DIAGNOSTIC.test(next) ? null : -1);
  if (findSql(message.slice(0, MAX_LINE)) >= 0 || SQL_OPEN.test(message)) return { kind: "SQL", end: loose };
  if (/\bParameters:\s/.test(message)) return { kind: "값", end: loose };
  // 따옴표가 열린 채 끝났다.
  if ((message.match(/"/g)?.length ?? 0) % 2) return { kind: "값", end: (next) => (next.includes('"') ? next.length : -1) };
  if (TOKEN_END.test(message.slice(-MAX_LINE))) return { kind: "값", end: (next) => (TOKEN_REST.test(next) && !DIAGNOSTIC.test(next) ? -1 : null) };
  return null;
}

/**
 * 여러 줄에 걸친 본문, SQL, 비밀 값, 글을 표시 하나로 바꾼다.
 * 줄을 고르고 나면 시작이 어디였는지 알 수 없어 고르기 전에 한다. 자르기 전의 줄 전체를 본다.
 * 본문은 괄호나 태그가 닫히면 끝난다. 그 뒤의 오류는 진짜 로그라 남긴다. 닫히기 전에는 로그처럼 생긴 줄도 고객이 적은 값일 수 있다.
 * `strict`이면 본문 안에 있는 스택 모양의 글도 본문으로 본다. 그 글로 소스 파일을 고르지 않게 한다.
 */
function foldBlocks(lines: Line[], strict = false) {
  const out: Line[] = [];
  let block: Block | null = null;
  let fold: { marker: Line; count: number } | null = null;

  const ahead = closings(lines);

  for (const [i, entry] of lines.entries()) {
    const head = entry.line.slice(0, MAX_LINE); // 정규식이 읽는 길이를 묶는다.
    const until: number = block?.until ?? -1;
    if (block && i > until && (isRecord(head) || (isTrace(head) && !(strict && block.body && FRAME.test(head))) || (block.body?.cut && isError(head)))) block = null;
    if (block) {
      const found = block.end(entry.line);
      const end = i > until ? found : i < until ? -1 : found === null || found < 0 ? entry.line.length : found;
      if (end !== null) {
        if (block.body) block.body.entry.tail = `(본문 ${++block.body.count}줄 생략)`;
        else {
          if (!fold) {
            fold = { marker: { ...entry, marker: true }, count: 0 };
            out.push(fold.marker);
          }
          fold.marker.line = `(${block.kind} ${++fold.count}줄 생략)`;
        }
        if (end < 0) continue;
        block = null;
        fold = null;
        const rest = entry.line.slice(end).replace(/^[\s,;)\]}"']+/, "");
        if (!rest || (strict && FRAME.test(rest))) continue;
        entry.line = rest;
      }
    }
    block = null;
    fold = null;
    out.push(entry);

    const spring = head.match(SPRING);
    const from = spring ? head.length - spring[3].length : 0;
    const message = entry.line.slice(from);
    const start = bodyStart(message);
    if (start) {
      const body = message.slice(start.at);
      const close = closer(body);
      const closed = close?.(body) ?? -1;
      const encoded = /%[0-9A-Fa-f]{2}/;
      // 라벨만 있거나 URL 인코딩이면 끝을 알 수 없다.
      const end = close ?? (body.trim() === "" ? unlabeled() : encoded.test(body) ? (next: string) => (encoded.test(next) ? -1 : null) : null);
      if (closed < 0 && end) {
        entry.line = entry.line.slice(0, from + start.at);
        entry.more = 0;
        entry.tail = "(본문 1줄 생략)";
        // XML과 JSON만이다. `<a/>`는 정상 본문의 가운데 줄일 수 있어 오류 문구에서 끝내지 않는다.
        const cut = (close !== null || body.trim() === "") && !/^<[^<>]*\/>/.test(body);
        block = { kind: "본문", end, until: ahead.body(i, body), body: { entry, count: 1, cut } };
        continue;
      }
    }
    block = openBlock(head, message, i, ahead);
  }
  return out;
}

/** 값이 닫히는 줄을 이만큼까지만 찾는다. */
const MAX_AHEAD = 2_000;
/** 행은 값마다 64바이트까지만 찍혀 길지 않다. */
const MAX_ROW = 100;

/** `from`번째 줄에서 시작한 값이 닫히는 줄을 찾는다. 없으면 -1. 줄마다 한 번만 읽어 두어, 닫히지 않는 값이 많아도 느려지지 않는다. `from`은 줄어들지 않는다. */
function closings(lines: Line[]) {
  /** 오름차순 목록에서 `from`이나 그 뒤의 첫 줄. */
  const after = (list: number[]) => {
    let at = 0;
    return (from: number, limit: number) => {
      while (list[at] < from) at++;
      return list[at] < from + limit ? list[at] : -1;
    };
  };
  const matching = (test: (line: string) => boolean) => {
    let find: ReturnType<typeof after> | undefined;
    return (from: number, limit: number) => (find ??= after(lines.flatMap(({ line }, i) => (test(line) ? i : []))))(from, limit);
  };
  const pem = matching((line) => line.includes("-----END"));
  const row = matching((line) => ROW_CLOSE.test(line) && !FRAME.test(line));

  const depths: { net: number; low: number }[] = [];
  let tags: Map<string, ReturnType<typeof after>> | undefined;
  function tag(name: string) {
    if (!tags) {
      const lists = new Map<string, number[]>();
      for (const [i, { line }] of lines.entries()) {
        for (const [, name] of line.matchAll(/<\/([\w:.-]+)/g)) {
          const list = lists.get(name) ?? [];
          if (list.at(-1) !== i) list.push(i);
          lists.set(name, list);
        }
      }
      tags = new Map([...lists].map(([name, list]) => [name, after(list)]));
    }
    return tags.get(name);
  }

  /** 줄마다 그 줄이 든 로그 기록의 첫 줄. */
  let records: number[] | undefined;
  const recordOf = (at: number) => {
    if (!records) {
      let last = -1;
      records = lines.map(({ line }, i) => (isRecord(line.slice(0, MAX_LINE)) ? (last = i) : last));
    }
    return records[at];
  };
  /** 기록마다, 그 안에서 처음 나온 태그가 여는 것인 이름. */
  const opened = new Map<number, Map<string, boolean>>();
  /** `at`번째 줄의 닫는 태그가 `from` 뒤의 새 기록에서 연 것인지. 그러면 `from`의 본문은 잘린 것이다. */
  function isOther(name: string, from: number, at: number) {
    const record = recordOf(at);
    if (record <= from) return false;
    let first = opened.get(record);
    if (!first) {
      opened.set(record, (first = new Map()));
      for (let i = record; i < lines.length && recordOf(i) === record; i++) {
        // `<order@example.com>`은 태그가 아니다.
        for (const [, close, open] of lines[i].line.matchAll(/<(?:\/([\w:.-]+)|([A-Za-z][\w:.-]*)(?=[\s/>]|$))/g)) {
          if (!first.has(close ?? open)) first.set(close ?? open, !close);
        }
      }
    }
    return first.get(name) === true;
  }

  return {
    pem: (from: number) => pem(from + 1, MAX_AHEAD),
    row: (from: number) => row(from + 1, MAX_ROW),
    body(from: number, body: string) {
      const last = Math.min(lines.length, from + MAX_AHEAD);
      let i = from + 1;
      let start = body.trimStart();
      let depth = 0;
      if (start) depth = brackets(start, 0).net;
      else {
        // 라벨만 있으면 다음 줄에서 시작한다.
        while (i < last && !lines[i].line.trim()) i++;
        start = lines[i]?.line.trimStart() ?? "";
      }
      if (start[0] === "<") {
        const root = (line?: string) => line?.match(/<(?!\?)([A-Za-z][\w:.-]*)/)?.[1];
        let name = root(start);
        // XML 선언만 남기고 잘렸으면 다음 기록의 태그를 이 본문의 것으로 보지 않는다.
        for (let at = i; !name && at < i + 20 && at < lines.length && recordOf(at) <= from; at++) name = root(lines[at].line);
        const at = (name && tag(name)?.(i, MAX_AHEAD)) || -1;
        return name && at >= 0 && isOther(name, from, at) ? -1 : at;
      }
      if (!/^[{[]/.test(start)) return -1;
      for (; i < last; i++) {
        const { net, low } = (depths[i] ??= brackets(lines[i].line, Infinity));
        if (depth + low <= 0) return i;
        depth += net;
      }
      return -1;
    },
  };
}

/** 라벨 다음 줄에서 시작하는 본문. 괄호나 태그로 시작하면 닫힐 때까지, 아니면 오류 문구가 나올 때까지다. */
function unlabeled(): Block["end"] {
  let close: ReturnType<typeof closer> | undefined;
  return (line) => {
    if (close === undefined) {
      if (line.trim() === "") return -1;
      close = closer(line.trimStart());
    }
    if (close) return close(line);
    return DIAGNOSTIC.test(line) ? null : -1;
  };
}

/** 보이지 않는 글자는 여기서 뺀다. 여러 줄에 걸친 값을 찾은 뒤에 빼면 `password\0=`이 라벨로 보이지 않는다. */
const toLines = (events: LogEvent[]): Line[] =>
  events
    .flatMap(({ at, message }) =>
      message
        .replace(/\r?\n$/, "")
        .split(/\r?\n/)
        .map((line) => ({ at, line })),
    )
    .map((entry, i) => ({ ...entry, line: plainText(entry.line.replace(COLOR, "").replace(CONTROL, "")), n: i + 1, more: 0 }));

/** 본문, SQL, 비밀 값처럼 생략하는 글을 뺀 줄. 가리지 않은 글이라 밖으로 내보내지 않는다. */
export const unfolded = (events: LogEvent[]) => foldBlocks(toLines(events), true).map(({ line }) => line);

/** 앞과 뒤를 번갈아 고른다. 줄이 넘쳐도 처음 난 오류와 마지막 오류가 모두 남는다. */
const fromBothEnds = (list: number[]) =>
  list.map((_, i) => (i % 2 ? list[list.length - 1 - (i >> 1)] : list[i >> 1]));

function toLogLine({ n, at, line, more, marker, tail = "" }: Line): LogLine {
  if (marker) return { n, time: clock(at), text: line };
  const head = line.slice(0, MAX_LINE);
  const [, level = head.match(LEVEL)?.[1], logger, message = head] = head.match(SPRING) ?? [];
  const text = maskLine(line.slice(head.length - message.length), more).toWellFormed() + tail;
  return { n, time: clock(at), ...(level && { level }), ...(logger && { logger: maskLogger(logger) }), text };
}

/**
 * 로그에서 원인을 찾는 데 필요한 줄만 골라 가린다. 줄 번호는 원래 로그의 것이다.
 * 진짜 이유가 ERROR보다 앞선 WARN에 있을 수 있어 둘을 같게 보고, 앞 줄도 함께 남긴다.
 */
export function trimLog(events: LogEvent[]) {
  const raw = foldBlocks(toLines(events)).map((entry) => ({
    ...entry,
    // 어차피 앞만 보므로 뒤는 버린다.
    line: entry.line.slice(0, KEEP),
    more: entry.more + Math.max(0, entry.line.length - KEEP),
  }));
  const heads = raw.map(({ line, tail = "" }) => line.slice(0, MAX_LINE) + tail);

  /** `i`번째 앞까지의 스택 줄 수. */
  const frames = [0];
  for (const line of heads) frames.push(frames.at(-1)! + (FRAME.test(line) ? 1 : 0));

  const rank = new Map<number, number>();
  const pick = (i: number, value: number) => {
    if (heads[i]?.trim() && !FRAME.test(heads[i])) rank.set(i, Math.min(value, rank.get(i) ?? 9));
  };
  let bad = false;
  let jobs = 0;
  heads.forEach((line, i) => {
    const level = line.match(SPRING)?.[1] ?? line.match(LEVEL)?.[1];
    // 등급이 없는 줄은 앞줄에 이어지는 예외 메시지다. 등급을 모르는 새 기록이면 앞줄과 상관없다.
    if (level || /^\[?\d{4}-\d\d-\d\d[T ]\d/.test(line)) bad = level ? BAD.test(level) : false;
    if (CAUSE.test(line) || (JOB.test(line) && jobs++ < 10)) pick(i, 0);
    else if (bad || EXCEPTION.test(line)) pick(i, 1);
    if (level && bad) for (let before = 1; before <= 5; before++) pick(i - before, 2);
    if (i < 5 || i >= raw.length - 15) pick(i, i >= raw.length - 3 ? 0 : 2);
  });

  const picked = new Map<number, LogLine>();
  let left = MAX_CHARS;
  for (const wanted of [0, 1, 2]) {
    let misses = 0;
    const indexes = [...rank].filter(([, value]) => value === wanted).map(([i]) => i).sort((a, b) => a - b);
    for (const i of fromBothEnds(indexes)) {
      if (left < 200) break;
      const line = toLogLine(raw[i]);
      const cost = line.text.length + (line.logger?.length ?? 0) + LINE_COST;
      // 자리가 모자라면 짧은 줄을 몇 개 더 찾아 보고 그만둔다. 줄을 모두 가려 보면 오래 걸린다.
      if (cost > left) {
        if (++misses > 20) break;
        continue;
      }
      left -= cost;
      picked.set(i, line);
    }
  }

  const count = (n: number) => n.toLocaleString("ko-KR");
  const write = () => {
    const out: string[] = [];
    let next = 0;
    const skip = (to: number) => {
      const stack = frames[to] - frames[next];
      const others = to - next - stack;
      const found = [stack > 0 && `스택 ${count(stack)}줄`, others > 0 && `다른 줄 ${count(others)}줄`];
      if (to > next) out.push(`(${found.filter(Boolean).join(", ")} 생략)`);
    };
    for (const [i, { n, time, level, logger, text }] of [...picked].sort(([a], [b]) => a - b)) {
      skip(i);
      out.push([n, time, level, logger && `${logger}:`, text].filter(Boolean).join(" "));
      next = i + 1;
    }
    skip(raw.length);
    return out.join("\n");
  };
  let text = write();
  // 위의 어림이 틀려도 한도를 넘지 않는다. 나중에 고른, 덜 중요한 줄부터 뺀다.
  while (text.length > MAX_CHARS && picked.size) {
    picked.delete([...picked.keys()].at(-1)!);
    text = write();
  }
  return { lines: [...picked.values()].sort((a, b) => a.n - b.n), text };
}
