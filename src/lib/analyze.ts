import type { SupabaseClient } from "@supabase/supabase-js";
import { readEnv } from "../../collector/src/config.ts";
import { credentialsFor, silent, type Source } from "./aws";
import { checkKey, diagnose, DiagnoseError, type Diagnosis, type Rejection } from "./openrouter";
import { ENV } from "./runs";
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

/** `rejected`는 키가 거절된 이유. 키를 바꾸려면 앱을 다시 켜야 하므로 그때까지 분석하지 않는다. */
type Work = { running?: AbortController; done: number; rejected?: Rejection };
declare global {
  // `aws-login.ts`의 `batchmanAwsWork`와 같은 이유로 전역에 둔다.
  var batchmanAnalyze: Work | undefined;
}
const work = (): Work => (globalThis.batchmanAnalyze ??= { done: 0 });

const apiKey = () => process.env.OPENROUTER_API_KEY?.trim() || null;
/** 이 PC가 분석하지 않는 이유. 분석할 수 있으면 null. */
export const analyzeBlock = () => (apiKey() ? (work().rejected ?? null) : "nokey");

type Task = { task_id: string; lease: string; started_at: string; stopped_at: string };

/** 실행 하나의 로그 전체. 못 찾으면 null. `scripts/analyze-try.mjs`도 쓴다. */
export async function readLog(source: Source, task: Omit<Task, "lease">, signal: AbortSignal) {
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
  return aws.runLog(readEnv(process.env, ENV), task.task_id, new Date(since), new Date(until));
}

async function analyzeOne(source: Source, key: string, task: Task, signal: AbortSignal, deadline: number) {
  let result: Diagnosis | { error: Reason };
  let step: Reason = "aws";
  try {
    signal.throwIfAborted(); // 맡는 사이에 멈췄다.
    const events = await within(signal, readLog(source, task, signal));
    step = "failed";
    const log = trimLog(events ?? []);
    result = log.lines.length ? await diagnose(key, log, signal, deadline) : { error: "nolog" };
  } catch (error) {
    // 원문에는 로그나 계정 정보가 들어 있을 수 있어 분류한 이름만 남긴다.
    const name = error instanceof Error ? error.name : "";
    const before = signal.aborted ? "cancelled" : name === "LogTooLong" ? "long" : step;
    const reason = error instanceof DiagnoseError ? error.reason : before;
    if (error instanceof DiagnoseError && error.rejected) work().rejected = error.rejected;
    console.error("원인 분석 실패", reason, name);
    result = { error: reason };
  }
  return result;
}

async function analyzeAll(source: Source, db: SupabaseClient, key: string, signal: AbortSignal, deadline: number) {
  // 거절된 키로 실행을 맡지 않게 먼저 확인한다.
  const state = await checkKey(key, signal);
  if (state !== "ok") {
    if (state !== "unknown") work().rejected = state;
    return console.error("원인 분석을 시작하지 않음", state);
  }
  for (let i = 0; i < PER_CYCLE && !signal.aborted && Date.now() < deadline; i++) {
    // 어느 실행을 맡을지는 데이터베이스가 정한다. 여러 PC가 함께 불러도 겹치지 않는다.
    const start = await db.rpc("start_analysis", { p_env: ENV });
    if (start.error) return console.error("원인 분석을 시작하지 못함", start.error.code);
    const task: Task | null = start.data;
    if (!task) return;

    const result = await analyzeOne(source, key, task, signal, deadline);
    const reason = "error" in result ? result.error : null;
    const done = "error" in result ? null : result;
    const finish = await db.rpc("finish_analysis", {
      p_env: ENV,
      p_task_id: task.task_id,
      p_lease: task.lease,
      p_error: reason,
      p_model: done?.model ?? null,
      p_title: done?.title ?? null,
      p_points: done?.points ?? null,
      p_unknowns: done?.unknowns ?? null,
      p_evidence: done?.evidence ?? null,
    });
    if (finish.data !== true) console.error("원인 분석을 남기지 못함", finish.error?.code ?? "");
    work().done++;
    if (reason && STOP.includes(reason)) return;
  }
}

/** 실패한 실행의 원인을 뒤에서 분석한다. 기다리지 않는다. 키가 없거나 거절됐거나 이미 하는 중이면 아무것도 하지 않는다. */
export function startAnalyze(source: Source, db: SupabaseClient) {
  const key = apiKey();
  const now = work();
  if (!key || now.rejected || now.running) return;
  const cancel = (now.running = new AbortController());
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(ANALYZE_LIMIT)]);
  void analyzeAll(source, db, key, signal, Date.now() + ANALYZE_LIMIT)
    .catch((error) => console.error("원인 분석 실패", error instanceof Error ? error.name : ""))
    .finally(() => {
      if (now.running === cancel) now.running = undefined;
    });
}

/** 하던 분석을 멈춘다. 전의 AWS 로그인으로 로그를 더 읽지 않는다. */
export function cancelAnalyze() {
  const now = work();
  now.running?.abort();
  now.running = undefined;
}

/**
 * 이 PC에서 분석하는 중인지, 지금까지 끝낸 건수, 확인한 시각.
 * 화면은 분석 결과를 읽기 전에 부른다. 나중에 부르면 읽는 사이에 끝난 것을 놓친다.
 */
export const analyzeProgress = () => ({ running: work().running !== undefined, done: work().done, at: Date.now() });
