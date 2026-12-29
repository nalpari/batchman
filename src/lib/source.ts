import { SECRET } from "./mask-log";
import { type RepoClient, type RepoKind, RepoError } from "./repo-client";
import { type LogEvent, unfolded } from "./trim-log";
import { within } from "./within";

/** 소스 한 조각. `marks`는 스택에 적힌 줄. */
export type Excerpt = { file: string; start: number; lines: string[]; marks: number[] };
/** 참조한 저장소. `ref`는 본 커밋이고, 로그의 코드를 하나도 가져오지 못했으면 null. `built`는 실행한 이미지의 커밋인지. */
export type SourceRef = { kind: RepoKind; repo: string; ref: string | null; built: boolean };
export type Source = SourceRef & { excerpts: Excerpt[] };

/** 오류가 난 줄의 앞뒤로 이만큼만 가져온다. */
const AROUND = 20;
const MAX_MARKS = 4;
/** AI에 보내는 소스의 최대 길이. */
export const MAX_SOURCE_CHARS = 12_000;
const MAX_WIDTH = 200;
/** 실행 하나의 소스를 읽는 데 쓰는 최대 시간. 넘으면 로그만 보고 분석한다. */
const LIMIT = 30_000;

/** `at com.sample.A$B.run(A.java:38)`. 자바 모듈 이름은 버린다. */
const FRAME = /^\s*at\s+(?:[\w.@-]*\/{1,2})?((?:[A-Za-z_]\w*\.)+)[A-Za-z_$][\w$]*\.[\w$<>]+\((\w+\.(?:java|kt|groovy|scala)):([1-9]\d{0,5})\)/;
/** 저장소에 있을 리 없는 라이브러리. 찾아보는 횟수를 아낀다. */
const LIBRARY =
  /^(?:java|javax|jakarta|jdk|sun|kotlin|kotlinx|scala|groovy|reactor|lombok|(?:com\.(?:sun|zaxxer|fasterxml|google|mysql)|org\.(?:springframework|apache|hibernate|postgresql|slf4j|mybatis|flywaydb|aspectj|junit|gradle)|io\.(?:netty|micrometer|lettuce)|ch\.qos|software\.amazon|net\.bytebuddy))\./;

type Frame = { path: string; line: number };

/**
 * 예외마다 가장 안쪽 줄부터 번갈아 고른다. 진짜 원인은 겉의 예외에도, 안의 예외에도 있을 수 있다.
 * 요청이나 응답의 본문 안에 있는 글은 스택처럼 생겼어도 보지 않는다.
 */
function framesOf(events: LogEvent[]) {
  const traces: Frame[][] = [];
  let open: Frame[] | null = null;
  for (const line of unfolded(events)) {
    if (!/^\s*at\s/.test(line.slice(0, 200))) {
      open = null;
      continue;
    }
    const [, pack, file, number] = line.slice(0, 500).match(FRAME) ?? [];
    if (!open) traces.push((open = []));
    if (pack && !LIBRARY.test(pack)) open.push({ path: `${pack.replaceAll(".", "/")}${file}`, line: Number(number) });
  }
  const depth = Math.max(0, ...traces.map((trace) => trace.length));
  const ordered = Array.from({ length: Math.min(depth, 30) }, (_, i) => traces.flatMap((trace) => trace[i] ?? [])).flat();
  return [...new Map(ordered.map((frame) => [`${frame.path}:${frame.line}`, frame])).values()];
}

/** 소스에서 찾는 비밀의 이름. 로그보다 넓게 보고, 암호화 키의 이름도 넣는다. */
const NAME = `${SECRET}|[_-]key(?![a-z])|(?:aes|des|rsa|enc|encrypt(?:ion)?|decrypt(?:ion)?|crypto?|cipher|hmac|hash|sign(?:ing)?|master|shared|service|auth|jwt|licen[sc]e)[._-]?key|(?:api|access|private|payment|pay|client|secret)\\.(?:key|secret)|pw(?![a-z])`;
const KEYS = new RegExp(NAME, "i");
const SHAPES = /\beyJ[\w-]{4,}[\w.-]*|\b(?:AKIA|ASIA)[A-Z0-9]{8,}|\b(?:sk|pk|rk|ck|gh[a-z]|github_pat|xox[a-z])[-_][\w-]{8,}|\b(?:Bearer|Basic)\s+[^\s"']+/g;
const shapes = (text: string) => text.replace(/(:\/\/[^\s/:@"']*:)[^\s/@"']+(?=@)/g, "$1***").replace(SHAPES, "***");
/** 글자 상수나 주석 안의 `password=…`, `"clientSecret":"…"`, `<password>…`. */
const PAIR = new RegExp(String.raw`((?:${NAME})[\w-]*(?:\\*["'])?\]?\s*[=:>]+\s*)\S.*$`, "i");
/** `int password = 123456`, `setPassword(123456)`. `tokenLength`는 비밀이 아니다. */
const NUMBER = new RegExp(String.raw`((?:${NAME})(\w*)\??\s*(?::\s*\w+\??\s*)?(?:=(?!=)|\())([^;]*)`, "gi");
const MEASURE = /length|len|size|count|max|min|ttl|expir|timeout|seconds|millis|days/i;
const digits = (code: string) => code.replace(/\b\d[\w.]{3,}/g, "***");
const isKey = (text: string) => /^[\w+/=-]{24,}$/.test(text) && /\d/.test(text) && /[A-Za-z]/.test(text);
/** 비밀의 이름과 함께 값으로 보이는 것이 있는지. "토큰이 만료됨"은 아니다. */
function hasValue(text: string) {
  const at = text.search(KEYS);
  return at >= 0 && (PAIR.test(text) || text.slice(at).replace(KEYS, "").split(/[^\x21-\x7e]+/).some((word) => word.length >= 5 && /\d/.test(word) && /[A-Za-z]/.test(word)));
}

/** 글자 상수, 주석, 여러 줄 글의 시작. 마지막은 닫히지 않은 따옴표다. */
const TOKEN = /"""|'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/.*$|\/\*.*?(?:\*\/|$)|(["'].*)$/g;
/** 값이 어디까지인지 알 수 없는 줄을 대신한다. */
const DROPPED = "*** (비밀일 수 있어 줄을 뺌)";
/** 이보다 긴 줄은 비밀의 이름이 있으면 자세히 보지 않고 뺀다. */
const MAX_READ = 1_000;

/**
 * 소스에 적힌 비밀 값을 가린다. 이름과 구조는 고치는 데 필요해 남긴다.
 * 값의 범위가 분명하면 값만, 여러 줄 글이나 닫히지 않은 따옴표처럼 분명하지 않으면 줄 전체를 뺀다. 파일의 처음부터 읽어야 한다.
 */
export function maskSource(lines: string[]) {
  let pem = false;
  let comment = false;
  let block: { quote: string; secret: boolean; last: string } | null = null;
  /** 앞줄에서 비밀의 이름이 나왔는지와, 앞줄이 끝나지 않고 이어지는지. `password =` 다음 줄에 값이 올 수 있다. */
  let named = false;
  let open = false;

  function scan(line: string) {
    let unsure = line.length > MAX_READ && KEYS.test(line);
    let out = "";
    let at = 0;
    if (block) {
      const end = line.indexOf(block.quote);
      const text = end < 0 ? line : line.slice(0, end);
      if (text.trim() && (block.secret || isKey(text.trim()) || hasValue(text) || (KEYS.test(block.last) && /[=:>]\s*$/.test(block.last)))) unsure = true;
      if (text.trim()) block.last = text;
      if (end < 0) return unsure ? DROPPED : line;
      at = end + block.quote.length;
      block = null;
    } else if (comment) {
      const end = line.indexOf("*/");
      if (hasValue(end < 0 ? line : line.slice(0, end))) unsure = true;
      if (named && /^[\s*]*[\x21-\x7e]{4,}[\s*/]*$/.test(line)) unsure = true;
      if (end < 0) {
        named ||= KEYS.test(line);
        return unsure ? DROPPED : line;
      }
      at = end + 2;
      comment = false;
    } else if (/^\s*\*/.test(line) && hasValue(line)) unsure = true;
    out = line.slice(0, at);

    const only = /^\s*(?:$|\/\/|\/\*|\*)/.test(line);
    let seen = named;
    // `"값".equals(password)`, `@Value("값") String password`처럼 이름이 값보다 뒤에 오기도 한다.
    const ahead = KEYS.test(line.slice(at).replace(TOKEN, ""));
    // 비밀의 이름을 적은 주석 다음 줄에 낱말 하나만 있으면 값일 수 있다.
    if (only && named && /^[\s/*]+[\x21-\x7e]{4,}[\s*/]*$/.test(line)) unsure = true;
    const code = (text: string) => {
      const next = (at === 0 && open) || /^\s*[,:=]/.test(text);
      out += seen && next ? digits(text) : text.replace(NUMBER, (all, head, suffix, rest) => (MEASURE.test(suffix) ? all : head + digits(rest)));
      seen ||= KEYS.test(text);
    };
    const token = new RegExp(TOKEN);
    token.lastIndex = at;
    for (let found; (found = token.exec(line)); ) {
      const [text, unclosed] = found;
      code(line.slice(at, found.index));
      at = token.lastIndex;
      if (text === '"""' || text === "'''") {
        const end = line.indexOf(text, at);
        const inside = line.slice(at, end < 0 ? undefined : end);
        if (inside.trim() && (seen || isKey(inside.trim()) || hasValue(inside))) unsure = true;
        out += line.slice(found.index, end < 0 ? undefined : end + 3);
        at = token.lastIndex = end < 0 ? line.length : end + 3;
        if (end < 0) {
          block = { quote: text, secret: seen, last: inside };
          break;
        }
      } else if (text.startsWith("//")) out += hasValue(text) ? "// ***" : text;
      else if (text.startsWith("/*")) {
        comment = text.length < 4 || !text.endsWith("*/");
        out += hasValue(text) ? `/* ***${comment ? "" : " */"}` : text;
      } else if (unclosed) {
        unsure = true;
        out += text;
      } else {
        const [quote, value] = [text[0], text.slice(1, -1)];
        // 빈 글과 설정의 이름은 값이 아니다.
        if (value === "" || /^\$\{[\w.-]+\}$/.test(value)) out += text;
        else if (seen || isKey(value)) out += `${quote}***${quote}`;
        else if (hasValue(value)) out += quote + (PAIR.test(value) ? value.replace(PAIR, "$1***") : "***") + quote;
        else out += ahead ? `${quote}***${quote}` : text;
      }
      seen ||= KEYS.test(text);
    }
    if (!block) code(line.slice(at));

    // 주석만 있는 줄은 앞줄이 이어지는지를 바꾸지 않는다.
    if (only) named = seen;
    else {
      // `String[] API_KEYS = {`는 다음 줄들이 값이다.
      const list = /[=\]]\s*\{\s*$/.test(line);
      named = (list || !/[;{}]\s*$/.test(line)) && ((open && named) || KEYS.test(line));
      open = list || /[=+(,:]\s*$/.test(line);
    }
    return unsure ? DROPPED : out;
  }

  return lines.map((line) => {
    if (/-----BEGIN/.test(line)) pem = true;
    const hidden = pem;
    if (/-----END/.test(line)) pem = false;
    const masked = scan(line); // 뺄 줄이어도 어디까지 읽었는지는 이어 간다.
    return hidden ? DROPPED : shapes(masked);
  });
}

const QUOTED = `"'“”‘’`;
/**
 * AI가 쓴 글에 비밀 값이 옮겨 적혔으면 가린다. 소스와 로그를 가리고 보내지만, 놓친 값이 답을 거쳐 저장되지 않게 한 번 더 본다.
 * 코드가 아닌 문장이라 이름 바로 뒤의 값만 본다.
 */
export const maskSecrets = (text: string) =>
  shapes(text.replace(/-----BEGIN[^]*/, "***"))
    .replace(new RegExp(String.raw`((?:${NAME})[\w-]*["'\])]*\s*(?:=>|[=:])\s*["'\\]*)([^\s,;"'&<>가-힣)\]}]+)`, "gi"), (all, head, value) =>
      /^(?:null|true|false|\*+\W*)$|^[A-Za-z_$][\w$.]*\(/.test(value) ? all : `${head}***`,
    )
    .replace(new RegExp(String.raw`((?:${NAME})[^${QUOTED}\n]{0,20}[${QUOTED}])([^${QUOTED}\n]+)`, "gi"), (all, head, value) => (new RegExp(`^(?:${NAME})$`, "i").test(value) || !/[A-Za-z0-9]/.test(value) ? all : `${head}***`))
    .replace(new RegExp(String.raw`((?:${NAME})[\w-]*(?:\s?값)?[은는이가을를]?\s+)([\x21-\x7e]{5,})`, "gi"), (all, head, value) =>
      /\d/.test(value) && /[A-Za-z]/.test(value) && !/\.(?:java|kt|groovy|scala)|^\w+\(/.test(value) ? `${head}***` : all,
    )
    .replace(new RegExp(`([${QUOTED}])([^${QUOTED}\\s]+)(?=[${QUOTED}])`, "g"), (all, quote, value) => (isKey(value) ? `${quote}***` : all));

const cut = (text: string) => (text.length > MAX_WIDTH ? `${text.slice(0, MAX_WIDTH)}…` : text).toWellFormed();

export const sourceText = ({ excerpts }: Pick<Source, "excerpts">) =>
  excerpts
    .map(({ file, start, lines, marks }) => [`파일 ${file}`, ...lines.map((line, i) => `${start + i}${marks.includes(start + i) ? ">" : "|"} ${line}`)].join("\n"))
    .join("\n\n");

/** 고른 줄의 앞뒤를 자른다. 같은 파일에서 겹치면 하나로 합친다. */
function excerptsOf(marks: { file: string; line: number }[], texts: Map<string, string[]>) {
  const out: Excerpt[] = [];
  for (const file of new Set(marks.map((mark) => mark.file))) {
    const lines = texts.get(file)!;
    for (const line of marks.filter((mark) => mark.file === file).map((mark) => mark.line).sort((a, b) => a - b)) {
      const [start, end] = [Math.max(1, line - AROUND), Math.min(lines.length, line + AROUND)];
      const last = out.at(-1);
      if (last?.file === file && start <= last.start + last.lines.length) {
        last.lines = lines.slice(last.start - 1, end);
        last.marks.push(line);
      } else out.push({ file, start, lines: lines.slice(start - 1, end), marks: [line] });
    }
  }
  return out;
}

/** 여러 실행을 이어서 볼 때 하나를 함께 쓴다. 저장소의 목록을 다시 받지 않는다. `connected`는 처음에 본 연결이 그대로인지. */
export function createSourceReader({ kind, name }: { kind: RepoKind; name: string }, open: () => Promise<RepoClient>, connected: () => boolean = () => true) {
  let client: Promise<RepoClient> | undefined;

  async function read(events: LogEvent[], tag: string | null, signal: AbortSignal): Promise<Source> {
    const none: Source = { kind, repo: name, ref: null, built: false, excerpts: [] };
    const frames = framesOf(events);
    if (frames.length === 0) return none;
    const repo = await (client ??= open());
    const { ref, built } = await repo.resolve(tag, signal);

    const paths = new Map<string, string | null>();
    const texts = new Map<string, string[]>();
    let marks: { file: string; line: number }[] = [];
    let excerpts: Excerpt[] = [];
    for (const { path, line } of frames) {
      if (marks.length >= MAX_MARKS) break;
      if (!paths.has(path)) paths.set(path, await repo.find(ref, path, signal));
      const file = paths.get(path);
      if (!file) continue;
      if (!texts.has(file)) {
        // 앞뒤 줄을 보고 가려야 하므로 자르기 전에 파일 전체를 가린다.
        texts.set(file, maskSource((await repo.read(ref, file, signal)).split(/\r?\n/)).map(cut));
      }
      if (line > texts.get(file)!.length) continue;
      const next = excerptsOf([...marks, { file, line }], texts);
      if (sourceText({ excerpts: next }).length > MAX_SOURCE_CHARS) continue;
      marks = [...marks, { file, line }];
      excerpts = next;
    }
    return excerpts.length ? { kind, repo: name, ref, built, excerpts } : none;
  }

  return {
    connected,
    /** 스택에 적힌 코드의 앞뒤 줄. 찾지 못했거나 저장소가 거절하면 `ref`가 null이고, 연결을 끊거나 바꿨으면 null이다. 멈췄을 때만 던진다. */
    async read(events: LogEvent[], tag: string | null, signal: AbortSignal): Promise<Source | null> {
      const limited = AbortSignal.any([signal, AbortSignal.timeout(LIMIT)]);
      let found: Source = { kind, repo: name, ref: null, built: false, excerpts: [] };
      try {
        if (connected()) found = await within(limited, read(events, tag, limited));
      } catch (error) {
        signal.throwIfAborted();
        client = undefined;
        console.error("소스를 읽지 못함", error instanceof RepoError ? error.reason : "failed");
      }
      if (connected()) return found;
      client = undefined; // 끊은 연결의 토큰을 들고 있지 않는다.
      return null;
    },
  };
}
