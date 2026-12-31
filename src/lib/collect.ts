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
import { batchEnv, type Env, ENVS, findEnv, isConfigured, missingVars } from "./envs";
import { within } from "./within";

type Reason =
  | "setup"
  /** 관리자가 이 환경의 앱 수집을 열지 않았다. */
  | "closed"
  /** Key 로그인으로는 볼 수 없는 다른 계정의 환경이다. */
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

/** 브라우저로 나가는 값. 로그 내용, 계정 정보, 오류 원문을 넣지 않는다. `job`으로 진행을 묻는다. */
export type CollectResult = { envs: { env: Env["key"]; result: Settled }[] } | { error: Reason } | { pending: true; job: string };
type Done = Exclude<CollectResult, { pending: true }>;

/** 시작한 지 10분이 지나면 `start_collection()`이 다른 사람에게 넘긴다. 그 전에 스스로 멈춘다. */
const LIMIT = 9 * 60_000;
/** 토큰을 받거나 Supabase의 함수를 부르는 한 번의 제한 시간. 화면은 시작 요청의 답을 30초까지 기다린다. */
const CALL_LIMIT = 15_000;

type Job = { id: string; cancel: AbortController; done: Promise<void>; result?: Done };
/** `settled`는 마지막으로 끝난 수집의 결과. */
type Work = { running?: Job; jobs: Map<string, Job>; last?: Promise<void>; settled?: Done };
declare global {
  // `aws-login.ts`의 `batchmanAwsWork`와 같은 이유로 전역에 둔다.
  var batchmanCollect: Work | undefined;
}
const work = (): Work => (globalThis.batchmanCollect ??= { jobs: new Map() });

/** 테이블, 열, 함수가 없다는 PostgREST와 Postgres의 코드. SQL을 아직 실행하지 않았거나 예전 것을 실행한 것이다. */
const NO_SQL = /^(PGRST202|PGRST204|PGRST205|42P01|42703|42883)$/;

/** 수집하기 전에 할 일. 비어 있는 변수 이름, `sql`(스크립트 실행), `closed`(환경이 닫힘), `unknown`(확인하지 못함)이고, 다 됐으면 null. */
export async function missingSetup(env: Env): Promise<string[] | "sql" | "closed" | "unknown" | null> {
  const missing = missingVars(env);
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

/** 이 환경을 지금 수집할 수 있는지. 보고 있지 않은 환경도 자동으로 수집할지 정할 때 쓴다. */
export async function canCollect(env: Env) {
  if (missingVars(env).length) return false;
  try {
    const { name, source } = currentLogin(undefined, env);
    if (name === null) return false;
    const [state, missing] = await Promise.all([checkAws(source, env, askRecently), missingSetup(env)]);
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

async function readAndSave(env: Env, source: Source, db: SupabaseClient, startedAt: string, signal: AbortSignal) {
  // 쓸 때만 SDK를 읽는다.
  const [{ createAws }, providers] = await Promise.all([
    import("../../collector/src/aws.ts"),
    import("@aws-sdk/credential-providers"),
  ]);
  const credentials = credentialsFor(source, providers);
  const aws = createAws(process.env.AWS_REGION!.trim(), { credentials, logger: silent }, signal);
  // 마지막 수집 시각은 `finish_collection()`이 종료 기록과 함께 남긴다.
  const store = { ...storeWith(db), markCollected: async () => {} };
  // PC마다 시계가 달라 데이터베이스가 정한 시작 시각을 기준으로 삼는다.
  return collectEnv(batchEnv(env), aws, store, new Date(startedAt));
}

async function collect(env: Env, source: Source, token: string, auto: boolean, cancel: AbortSignal): Promise<Settled> {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(LIMIT)]);
  const stopped = (): Reason => (cancel.aborted ? "cancelled" : "timeout");

  const state = await checkAws(source, env);
  if (signal.aborted) return { error: stopped() };
  if (state !== "connected") {
    forgetAws(); // 화면이 조금 전의 연결됨을 다시 보이지 않게 한다.
    return { error: AWS_REASON[state] };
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
    const counts = await within(signal, readAndSave(env, source, clientOf(token, signal), data.started_at, signal));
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

type Login = ReturnType<typeof currentLogin>;

/** 환경 하나를 수집하고 원인 분석을 시작한다. 던지지 않아 다른 환경을 막지 않는다. */
async function collectAndAnalyze(env: Env, { source, otherAccount }: Login, token: string, auto: boolean, cancel: AbortSignal): Promise<Settled> {
  if (missingVars(env).length) return { error: "setup" };
  if (otherAccount) return { error: "key" };
  try {
    const result = await collect(env, source, token, auto, cancel);
    // 다른 PC가 방금 수집해 건너뛰었어도, 그 PC에 키가 없으면 분석은 여기서 해야 한다.
    if (!cancel.aborted && !("error" in result)) startAnalyze(env, source, clientOf(token));
    return result;
  } catch (error) {
    console.error("수집 실패", error instanceof Error ? error.name : "");
    return { error: "failed" };
  }
}

/**
 * 설정한 환경을 모두 수집한다. 나란히 돌아 환경이 늘어도 걸리는 시간은 가장 느린 환경만큼이다.
 * 첫 수집은 몇 분 걸릴 수 있어 기다리지 않고 바로 답한다. 결과는 `collectProgress()`로 묻는다.
 * `seen`은 화면에서 본 AWS 로그인이다. 그사이 바뀌었으면 시작하지 않는다.
 */
export async function startCollect(auto: boolean, seen: SeenLogin): Promise<CollectResult> {
  const targets = ENVS.filter(isConfigured);
  if (targets.every((env) => missingVars(env).length)) return { error: "setup" };
  const now = work();
  let choice;
  try {
    choice = readChoice();
  } catch {
    return { error: "aws" }; // 무엇을 골랐는지 모른다.
  }
  if (!isSeen(seen, choice)) return { error: "changed" };
  if (!currentLogin(choice).name) return { error: "aws" };
  const logins = targets.map((env) => ({ env, login: currentLogin(choice, env) }));
  // 로그인이 바뀌면 하던 수집을 멈추므로, 도는 중이면 같은 로그인으로 하는 것이다.
  if (now.running) return { pending: true, job: now.running.id };

  const before = now.last;
  const cancel = new AbortController();
  const token = within(AbortSignal.timeout(CALL_LIMIT), accessToken()).catch(() => null);
  const job: Job = { id: randomUUID(), cancel, done: Promise.resolve() };
  job.done = (async () => {
    try {
      // 방금 멈춘 수집이 끝났다고 남길 때까지 기다린다. 아니면 그것 때문에 건너뛴다.
      await before;
      const user = await token;
      if (cancel.signal.aborted) job.result = { error: "cancelled" };
      else if (!user) job.result = { error: "save" };
      else {
        const envs = logins.map(async ({ env, login }) => ({ env: env.key, result: await collectAndAnalyze(env, login, user, auto, cancel.signal) }));
        job.result = { envs: await Promise.all(envs) };
      }
      if (!cancel.signal.aborted) now.settled = job.result;
    } catch (error) {
      console.error("수집 실패", error instanceof Error ? error.name : "");
      job.result = { error: "failed" };
    } finally {
      if (now.running === job) now.running = undefined;
    }
  })();
  now.running = job;
  now.last = job.done;
  now.jobs.set(job.id, job);
  // 화면이 결과를 받아 갈 만큼만 남긴다.
  for (const old of [...now.jobs.keys()].slice(0, -10)) now.jobs.delete(old);
  // 토큰을 갱신했으면 쿠키를 이 응답에 실어야 한다.
  await token;
  return { pending: true, job: job.id };
}

/** 실행 하나의 원인 분석을 다시 받는다. 수집은 하지 않는다. */
export async function startRedo(id: unknown, key: unknown): Promise<RedoResult> {
  const env = findEnv(key);
  if (!env || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) return { error: "failed" };
  if (missingVars(env).length) return { error: "setup" };
  let login;
  try {
    login = currentLogin(undefined, env);
  } catch {
    return { error: "aws" }; // 무엇을 골랐는지 모른다.
  }
  const { name, source } = login;
  if (!name) return { error: "aws" };
  if (login.otherAccount) return { error: "key" };
  return redoAnalyze(env, source, id, async () => {
    const [state, token] = await Promise.all([checkAws(source, env), within(AbortSignal.timeout(CALL_LIMIT), accessToken()).catch(() => null)]);
    if (state !== "connected") {
      forgetAws();
      return { error: AWS_REASON[state] };
    }
    return token ? { db: clientOf(token) } : { error: "failed" };
  });
}

/** 하던 수집과 원인 분석을 멈춘다. 더 읽지도 저장하지도 않고, 바로 새 수집을 시작할 수 있다. */
export function cancelCollect() {
  const now = work();
  now.running?.cancel.abort();
  now.running = undefined;
  now.settled = undefined; // 전의 로그인으로 실패한 이유는 지난 것이다.
  cancelAnalyze();
}

/** 지금 도는 수집의 `job`. */
export const collectingJob = () => work().running?.id ?? null;

/** 마지막 수집에서 실패한 환경과 이유. */
export function collectFailures() {
  const { settled } = work();
  return settled && "envs" in settled ? settled.envs.flatMap(({ env, result }) => ("error" in result ? [{ env, error: result.error }] : [])) : [];
}

export function collectProgress(id: unknown): CollectResult {
  const job = work().jobs.get(String(id));
  // 서버를 다시 켜면 전의 수집은 사라진다.
  if (!job) return { error: "failed" };
  return job.result ?? { pending: true, job: job.id };
}
