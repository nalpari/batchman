// 지난 실패 실행 하나로 원인 분석을 시험한다. 앱과 같은 코드로 로그를 읽고, 가리고, AI에 묻는다.
// DB와 화면은 건드리지 않는다. 가리지 않은 로그, 키, 설정값은 찍지 않는다. 쓰는 법은 okf/development/ai-analysis.md에 있다.
import { registerHooks } from "node:module";
import { parseArgs } from "node:util";

// 앱의 코드는 Next가 묶는 것을 전제로 확장자와 `@/`를 쓴다. Node가 찾을 수 있는 주소로 바꾼다.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (/^\.\.?\/(?!.*\.\w+$)/.test(specifier) && context.parentURL?.endsWith(".ts")) return next(`${specifier}.ts`, context);
    if (/^next\/\w+$/.test(specifier)) return next(`${specifier}.js`, context);
    return next(specifier, context);
  },
});

const USAGE = `사용법: pnpm analyze:try <태스크 ID> [--at <실행이 멈춘 시각>] [--commit <이미지 태그>] [--env qd|qa|live]
  예: pnpm analyze:try 0123456789abcdef0123456789abcdef --at 2026-01-02T14:05:07+09:00
  --env를 빼면 QA의 실행을 봅니다.
  --at을 빼면 지난 14일의 로그에서 찾아 오래 걸릴 수 있습니다.
  저장소를 연결해 뒀으면 코드도 봅니다. --commit을 빼면 기본 브랜치의 최신 커밋을 봅니다.
  한 번 돌릴 때마다 OpenRouter에 실제로 물어 비용이 듭니다.`;
const HOUR = 60 * 60_000;

const print = (title, text) => console.log(`\n── ${title} ──\n${text}`);
const count = (n) => n.toLocaleString("ko-KR");
function stop(text) {
  console.error(`\n${text}`);
  process.exitCode = 1;
}

function readArgs() {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { at: { type: "string" }, commit: { type: "string" }, env: { type: "string", default: "qa" } } });
    const at = values.at === undefined ? null : Date.parse(values.at);
    if (positionals.length !== 1 || !/^[\w-]{1,64}$/.test(positionals[0]) || Number.isNaN(at)) return null;
    return { id: positionals[0], at, commit: values.commit ?? null, env: values.env };
  } catch {
    return null;
  }
}

async function main() {
  const args = readArgs();
  if (!args) return stop(USAGE);
  const { accountOf, findEnv, missingVars } = await import("../src/lib/envs.ts");
  const env = findEnv(args.env);
  if (!env) return stop(USAGE);
  const missing = missingVars(env);
  if (missing.length) return stop(`.env.local에 이 값이 없거나 틀렸습니다: ${missing.join(", ")}`);

  const { ANALYZE_LIMIT, connectedSource, readLog } = await import("../src/lib/analyze.ts");
  const { checkAws, currentLogin, stateOf } = await import("../src/lib/aws.ts");
  const { checkKey, diagnose, DiagnoseError } = await import("../src/lib/openrouter.ts");
  const { REPO_KINDS } = await import("../src/lib/repo-client.ts");
  const { sourceText } = await import("../src/lib/source.ts");
  const { trimLog } = await import("../src/lib/trim-log.ts");
  const { within } = await import("../src/lib/within.ts");
  const deadline = Date.now() + ANALYZE_LIMIT;
  const signal = AbortSignal.timeout(ANALYZE_LIMIT);

  let events;
  let reader;
  try {
    const { name, source, otherAccount } = currentLogin(undefined, env);
    if (!name) return stop("batchman에서 AWS 연결을 끊어 두었습니다. 화면에서 다시 연결한 뒤 실행하세요.");
    if (otherAccount) return stop("이 환경은 다른 AWS 계정이라 Key 로그인으로는 볼 수 없습니다. 화면에서 SSO로 로그인한 뒤 실행하세요.");
    // 계정을 정했으면 그 계정인 것이 확인됐을 때만 읽는다.
    const state = accountOf(env) ? await checkAws(source, env) : "connected";
    if (state !== "connected") {
      const why = {
        mismatch: `연결한 AWS 계정이 이 환경에 정한 계정(BATCH_${env.key.toUpperCase()}_ACCOUNT)과 다릅니다. 프로필을 확인하세요.`,
        disconnected: "AWS 로그인이 없거나 풀렸습니다. SSO로 로그인한 뒤 다시 하세요.",
        failed: "AWS 계정을 확인하지 못했습니다. 네트워크와 AWS_REGION을 확인하고 다시 하세요.",
      };
      return stop(why[state]);
    }
    console.log(`${env.name} 로그를 찾는 중...`);
    const stopped = args.at ?? Date.now();
    // 스트림은 끝날 때 찍히는 줄로도 찾을 수 있어, 멈춘 시각을 알면 그 앞 두 시간만 본다.
    const started = stopped - (args.at === null ? 14 * 24 * HOUR : 2 * HOUR);
    const [started_at, stopped_at] = [started, stopped].map((time) => new Date(time).toISOString());
    reader = connectedSource();
    events = await within(signal, readLog(env, source, { task_id: args.id, started_at, stopped_at }, signal));
  } catch (error) {
    // 오류 원문에는 계정 번호나 설정값이 들어 있을 수 있어 이름만 찍는다.
    const hint = stateOf(error) === "disconnected" ? "AWS 로그인이 없거나 풀렸습니다. SSO로 로그인한 뒤 다시 하세요." : "권한, 네트워크, 로그 그룹 설정을 확인하세요.";
    return stop(`로그를 읽지 못했습니다 (${error?.name ?? "알 수 없음"}). ${hint}`);
  }
  if (!events) return stop("이 태스크의 로그를 찾지 못했습니다. 태스크 ID와 --at을 확인하세요. 보관 기간이 지났을 수도 있습니다.");

  const log = trimLog(events);
  const raw = events.map(({ message }) => message.replace(/\r?\n$/, ""));
  const lines = raw.reduce((sum, message) => sum + message.split("\n").length, 0);
  const chars = raw.reduce((sum, message) => sum + message.length, 0);
  print("크기", `읽은 로그: ${count(lines)}줄, ${count(chars)}자\nAI에 보내는 글: ${count(log.lines.length)}줄, ${count(log.text.length)}자`);
  print("AI에 보내는 글 (*는 가린 글자, 비밀 값은 길이와 상관없이 ***)", log.text);
  if (log.lines.length === 0) return stop("분석할 줄이 없습니다.");

  const found = reader ? await reader.read(events, args.commit, signal) : null;
  const repo = found && `${REPO_KINDS[found.kind]} · ${found.repo}`;
  if (found?.ref) {
    const base = found.built ? "--commit으로 찾은 커밋" : "기본 브랜치의 최신 커밋. 실행한 코드와 줄 번호가 다를 수 있음";
    print("AI에 보내는 소스 (비밀 값은 ***)", `저장소: ${repo}\n기준: 커밋 ${found.ref} (${base})\n\n${sourceText(found)}`);
  } else print("AI에 보내는 소스", repo ? `없음. ${repo}에서 이 로그의 코드를 찾지 못했습니다.` : "없음. 연결한 저장소가 없습니다.");

  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) return stop("OPENROUTER_API_KEY가 없어 AI에 묻지 않았습니다. .env.local에 넣고 다시 하세요.");
  const state = await checkKey(key, signal);
  if (state !== "ok") {
    const why = { key: "키가 거절됐습니다", credit: "쓸 수 있는 잔액이 없습니다", unknown: "키를 확인하지 못했습니다" }[state];
    return stop(`OpenRouter: ${why}. AI에 묻지 않았습니다.`);
  }

  console.log("\nAI에 묻는 중...");
  const used = [];
  const usage = () => {
    const sum = (name) => used.reduce((total, one) => total + (typeof one?.[name] === "number" ? one[name] : 0), 0);
    if (!used.some((one) => typeof one?.prompt_tokens === "number")) return "사용량: 응답에 없음";
    const cost = used.some((one) => typeof one?.cost === "number") ? `$${Number(sum("cost").toFixed(6))}` : "응답에 없음";
    return `답을 받은 횟수: ${used.length}\n토큰: 입력 ${count(sum("prompt_tokens"))}, 출력 ${count(sum("completion_tokens"))}\n비용: ${cost}`;
  };
  // 답은 이미 비밀 값을 가린 것이다.
  const printDropped = (dropped) => dropped.length && print("다시 실행하라는 말이나 위험한 지시로 보고 뺀 문장", dropped.map(({ where, text, rule }) => `- ${where}: ${text} (규칙: ${rule})`).join("\n"));
  try {
    const { model, title, points, unknowns, confirmed, prompt, dropped, unverified } = await diagnose(key, { ...log, source: found, connected: reader?.connected }, signal, deadline, (one) => used.push(one));
    const list = (items) => items.map((item) => `- ${item}`).join("\n") || "- 없음";
    print("AI의 답 (확인을 통과한 것)", `원인: ${title}\n${list(points.map(({ text, lines }) => `${text} (근거 ${lines.join(", ")}번 줄)`))}`);
    if (confirmed) print("확인한 점", list(confirmed.map(({ text, refs }) => `${text} (${refs.map(({ file, line }) => `${file}:${line}`).join(", ")})`)));
    else print("로그로 확인하지 못한 점", list(unknowns));
    if (unverified?.given === 0) console.log("모델이 확인한 점을 주지 않음");
    if (unverified?.items.length) {
      const why = unverified.items.map(({ text, refs }) => `- ${text} → ${refs.join(", ") || "근거를 적지 않음"}`).join("\n");
      print("버린 확인한 점", `근거 파일이나 줄이 보낸 소스에 없음: ${unverified.items.length}건 (모델이 준 것 ${unverified.given}건)\n${why}`);
    }
    print("수정 프롬프트", prompt);
    printDropped(dropped);
    print("모델과 사용량", `모델: ${model}\n${usage()}`);
  } catch (error) {
    const WHY = {
      withheld: "AI의 답에 다시 실행하라는 말이 있어 보류했습니다.",
      invalid: "AI의 답에서 로그로 확인되는 원인을 찾지 못했습니다.",
      refused: "AI가 이 로그를 받지 않았습니다.",
      key: "키가 거절됐습니다.",
      credit: "쓸 수 있는 잔액이 없습니다.",
    };
    const reason = error instanceof DiagnoseError ? error.reason : "failed";
    if (error instanceof DiagnoseError) printDropped(error.dropped);
    print("모델과 사용량", usage());
    stop(`분석하지 못했습니다 (${reason}). ${WHY[reason] ?? "AI가 제때 답하지 않았거나 오류를 돌려줬습니다."}`);
  }
}

await main().catch((error) => stop(`실행하지 못했습니다 (${error?.name ?? "알 수 없음"}).`));
