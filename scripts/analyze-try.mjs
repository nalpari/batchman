// 지난 실패 실행 하나로 원인 분석을 시험한다. 앱과 같은 코드로 로그를 읽고, 가리고, AI에 묻는다.
// DB와 화면은 건드리지 않는다. 가리지 않은 로그와 설정값은 찍지 않는다. 쓰는 법은 okf/development/ai-analysis.md에 있다.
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
  CODE_REPO를 적었거나 저장소를 연결해 뒀으면 코드도 봅니다. --commit을 빼면 기본 브랜치의 최신 커밋을 봅니다.
  batchman의 설정에서 고른 AI에 실제로 물어, 그 구독의 한도를 씁니다.`;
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
  const { varsOf } = await import("../src/lib/env-vars.ts");
  const { accountOf, findEnv, missingVars } = await import("../src/lib/envs.ts");
  const vars = varsOf(process.env);
  const env = findEnv(args.env);
  if (!env) return stop(USAGE);
  const missing = missingVars(env, vars);
  if (missing.length) return stop(`.env.local에 이 값이 없거나 틀렸습니다: ${missing.join(", ")}`);

  const { ANALYZE_LIMIT, connectedSource, readLog } = await import("../src/lib/analyze.ts");
  const { checkAws, currentLogin, stateOf } = await import("../src/lib/aws.ts");
  const { readAi } = await import("../src/lib/ai-choice.ts");
  const { AIS, modelName } = await import("../src/lib/ai-models.ts");
  const { checkAi } = await import("../src/lib/ai-programs.ts");
  const { diagnose, DiagnoseError } = await import("../src/lib/diagnose.ts");
  const { REPO_KINDS } = await import("../src/lib/repo-client.ts");
  const { sourceText } = await import("../src/lib/source.ts");
  const { trimLog } = await import("../src/lib/trim-log.ts");
  const { within } = await import("../src/lib/within.ts");
  const deadline = Date.now() + ANALYZE_LIMIT;
  const signal = AbortSignal.timeout(ANALYZE_LIMIT);

  let events;
  let reader;
  try {
    const { name, source, profiles } = currentLogin(accountOf(env, vars));
    if (profiles === "none") return stop("이 환경의 AWS 계정에 맞는 SSO 프로필이 이 PC에 없습니다. aws configure sso로 만들거나, batchman에서 이 환경을 보며 Key로 로그인한 뒤 다시 하세요.");
    if (!name && profiles === "many") return stop("이 환경의 AWS 계정에 맞는 SSO 프로필이 여러 개입니다. batchman 화면에서 하나로 로그인한 뒤 실행하세요.");
    if (!name) return stop("batchman에서 이 환경의 AWS 연결을 끊어 두었습니다. 화면에서 이 환경을 보며 다시 연결한 뒤 실행하세요.");
    // 이 환경의 계정인 것이 확인됐을 때만 읽는다.
    const state = await checkAws(source, { account: accountOf(env, vars), region: vars("AWS_REGION") });
    if (state !== "connected") {
      const why = {
        mismatch: "로그인한 것이 이 환경과 다른 AWS 계정입니다. batchman 화면에서 이 환경의 계정으로 로그인하세요.",
        disconnected: "AWS 로그인이 없거나 풀렸습니다. batchman에서 이 환경을 보며 로그인한 뒤 다시 하세요.",
        failed: "AWS 계정을 확인하지 못했습니다. 네트워크와 AWS_REGION을 확인하고 다시 하세요.",
      };
      return stop(why[state]);
    }
    console.log(`${env.name} 로그를 찾는 중...`);
    const stopped = args.at ?? Date.now();
    // 스트림은 끝날 때 찍히는 줄로도 찾을 수 있어, 멈춘 시각을 알면 그 앞 두 시간만 본다.
    const started = stopped - (args.at === null ? 14 * 24 * HOUR : 2 * HOUR);
    const [started_at, stopped_at] = [started, stopped].map((time) => new Date(time).toISOString());
    reader = connectedSource(vars);
    events = await within(signal, readLog(env, vars, source, { task_id: args.id, started_at, stopped_at }, signal));
  } catch (error) {
    // 오류 원문에는 계정 번호나 설정값이 들어 있을 수 있어 이름만 찍는다.
    const hint = stateOf(error) === "disconnected" ? "AWS 로그인이 없거나 풀렸습니다. batchman에서 이 환경을 보며 로그인한 뒤 다시 하세요." : "권한, 네트워크, 로그 그룹 설정을 확인하세요.";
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
  } else print("AI에 보내는 소스", repo ? `없음. ${repo}에서 이 로그의 코드를 찾지 못했습니다.` : "없음. 보는 저장소가 없습니다. CODE_REPO도 연결한 저장소도 없거나, 설정에서 코드 보기를 껐습니다.");

  const { choice } = readAi();
  if (!choice) return stop("AI를 고르지 않아 묻지 않았습니다. batchman의 설정에서 고르고 다시 하세요.");
  const { name } = AIS.find(({ id }) => id === choice.ai);
  const state = await checkAi(choice.ai, signal);
  if (state !== "ok") {
    const why = { install: `이 PC에서 ${name} 프로그램을 찾지 못했습니다`, login: `${name}에 구독 계정으로 로그인되어 있지 않습니다. API 키로 로그인한 것은 쓰지 않습니다`, unknown: `${name}의 상태를 확인하지 못했습니다` }[state];
    return stop(`${why}. AI에 묻지 않았습니다.`);
  }

  console.log(`\n${modelName(choice)}에 묻는 중...`);
  const asked = Date.now();
  const spent = () => `모델: ${modelName(choice)}\n걸린 시간: ${Math.round((Date.now() - asked) / 1000)}초`;
  // 답은 이미 비밀 값을 가린 것이다.
  const printDropped = (dropped) => dropped.length && print("다시 실행하라는 말이나 위험한 지시로 보고 뺀 문장", dropped.map(({ where, text, rule }) => `- ${where}: ${text} (규칙: ${rule})`).join("\n"));
  try {
    const { title, points, unknowns, confirmed, prompt, dropped, unverified } = await diagnose(choice, { ...log, source: found, connected: reader?.connected }, signal, deadline);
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
    print("모델과 시간", spent());
  } catch (error) {
    const WHY = {
      withheld: "AI의 답에 다시 실행하라는 말이 있어 보류했습니다.",
      invalid: "AI의 답에서 로그로 확인되는 원인을 찾지 못했습니다.",
      refused: "AI가 이 로그를 받지 않았습니다.",
      key: "AI 로그인이 풀렸습니다.",
      credit: "AI 구독의 한도가 찼습니다.",
    };
    const reason = error instanceof DiagnoseError ? error.reason : "failed";
    if (error instanceof DiagnoseError) printDropped(error.dropped);
    print("모델과 시간", spent());
    stop(`분석하지 못했습니다 (${reason}). ${WHY[reason] ?? "AI가 제때 답하지 않았거나 오류를 돌려줬습니다."}`);
  }
}

await main().catch((error) => stop(`실행하지 못했습니다 (${error?.name ?? "알 수 없음"}).`));
