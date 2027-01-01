import type { SupabaseClient } from "@supabase/supabase-js";
import { loadAi, readAi, writeAi } from "./ai-choice";
import { type AiChoice, AIS, sameModel } from "./ai-models";
import { type AiState, checkAi } from "./ai-programs";
import { credentialsFor, forgetAws, silent, type Source, stateOf } from "./aws";
import { diagnose, DiagnoseError, type Diagnosis } from "./diagnose";
import type { Vars } from "./env-vars";
import { batchEnv, type Env } from "./envs";
import { currentRepo, isConnected, openRepo } from "./repo";
import { createSourceReader, type SourceRef } from "./source";
import { trimLog } from "./trim-log";
import { within } from "./within";

/** 한 번에 이어서 분석하는 최대 건수. 여러 PC를 합친 한도는 `start_analysis()`가 10분마다 5건으로 막는다. */
const PER_CYCLE = 5;
/** 한 번에 이어서 분석하는 최대 시간. 10분이 지나면 `start_analysis()`가 다른 PC에 넘긴다. */
export const ANALYZE_LIMIT = 5 * 60_000;
/** 로그를 읽을 권한이나 로그 그룹이 없는 환경을 다시 해 보기까지 기다리는 시간. */
const DENIED_WAIT = 60 * 60_000;
/** 시작과 종료 시각은 로그의 시각과 조금 다를 수 있다. */
const MARGIN = 5 * 60_000;

/** `aws`, `cancelled`, `key`, `credit`은 AI가 답을 쓰기 전에 멈춘 것이라 `finish_analysis()`가 횟수에 넣지 않는다. */
type Reason = "aws" | "nolog" | "failed" | DiagnoseError["reason"];
/** 다음 실행을 분석해도 똑같이 실패하는 이유. */
const STOP: Reason[] = ["aws", "cancelled", "key", "credit", "interrupted"];

/**
 * `jobs`는 환경마다 도는 분석. 환경끼리는 나란히 돈다. 한 환경의 로그가 길어도 다른 환경이 기다리지 않는다.
 * `rejected`는 막힌 모델과 이유. 다른 모델을 고르거나 다시 확인할 때까지 그 모델로는 분석하지 않는다. 수집할 때마다 되풀이하지 않게 한다.
 * `needsSql`은 저장할 열이 없는 것. SQL을 실행하면 다음 차례나 다시 받을 때 풀린다.
 * `denied`는 로그를 읽을 수 없는 환경과 다시 해 볼 시각. 맡기만 하고 못 읽으면 모든 PC가 함께 쓰는 한도만 쓴다.
 */
type Work = { jobs: Map<Env["key"], AbortController>; denied: Map<Env["key"], number>; done: number; rejected?: { why: "install" | "login" | "limit"; choice: AiChoice }; needsSql?: boolean };
declare global {
  // `aws-login.ts`의 `batchmanAwsWork`와 같은 이유로 전역에 둔다.
  var batchmanAnalyze: Work | undefined;
}
const work = (): Work => {
  const now = globalThis.batchmanAnalyze;
  // `next dev`가 이 파일을 다시 읽으면 예전 모양이 남아 있을 수 있다.
  return now?.denied ? now : (globalThis.batchmanAnalyze = { jobs: new Map(), denied: new Map(), done: 0 });
};

const isRejected = (choice: AiChoice) => sameModel(work().rejected?.choice ?? null, choice);
/** 지금 고른 모델이 막혔다고 적는다. 바꾸기 전 모델의 늦은 오류는 지금 모델과 상관없다. */
function reject(choice: AiChoice, why: NonNullable<Work["rejected"]>["why"]) {
  if (sameModel(readAi().choice, choice)) work().rejected = { why, choice };
}
/** 이 PC가 분석하지 않는 이유. 분석할 수 있으면 null. */
export function analyzeBlock(): "nochoice" | "install" | "login" | "limit" | "sql" | null {
  const { choice } = readAi();
  if (!choice) return "nochoice";
  const { rejected, needsSql } = work();
  // 바꾸기 전의 모델이 막힌 것은 지금 모델과 상관없다.
  return isRejected(choice) ? rejected!.why : needsSql ? "sql" : null;
}

/** 설정 화면에 보이는 값. */
export const aiSettings = () => ({ ...readAi(), blocked: analyzeBlock() });

/**
 * 모델(`choice`), 생각 깊이(`depth`), 자동 분석(`auto`) 가운데 받은 것만 바꾸고, 저장한 뒤의 값을 돌려준다. 이미 AI에 보낸 분석은 처음 고른 것으로 끝난다.
 * 화면이 옛 값을 보고 있어도 누르지 않은 것까지 되돌리지 않는다. 깊이는 그사이 모델이 바뀌었으면 바꾸지 않는다.
 */
export function saveAi(value: unknown): ReturnType<typeof aiSettings> | { error: "choice" | "changed" | "failed" } {
  const { choice, depth, auto } = (value ?? {}) as { choice?: unknown; depth?: AiChoice; auto?: unknown };
  if (choice === undefined && !depth && auto === undefined) return { error: "choice" };
  let before;
  try {
    const now = loadAi();
    before = now.choice;
    if (depth && !sameModel(before, depth)) return { error: "changed" };
    if (!writeAi({ choice: depth ?? (choice === undefined ? before : choice), auto: auto === undefined ? now.auto : auto })) return { error: "choice" };
  } catch (error) {
    console.error("AI 설정 저장 실패", (error as NodeJS.ErrnoException).code ?? "");
    return { error: "failed" };
  }
  if (!sameModel(before, readAi().choice)) work().rejected = undefined;
  return aiSettings();
}

/** 설치와 로그인을 다시 확인한다. `again`은 사람이 버튼을 누른 것. 한도는 확인할 방법이 없어 그때만 풀고 다시 해 본다. */
export async function recheckAi(id: unknown, again: boolean): Promise<{ state: AiState } | { error: "choice" }> {
  const ai = AIS.find((one) => one.id === id)?.id;
  if (!ai) return { error: "choice" };
  const state = await checkAi(ai, AbortSignal.timeout(ANALYZE_LIMIT));
  const now = work();
  if (now.rejected?.choice.ai === ai && state === "ok" && (again || now.rejected.why !== "limit")) now.rejected = undefined;
  return { state };
}

type Task = { task_id: string; lease: string; started_at: string; stopped_at: string; commit: string | null };
type Result = Diagnosis & { source: SourceRef | null };
type Reader = ReturnType<typeof createSourceReader>;

/** 팀 설정이나 이 PC에서 연결한 저장소를 읽는다. 없거나 코드 보기를 껐으면 null. `scripts/analyze-try.mjs`도 쓴다. */
export function connectedSource(vars: Vars): Reader | null {
  const repo = currentRepo(vars);
  return repo && createSourceReader(repo, () => openRepo(repo, vars), () => isConnected(repo));
}

/** 실행 하나의 로그 전체. 못 찾으면 null. `scripts/analyze-try.mjs`도 쓴다. */
export async function readLog(env: Env, vars: Vars, source: Source, task: Pick<Task, "task_id" | "started_at" | "stopped_at">, signal: AbortSignal) {
  // 쓸 때만 SDK를 읽는다.
  const [{ createAws }, providers] = await Promise.all([
    import("../../collector/src/aws.ts"),
    import("@aws-sdk/credential-providers"),
  ]);
  const aws = createAws(
    vars("AWS_REGION")!,
    { credentials: credentialsFor(source, providers), logger: silent },
    signal,
  );
  const [since, until] = [Date.parse(task.started_at) - MARGIN, Date.parse(task.stopped_at) + MARGIN];
  return aws.runLog(batchEnv(env, vars), task.task_id, new Date(since), new Date(until));
}

async function analyzeOne(env: Env, vars: Vars, source: Source, reader: Reader | null, choice: AiChoice, task: Task, signal: AbortSignal, deadline: number) {
  let result: Result | { error: Reason };
  let step: Reason = "cancelled";
  try {
    signal.throwIfAborted(); // 맡는 사이에 멈췄다.
    step = "aws";
    const events = await within(signal, readLog(env, vars, source, task, signal));
    work().denied.delete(env.key);
    step = "failed";
    const log = trimLog(events ?? []);
    if (log.lines.length === 0) result = { error: "nolog" };
    else {
      const found = events && reader ? await reader.read(events, task.commit, signal) : null;
      const answer = await diagnose(choice, { ...log, source: found, connected: reader?.connected, chosen: () => sameModel(readAi().choice, choice) }, signal, deadline);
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
    // 취소됐으면 AWS 로그인이 바뀌었을 수 있다. 전의 로그인에서 난 오류로 새 로그인의 상태를 바꾸지 않는다.
    if (step === "aws" && !signal.aborted) {
      if (stateOf(error) === "disconnected") forgetAws(); // 권한만 부족한 것은 로그인이 풀린 것이 아니다.
      if (/^(?:AccessDenied(?:Exception)?|ResourceNotFoundException)$/.test(name)) work().denied.set(env.key, Date.now() + DENIED_WAIT);
    }
    if (error instanceof DiagnoseError && error.rejected) reject(choice, error.rejected === "key" ? "login" : "limit");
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

/** 저장할 열이 있는지 본다. 예전 SQL이면 분석해도 저장하지 못한다. */
async function checkSql(db: SupabaseClient) {
  const { error } = await db.from("analyses").select("prompt").limit(0);
  work().needsSql = /^(?:PGRST20[45]|42P01|42703)$/.test(error?.code ?? "");
  return error;
}

async function analyzeAll(env: Env, vars: Vars, source: Source, db: SupabaseClient, choice: AiChoice, signal: AbortSignal, deadline: number) {
  // 쓸 수 없는 AI로 실행을 맡지 않게 먼저 확인한다.
  const state = await checkAi(choice.ai, signal);
  if (state !== "ok") {
    if (state !== "unknown") reject(choice, state);
    return console.error("원인 분석을 시작하지 않음", state);
  }
  const old = await checkSql(db); // 한도를 쓰기 전에 확인한다.
  if (old) return console.error("원인 분석을 시작하지 않음", old.code);

  let reader: Reader | null = null;
  for (let i = 0; i < PER_CYCLE && !signal.aborted && Date.now() < deadline; i++) {
    // 그사이 모델을 바꿨거나, 자동 분석을 껐거나, 다른 환경에서 막혔으면 다음 실행을 맡지 않는다. 생각 깊이만 바꿨으면 새 깊이로 한다.
    const now = readAi();
    if (!now.choice || !now.auto || !sameModel(now.choice, choice) || isRejected(choice)) return;
    // 어느 실행을 맡을지는 데이터베이스가 정한다. 여러 PC가 함께 불러도 겹치지 않는다.
    const start = await db.rpc("start_analysis", { p_env: env.code });
    if (start.error) return console.error("원인 분석을 시작하지 못함", start.error.code);
    const task: Task | null = start.data;
    if (!task) return;

    if (!reader?.connected()) reader = connectedSource(vars);
    const result = await analyzeOne(env, vars, source, reader, now.choice, task, signal, deadline);
    const reason = await finish(env, db, task, result);
    if (reason && STOP.includes(reason)) return;
  }
}

/** 실패한 실행의 원인을 뒤에서 분석한다. 기다리지 않는다. `vars`는 수집할 때 읽은 설정이다. 자동 분석을 껐거나, AI를 고르지 않았거나 막혔거나, 로그를 읽을 수 없거나, 그 환경을 이미 하는 중이면 아무것도 하지 않는다. */
export function startAnalyze(env: Env, vars: Vars, source: Source, db: SupabaseClient) {
  const { choice, auto } = readAi();
  const now = work();
  if (!choice || !auto || isRejected(choice) || now.jobs.has(env.key) || Date.now() < (now.denied.get(env.key) ?? 0)) return;
  const cancel = new AbortController();
  now.jobs.set(env.key, cancel);
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(ANALYZE_LIMIT)]);
  void analyzeAll(env, vars, source, db, choice, signal, Date.now() + ANALYZE_LIMIT)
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
  | { error: "busy" | "blocked" | "setup" | "unread" | "key" | "aws" | "account" | "unreachable" | "ai" | "sql" | "closed" | "cancelled" | "failed" };

/**
 * 사람이 고른 실행 하나를 다시 분석한다. 맡을 때까지만 기다린다.
 * `prepare`는 AWS 연결을 확인하고 저장할 곳을 준비한다. 그사이 AWS 로그인이 바뀌면 시작하지 않는다.
 */
export async function redoAnalyze(env: Env, vars: Vars, source: Source, id: string, prepare: () => Promise<{ db: SupabaseClient } | { error: "key" | "aws" | "account" | "unreachable" | "failed" }>): Promise<RedoResult> {
  const { choice } = readAi();
  const now = work();
  if (!choice || isRejected(choice)) return { error: "blocked" };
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
    const state = await checkAi(choice.ai, signal);
    if (signal.aborted) return { error: "cancelled" };
    if (state === "unknown") return { error: "ai" };
    if (state !== "ok") {
      reject(choice, state);
      return { error: "blocked" };
    }
    if (isRejected(choice)) return { error: "blocked" }; // 확인하는 사이에 다른 환경에서 막혔다.
    if (await checkSql(ready.db)) return { error: now.needsSql ? "sql" : "failed" };
    if (signal.aborted) return { error: "cancelled" };
    // 확인하는 사이에 다른 모델을 골랐으면 고르지 않은 회사로 보내지 않는다. 생각 깊이만 바꿨으면 새 깊이로 한다.
    const latest = readAi().choice;
    if (!latest || !sameModel(latest, choice)) return { error: "cancelled" };
    const { data, error } = await ready.db.rpc("redo_analysis", { p_env: env.code, p_task_id: id });
    if (error) {
      console.error("분석을 다시 시작하지 못함", error.code);
      return { error: /^(?:PGRST20[245]|42P01|42703|42883)$/.test(error.code) ? "sql" : error.code === "42501" ? "closed" : "failed" };
    }
    if (data.skipped) return data.skipped === "limit" ? { skipped: "limit", retryIn: data.retry_in } : { skipped: data.skipped };
    if (signal.aborted) {
      await finish(env, ready.db, data, { error: "cancelled" });
      return { error: "cancelled" };
    }
    started = true;
    void analyzeOne(env, vars, source, connectedSource(vars), latest, data, signal, deadline)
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
  const { jobs, denied } = work();
  for (const cancel of jobs.values()) cancel.abort();
  jobs.clear();
  denied.clear();
}

/**
 * 이 PC에서 분석하는 중인지, 지금까지 끝낸 건수, 확인한 시각.
 * 화면은 분석 결과를 읽기 전에 부른다. 나중에 부르면 읽는 사이에 끝난 것을 놓친다.
 */
export const analyzeProgress = () => ({ running: work().jobs.size > 0, done: work().done, at: Date.now() });
