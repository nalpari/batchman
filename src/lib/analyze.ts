import type { SupabaseClient } from "@supabase/supabase-js";
import { credentialsFor, forgetAws, silent, type Source, stateOf } from "./aws";
import { batchEnv, type Env } from "./envs";
import { checkKey, diagnose, DiagnoseError, type Diagnosis, type Rejection } from "./openrouter";
import { connectedRepo, isConnected, openRepo } from "./repo";
import { createSourceReader, type SourceRef } from "./source";
import { trimLog } from "./trim-log";
import { within } from "./within";

/** 한 번에 이어서 분석하는 최대 건수. 여러 PC를 합친 한도는 `start_analysis()`가 10분마다 5건으로 막는다. */
const PER_CYCLE = 5;
/** 한 번에 이어서 분석하는 최대 시간. 10분이 지나면 `start_analysis()`가 다른 PC에 넘긴다. */
export const ANALYZE_LIMIT = 5 * 60_000;
/** 시작과 종료 시각은 로그의 시각과 조금 다를 수 있다. */
const MARGIN = 5 * 60_000;

/** `aws`, `cancelled`, `key`, `credit`은 AI가 로그를 읽기 전에 멈춘 것이라 `finish_analysis()`가 횟수에 넣지 않는다. */
type Reason = "aws" | "nolog" | "failed" | DiagnoseError["reason"];
/** 다음 실행을 분석해도 똑같이 실패하는 이유. */
const STOP: Reason[] = ["aws", "cancelled", "key", "credit", "interrupted"];

/**
 * `jobs`는 환경마다 도는 분석. 환경끼리는 나란히 돈다. 한 환경의 로그가 길어도 다른 환경이 기다리지 않는다.
 * `rejected`는 키가 거절된 이유. 키를 바꾸려면 앱을 다시 켜야 하므로 그때까지 분석하지 않는다.
 * `needsSql`은 저장할 열이 없는 것. SQL을 실행하면 다음 차례에 풀린다.
 */
type Work = { jobs: Map<Env["key"], AbortController>; done: number; rejected?: Rejection; needsSql?: boolean };
declare global {
  // `aws-login.ts`의 `batchmanAwsWork`와 같은 이유로 전역에 둔다.
  var batchmanAnalyze: Work | undefined;
}
const work = (): Work => {
  const now = globalThis.batchmanAnalyze;
  // `next dev`가 이 파일을 다시 읽으면 예전 모양이 남아 있을 수 있다.
  return now?.jobs ? now : (globalThis.batchmanAnalyze = { jobs: new Map(), done: 0 });
};

const apiKey = () => process.env.OPENROUTER_API_KEY?.trim() || null;
/** 이 PC가 분석하지 않는 이유. 분석할 수 있으면 null. */
export const analyzeBlock = () => (apiKey() ? (work().rejected ?? (work().needsSql ? "sql" : null)) : "nokey");

type Task = { task_id: string; lease: string; started_at: string; stopped_at: string; commit: string | null };
type Result = Diagnosis & { source: SourceRef | null };
type Reader = ReturnType<typeof createSourceReader>;

/** 이 PC에 연결한 저장소를 읽는다. 연결하지 않았으면 null. 저장소는 하나라 어느 환경이든 기본 로그인으로 읽는다. `scripts/analyze-try.mjs`도 쓴다. */
export function connectedSource(): Reader | null {
  const repo = connectedRepo();
  return repo && createSourceReader(repo, () => openRepo(repo), () => isConnected(repo));
}

/** 실행 하나의 로그 전체. 못 찾으면 null. `scripts/analyze-try.mjs`도 쓴다. */
export async function readLog(env: Env, source: Source, task: Pick<Task, "task_id" | "started_at" | "stopped_at">, signal: AbortSignal) {
  // 쓸 때만 SDK를 읽는다.
  const [{ createAws }, providers] = await Promise.all([
    import("../../collector/src/aws.ts"),
    import("@aws-sdk/credential-providers"),
  ]);
  const aws = createAws(
    process.env.AWS_REGION!.trim(),
    { credentials: credentialsFor(source, providers), logger: silent },
    signal,
  );
  const [since, until] = [Date.parse(task.started_at) - MARGIN, Date.parse(task.stopped_at) + MARGIN];
  return aws.runLog(batchEnv(env), task.task_id, new Date(since), new Date(until));
}

async function analyzeOne(env: Env, source: Source, reader: Reader | null, key: string, task: Task, signal: AbortSignal, deadline: number) {
  let result: Result | { error: Reason };
  let step: Reason = "cancelled";
  try {
    signal.throwIfAborted(); // 맡는 사이에 멈췄다.
    step = "aws";
    const events = await within(signal, readLog(env, source, task, signal));
    step = "failed";
    const log = trimLog(events ?? []);
    if (log.lines.length === 0) result = { error: "nolog" };
    else {
      const found = events && reader ? await reader.read(events, task.commit, signal) : null;
      const answer = await diagnose(key, { ...log, source: found, connected: reader?.connected }, signal, deadline);
      // 읽은 뒤에 연결이 바뀌어 보내지 않았으면 저장소를 본 것으로 적지 않는다.
      const used = found && (answer.confirmed || !found.ref) ? found : null;
      result = { ...answer, source: used && { kind: used.kind, repo: used.repo, ref: used.ref, built: used.built } };
    }
  } catch (error) {
    // 원문에는 로그나 계정 정보가 들어 있을 수 있어 분류한 이름만 남긴다.
    const name = error instanceof Error ? error.name : "";
    const before = signal.aborted ? "cancelled" : name === "LogTooLong" ? "long" : step;
    const stopped = error instanceof DiagnoseError ? error.reason : before;
    // 사용자가 멈춘 것이 아니라 시간이 다 된 것이면 횟수에 넣는다. 넣지 않으면 언제나 오래 걸리는 실행만 끝없이 다시 고른다.
    const late = signal.aborted ? signal.reason?.name === "TimeoutError" : Date.now() >= deadline;
    const reason = stopped === "cancelled" && step !== "cancelled" && late ? "long" : stopped;
    if (step === "aws" && stateOf(error) === "disconnected") forgetAws(); // 권한만 부족한 것은 로그인이 풀린 것이 아니다.
    if (error instanceof DiagnoseError && error.rejected) work().rejected = error.rejected;
    console.error("원인 분석 실패", reason, name);
    result = { error: reason };
  }
  return result;
}

/** 분석한 결과나 실패한 이유를 남기고, 이유를 돌려준다. */
async function finish(env: Env, db: SupabaseClient, task: Task, result: Result | { error: Reason }) {
  const reason = "error" in result ? result.error : null;
  const done = "error" in result ? null : result;
  const saved = await db.rpc("finish_analysis", {
    p_env: env.code,
    p_task_id: task.task_id,
    p_lease: task.lease,
    p_error: reason,
    p_model: done?.model ?? null,
    p_title: done?.title ?? null,
    p_points: done?.points ?? null,
    p_unknowns: done?.unknowns ?? null,
    p_evidence: done?.evidence ?? null,
    p_prompt: done?.prompt ?? null,
    p_confirmed: done?.confirmed ?? null,
    p_source_kind: done?.source?.kind ?? null,
    p_source_repo: done?.source?.repo ?? null,
    p_source_ref: done?.source?.ref ?? null,
    p_source_built: done?.source?.ref ? done.source.built : null,
  });
  if (saved.data !== true) console.error("원인 분석을 남기지 못함", saved.error?.code ?? "");
  work().done++;
  return reason;
}

async function analyzeAll(env: Env, source: Source, db: SupabaseClient, key: string, signal: AbortSignal, deadline: number) {
  // 거절된 키로 실행을 맡지 않게 먼저 확인한다.
  const state = await checkKey(key, signal);
  if (state !== "ok") {
    if (state !== "unknown") work().rejected = state;
    return console.error("원인 분석을 시작하지 않음", state);
  }
  // 예전 SQL이면 분석해도 저장하지 못한다. 비용을 쓰기 전에 확인한다.
  const ready = await db.from("analyses").select("prompt").limit(0);
  work().needsSql = /^(?:PGRST20[45]|42P01|42703)$/.test(ready.error?.code ?? "");
  if (ready.error) return console.error("원인 분석을 시작하지 않음", ready.error.code);

  let reader: Reader | null = null;
  for (let i = 0; i < PER_CYCLE && !signal.aborted && Date.now() < deadline; i++) {
    // 어느 실행을 맡을지는 데이터베이스가 정한다. 여러 PC가 함께 불러도 겹치지 않는다.
    const start = await db.rpc("start_analysis", { p_env: env.code });
    if (start.error) return console.error("원인 분석을 시작하지 못함", start.error.code);
    const task: Task | null = start.data;
    if (!task) return;

    if (!reader?.connected()) reader = connectedSource();
    const result = await analyzeOne(env, source, reader, key, task, signal, deadline);
    const reason = await finish(env, db, task, result);
    if (reason && STOP.includes(reason)) return;
  }
}

/** 실패한 실행의 원인을 뒤에서 분석한다. 기다리지 않는다. 키가 없거나 거절됐거나 그 환경을 이미 하는 중이면 아무것도 하지 않는다. */
export function startAnalyze(env: Env, source: Source, db: SupabaseClient) {
  const key = apiKey();
  const now = work();
  if (!key || now.rejected || now.jobs.has(env.key)) return;
  const cancel = new AbortController();
  now.jobs.set(env.key, cancel);
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(ANALYZE_LIMIT)]);
  void analyzeAll(env, source, db, key, signal, Date.now() + ANALYZE_LIMIT)
    .catch((error) => console.error("원인 분석 실패", error instanceof Error ? error.name : ""))
    .finally(() => {
      if (now.jobs.get(env.key) === cancel) now.jobs.delete(env.key);
    });
}

/** 다시 받기를 시작했는지. `limit`이면 `retryIn`초 뒤에 할 수 있다. 결과는 기다리지 않는다. */
export type RedoResult =
  | { ok: true }
  | { skipped: "running" | "missing" }
  | { skipped: "limit"; retryIn: number }
  | { error: "busy" | "blocked" | "setup" | "aws" | "account" | "unreachable" | "ai" | "sql" | "closed" | "cancelled" | "failed" };

/**
 * 사람이 고른 실행 하나를 다시 분석한다. 맡을 때까지만 기다린다.
 * `prepare`는 AWS 연결을 확인하고 저장할 곳을 준비한다. 그사이 AWS 로그인이 바뀌면 시작하지 않는다.
 */
export async function redoAnalyze(env: Env, source: Source, id: string, prepare: () => Promise<{ db: SupabaseClient } | { error: "aws" | "account" | "unreachable" | "failed" }>): Promise<RedoResult> {
  const key = apiKey();
  const now = work();
  if (!key || now.rejected) return { error: "blocked" };
  if (now.jobs.has(env.key)) return { error: "busy" };
  const cancel = new AbortController();
  now.jobs.set(env.key, cancel);
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(ANALYZE_LIMIT)]);
  const deadline = Date.now() + ANALYZE_LIMIT;
  const release = () => {
    if (now.jobs.get(env.key) === cancel) now.jobs.delete(env.key);
  };
  let started = false;
  try {
    const ready = await prepare();
    if ("error" in ready) return ready;
    const state = await checkKey(key, signal);
    if (signal.aborted) return { error: "cancelled" };
    if (state === "unknown") return { error: "ai" };
    if (state !== "ok") {
      now.rejected = state;
      return { error: "blocked" };
    }
    const { data, error } = await ready.db.rpc("redo_analysis", { p_env: env.code, p_task_id: id });
    if (error) {
      console.error("분석을 다시 시작하지 못함", error.code);
      return { error: /^(?:PGRST20[245]|42P01|42703|42883)$/.test(error.code) ? "sql" : error.code === "42501" ? "closed" : "failed" };
    }
    if (data.skipped) return data.skipped === "limit" ? { skipped: "limit", retryIn: data.retry_in } : { skipped: data.skipped };
    started = true;
    void analyzeOne(env, source, connectedSource(), key, data, signal, deadline)
      .then((result) => finish(env, ready.db, data, result))
      .catch((error) => console.error("원인 분석 실패", error instanceof Error ? error.name : ""))
      .finally(release);
    return { ok: true };
  } finally {
    if (!started) release();
  }
}

/** 하던 분석을 멈춘다. 전의 AWS 로그인으로 로그를 더 읽지 않는다. */
export function cancelAnalyze() {
  const { jobs } = work();
  for (const cancel of jobs.values()) cancel.abort();
  jobs.clear();
}

/**
 * 이 PC에서 분석하는 중인지, 지금까지 끝낸 건수, 확인한 시각.
 * 화면은 분석 결과를 읽기 전에 부른다. 나중에 부르면 읽는 사이에 끝난 것을 놓친다.
 */
export const analyzeProgress = () => ({ running: work().jobs.size > 0, done: work().done, at: Date.now() });
