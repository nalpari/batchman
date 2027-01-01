import { randomUUID } from "node:crypto";
import { createClient as createTokenClient, type SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { collectEnv } from "../../collector/src/collect.ts";
import { storeWith } from "../../collector/src/store.ts";
import { ANALYZE_LIMIT, cancelAnalyze, redoAnalyze, type RedoResult, startAnalyze } from "./analyze";
import {
  askRecently,
  checkAws,
  credentialsFor,
  currentLogin,
  forgetAws,
  isSeen,
  NETWORK,
  type SeenLogin,
  silent,
  type Source,
  stateOf,
} from "./aws";
import { readChoice } from "./aws-choice";
import type { Vars } from "./env-vars";
import { accountOf, batchEnv, type Env, ENVS, findEnv, isConfigured, missingVars } from "./envs";
import { teamEnv } from "./team-env";
import { within } from "./within";

type Reason =
  | "setup"
  /** 배치 설정을 읽지 못했다. 비어 있는 것과 다르다. */
  | "unread"
  /** 관리자가 이 환경의 앱 수집을 열지 않았다. */
  | "closed"
  /** 로그인한 Key의 계정이 아닌 환경이다. */
  | "key"
  /** 환경에 정한 AWS 계정이 아니다. */
  | "account"
  | "aws"
  | "unreachable"
  | "denied"
  | "config"
  | "save"
  /** 저장했지만 끝냈다고 남기지 못했다. */
  | "unfinished"
  | "timeout"
  /** 화면에서 본 로그인이 아니라서 시작하지 않았다. */
  | "changed"
  /** 수집하는 중에 연결을 끊거나 로그인을 바꿨다. */
  | "cancelled"
  | "failed";

type Settled =
  | { ok: true; saved: number; restored: number; unread: number }
  /** 다른 사람이 수집하는 중이거나 방금 수집했다. `retryIn`초 뒤에 다시 물으면 된다. */
  | { skipped: "running" | "recent"; retryIn: number }
  | { error: Reason };

type EnvResult = { env: Env["key"]; result: Settled };

/**
 * 브라우저로 나가는 값. 로그 내용, 계정 정보, 오류 원문을 넣지 않는다. `job`으로 진행을 묻는다.
 * 진행을 물으면 먼저 끝난 환경의 결과(`done`)와 아직 도는 환경(`running`)도 준다.
 */
export type CollectResult = { envs: EnvResult[] } | { error: Reason } | { pending: true; job: string; done?: EnvResult[]; running?: Env["key"][] };

/** 시작한 지 10분이 지나면 `start_collection()`이 다른 사람에게 넘긴다. 그 전에 스스로 멈춘다. */
const LIMIT = 9 * 60_000;
/** 토큰을 받거나 Supabase의 함수를 부르는 한 번의 제한 시간. 화면은 시작 요청의 답을 30초까지 기다린다. */
const CALL_LIMIT = 15_000;

/** 환경 하나의 수집. `signal`이 끝났으면 전의 로그인으로 한 것이다. */
type Run = { env: Env["key"]; signal: AbortSignal; done: Promise<void>; result?: Settled };
/** 수집 요청 하나. 이미 돌던 환경은 앞 요청의 `Run`을 함께 기다린다. `error`는 요청이 통째로 실패한 이유. */
type Job = { id: string; runs: Run[]; error?: Reason };
/** `runs`는 환경마다 마지막 수집, `cancel`은 지금 로그인으로 하는 수집을 모두 멈춘다. */
type Work = { runs: Map<Env["key"], Run>; jobs: Map<string, Job>; cancel: AbortController };
declare global {
  // `aws-login.ts`의 `batchmanAwsWork`와 같은 이유로 전역에 둔다.
  var batchmanCollect: Work | undefined;
}
const work = (): Work => (globalThis.batchmanCollect ??= { runs: new Map(), jobs: new Map(), cancel: new AbortController() });
const isRunning = (run?: Run) => !!run && !run.result && !run.signal.aborted;

/** 테이블, 열, 함수가 없다는 PostgREST와 Postgres의 코드. SQL을 아직 실행하지 않았거나 예전 것을 실행한 것이다. */
const NO_SQL = /^(PGRST202|PGRST204|PGRST205|42P01|42703|42883)$/;

/** 수집하기 전에 할 일. 비었거나 모양이 틀린 설정의 이름, `env-sql`과 `sql`(스크립트 실행), `closed`(환경이 닫힘), `unknown`(확인하지 못함)이고, 다 됐으면 null. */
export async function missingSetup(env: Env): Promise<string[] | "env-sql" | "sql" | "closed" | "unknown" | null> {
  const team = await teamEnv();
  if ("error" in team) return team.error === "sql" ? "env-sql" : "unknown";
  const missing = missingVars(env, team.vars);
  if (missing.length) return missing;
  const { data, error } = await (await createClient())
    .from("environments")
    .select("app_collect")
    .eq("code", env.code)
    .maybeSingle();
  if (error) return NO_SQL.test(error.code) ? "sql" : "unknown";
  return data?.app_collect ? null : "closed";
}

const AWS_REASON = { failed: "unreachable", disconnected: "aws", mismatch: "account" } as const;
/** 읽기 직전의 확인. 연결됐으면 null. */
async function awsProblem(env: Env, vars: Vars, source: Source) {
  const state = await checkAws(source, targetOf(env, vars));
  if (state === "connected") return null;
  return state === "mismatch" && typeof source === "function" ? "key" : AWS_REASON[state];
}
/** `missingVars()`로 계정 번호가 있는 것을 확인한 뒤에 부른다. */
const targetOf = (env: Env, vars: Vars) => ({ account: accountOf(env, vars)!, region: vars("AWS_REGION") });

/** 이 환경을 지금 수집할 수 있는지. 보고 있지 않은 환경도 자동으로 수집할지 정할 때 쓴다. */
export async function canCollect(env: Env) {
  try {
    const team = await teamEnv();
    if ("error" in team || missingVars(env, team.vars).length) return false;
    const { source } = currentLogin(accountOf(env, team.vars));
    if (!source) return false;
    const [state, missing] = await Promise.all([checkAws(source, targetOf(env, team.vars), askRecently), missingSetup(env)]);
    return state === "connected" && missing === null;
  } catch {
    return false;
  }
}

/**
 * 수집과 이어지는 원인 분석 동안 쓸 토큰. 응답을 보낸 뒤에는 쿠키를 바꿀 수 없어, 도중에 갱신하면 브라우저의 로그인이 풀린다.
 * 그래서 곧 만료되면 응답하기 전에 갱신하고, 수집에는 갱신하지 않는 클라이언트를 쓴다.
 */
async function accessToken() {
  const { auth } = await createClient();
  const { session } = (await auth.getSession()).data;
  if (!session) return null;
  if (session.expires_at! * 1000 - Date.now() > LIMIT + ANALYZE_LIMIT + 60_000) return session.access_token;
  return (await auth.refreshSession()).data.session?.access_token ?? null;
}

/** 로그인한 사람의 권한(RLS)으로 읽고 쓰는 클라이언트. `signal`이 끝나면 더 읽지도 쓰지도 못한다. */
const clientOf = (token: string, signal?: AbortSignal) =>
  createTokenClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    accessToken: async () => token,
    global: { fetch: (input, init) => fetch(input, { ...init, signal: signal ?? AbortSignal.timeout(CALL_LIMIT) }) },
  });

/** 오류 원문에는 계정 정보가 들어 있을 수 있어 분류한 이름만 남긴다. */
function reasonOf(error: unknown): Reason {
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  // 앞의 두 가지는 수집기(`store.ts`, `collect.ts`, `runs.ts`)가 던지는 문구다.
  if (/^(Supabase|environments) /.test(message)) return "save";
  if (/컨테이너 .*설정을 확인하세요/.test(message)) return "config";
  if (/^(ClusterNotFound|ResourceNotFound|InvalidParameter)Exception$/.test(name)) return "config";
  if (/^AccessDenied(Exception)?$/.test(name)) return "denied";
  if (stateOf(error) === "disconnected") return "aws";
  return NETWORK.test(`${name} ${message}`) ? "unreachable" : "failed";
}

async function readAndSave(env: Env, vars: Vars, source: Source, db: SupabaseClient, startedAt: string, signal: AbortSignal) {
  // 쓸 때만 SDK를 읽는다.
  const [{ createAws }, providers] = await Promise.all([
    import("../../collector/src/aws.ts"),
    import("@aws-sdk/credential-providers"),
  ]);
  const credentials = credentialsFor(source, providers);
  const aws = createAws(vars("AWS_REGION")!, { credentials, logger: silent }, signal);
  // 마지막 수집 시각은 `finish_collection()`이 종료 기록과 함께 남긴다.
  const store = { ...storeWith(db), markCollected: async () => {} };
  // PC마다 시계가 달라 데이터베이스가 정한 시작 시각을 기준으로 삼는다.
  return collectEnv(batchEnv(env, vars), aws, store, new Date(startedAt));
}

async function collect(env: Env, vars: Vars, source: Source, token: string, auto: boolean, cancel: AbortSignal): Promise<Settled> {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(LIMIT)]);
  const stopped = (): Reason => (cancel.aborted ? "cancelled" : "timeout");

  const problem = await awsProblem(env, vars, source);
  if (signal.aborted) return { error: stopped() };
  if (problem) {
    forgetAws(); // 화면이 조금 전의 연결됨을 다시 보이지 않게 한다.
    return { error: problem };
  }

  // 도중에 끊으면 시작됐는지 모르게 되므로 시작과 종료는 취소하지 않고 짧은 제한 시간만 둔다.
  const { data, error } = await clientOf(token).rpc("start_collection", { p_env: env.code, p_auto: auto });
  if (error) {
    console.error("수집을 시작하지 못함", error.code);
    return { error: NO_SQL.test(error.code) ? "setup" : error.code === "42501" ? "closed" : "save" };
  }
  if (data.skipped) return { skipped: data.skipped, retryIn: data.retry_in };

  let result: Settled;
  try {
    const counts = await within(signal, readAndSave(env, vars, source, clientOf(token, signal), data.started_at, signal));
    result = { ok: true, ...counts };
  } catch (error) {
    const reason = signal.aborted ? stopped() : reasonOf(error);
    result = { error: reason };
    if (reason === "aws") forgetAws();
    console.error("수집 실패", reason, error instanceof Error ? error.name : "");
  }

  const ok = "ok" in result ? result : null;
  const finish = await clientOf(token).rpc("finish_collection", {
    p_id: data.id,
    p_error: "error" in result ? result.error : null,
    p_saved: ok?.saved ?? null,
    p_restored: ok?.restored ?? null,
    p_unread: ok?.unread ?? null,
  });
  if (finish.data === true) return result;
  // 남지 않아도 10분이 지나면 다시 수집할 수 있다.
  console.error("수집 기록을 끝내지 못함", finish.error?.code ?? "");
  return ok ? { error: "unfinished" } : result;
}

/** 환경 하나를 수집하고 원인 분석을 시작한다. 던지지 않아 다른 환경을 막지 않는다. */
async function collectAndAnalyze(env: Env, vars: Vars, source: Source | undefined, token: string, auto: boolean, cancel: AbortSignal): Promise<Settled> {
  if (missingVars(env, vars).length) return { error: "setup" };
  if (!source) return { error: "aws" };
  try {
    const result = await collect(env, vars, source, token, auto, cancel);
    // 다른 PC가 방금 수집해 건너뛰었어도, 그 PC에 키가 없으면 분석은 여기서 해야 한다.
    if (!cancel.aborted && !("error" in result)) startAnalyze(env, vars, source, clientOf(token));
    return result;
  } catch (error) {
    console.error("수집 실패", error instanceof Error ? error.name : "");
    return { error: "failed" };
  }
}

/**
 * 설정한 환경을 모두 수집한다. 아직 도는 환경은 겹쳐 시작하지 않고 하던 것을 함께 기다린다.
 * 첫 수집은 몇 분 걸릴 수 있어 기다리지 않고 바로 답한다. 결과는 `collectProgress()`로 묻는다.
 * `seen`은 화면에서 본 AWS 로그인이다. 그사이 바뀌었으면 시작하지 않는다.
 */
export async function startCollect(auto: boolean, seen: SeenLogin): Promise<CollectResult> {
  const team = await teamEnv();
  if ("error" in team) return { error: team.error === "sql" ? "setup" : "unread" };
  const { vars, left } = team;
  const targets = ENVS.filter((env) => isConfigured(env, vars));
  if (targets.every((env) => missingVars(env, vars).length)) return { error: "setup" };
  const now = work();
  let logins;
  try {
    const choice = readChoice();
    if (!isSeen(seen, choice)) return { error: "changed" };
    logins = targets.map((env) => ({ env, source: currentLogin(accountOf(env, vars), choice).source }));
  } catch {
    return { error: "aws" }; // 무엇을 골랐는지 모른다.
  }
  if (!logins.some(({ source }) => source)) return { error: "aws" };
  // 설정을 읽은 사람이 로그아웃하면 그 설정으로 하는 일을 멈춘다.
  left.addEventListener("abort", cancelCollect);
  if (left.aborted) return { error: "cancelled" };
  // 로그인이 바뀌면 하던 수집을 멈추므로, 도는 중이면 같은 로그인으로 하는 것이다.
  const fresh = logins.filter(({ env }) => !isRunning(now.runs.get(env.key)));
  const current = collectingJob();
  if (!fresh.length && current) return { pending: true, job: current };

  const { signal } = now.cancel;
  const token = within(AbortSignal.timeout(CALL_LIMIT), accessToken()).catch(() => null);
  const job: Job = { id: randomUUID(), runs: [] };
  for (const { env, source } of fresh) {
    const before = now.runs.get(env.key)?.done;
    const run: Run = { env: env.key, signal, done: Promise.resolve() };
    run.done = (async () => {
      // 방금 멈춘 수집이 끝났다고 남길 때까지 기다린다. 아니면 그것 때문에 건너뛴다.
      await before;
      const user = await token;
      if (signal.aborted) run.result = { error: "cancelled" };
      else if (user) run.result = await collectAndAnalyze(env, vars, source, user, auto, signal);
      else {
        run.result = { error: "save" };
        // 앞 요청의 환경이 아직 돌면 그 결과를 가리지 않는다.
        if (fresh.length === logins.length) job.error = "save";
      }
    })();
    now.runs.set(env.key, run);
  }
  job.runs = logins.map(({ env }) => now.runs.get(env.key)!);
  now.jobs.set(job.id, job);
  // 화면이 결과를 받아 갈 만큼만 남긴다. 아직 도는 것은 화면이 묻고 있을 수 있다.
  for (const [id, old] of [...now.jobs].slice(0, -10)) if (old.runs.every(({ result }) => result)) now.jobs.delete(id);
  // 토큰을 갱신했으면 쿠키를 이 응답에 실어야 한다.
  await token;
  return { pending: true, job: job.id };
}

/** 실행 하나의 원인 분석을 다시 받는다. 수집은 하지 않는다. */
export async function startRedo(id: unknown, key: unknown): Promise<RedoResult> {
  const env = findEnv(key);
  if (!env || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) return { error: "failed" };
  const team = await teamEnv();
  if ("error" in team) return { error: team.error === "sql" ? "setup" : "unread" };
  const { vars, left } = team;
  if (missingVars(env, vars).length) return { error: "setup" };
  let source: Source | undefined;
  try {
    source = currentLogin(accountOf(env, vars)).source;
  } catch {} // 무엇을 골랐는지 모른다.
  if (!source) return { error: "aws" };
  const login = source;
  left.addEventListener("abort", cancelCollect);
  if (left.aborted) return { error: "cancelled" };
  return redoAnalyze(env, vars, login, id, async () => {
    const [problem, token] = await Promise.all([awsProblem(env, vars, login), within(AbortSignal.timeout(CALL_LIMIT), accessToken()).catch(() => null)]);
    if (problem) {
      forgetAws();
      return { error: problem };
    }
    return token ? { db: clientOf(token) } : { error: "failed" };
  });
}

/** 하던 수집과 원인 분석을 멈춘다. 더 읽지도 저장하지도 않고, 바로 새 수집을 시작할 수 있다. */
export function cancelCollect() {
  const now = work();
  now.cancel.abort();
  now.cancel = new AbortController();
  cancelAnalyze();
}

/** 지금 도는 수집의 `job`. 마지막 요청이 도는 환경을 모두 기다린다. */
export function collectingJob() {
  const last = [...work().jobs.values()].at(-1);
  return last?.runs.some(isRunning) ? last.id : null;
}

const resultsOf = (runs: Run[]): EnvResult[] => runs.flatMap(({ env, result }) => (result ? [{ env, result }] : []));

/** 환경마다 마지막 수집이 실패했으면 그 이유. 전의 로그인으로 실패한 이유는 지난 것이라 뺀다. */
export function collectFailures() {
  const runs = [...work().runs.values()].filter(({ signal }) => !signal.aborted);
  return resultsOf(runs).flatMap(({ env, result }) => ("error" in result ? [{ env, error: result.error }] : []));
}

export function collectProgress(id: unknown): CollectResult {
  const job = work().jobs.get(String(id));
  // 서버를 다시 켜면 전의 수집은 사라진다.
  if (!job) return { error: "failed" };
  const done = resultsOf(job.runs);
  const running = job.runs.filter(({ result }) => !result).map(({ env }) => env);
  if (running.length) return { pending: true, job: job.id, done, running };
  return job.error ? { error: job.error } : { envs: done };
}
