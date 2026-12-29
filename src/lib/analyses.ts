import { createClient } from "@/lib/supabase/server";
import type { Confirmed, Evidence, Point } from "./openrouter";
import { REPO_KINDS, type RepoKind } from "./repo-client";
import type { Failure } from "./run-lanes";

const DAY = 24 * 60 * 60_000;
/** 첫 화면에 보이는 최대 건수. */
export const LIST_LIMIT = 50;
/** `start_analysis()`가 다른 PC에 넘기는 시간과, 그만두는 횟수. */
const EXPIRES = 10 * 60_000;
const MAX_ATTEMPTS = 3;

/** 실행 기록을 읽는 열. 종료 사유는 수집할 때 가린 글이다. */
const RUN = "task_id, job_name, schedule_name, started_at, stopped_at, exit_code, stop_code, stop_reason";
type Run = Failure & {
  task_id: string;
  job_name: string | null;
  schedule_name: string | null;
  started_at: string | null;
  stopped_at: string;
};
type Row = {
  task_id: string;
  status: "ANALYZING" | "DONE" | "FAILED";
  attempts: number;
  started_at: string;
  error: string | null;
  title: string | null;
  /** 버튼으로 다시 받는 중이면 시작한 시각, 이전 결과를 두고 실패했으면 그 이유. 목록에서는 읽지 않는다. */
  redo_started_at?: string | null;
  redo_error?: string | null;
};

export type Analysis =
  | { state: "done"; title: string }
  | { state: "analyzing" }
  /** 아직 하지 않았다. 다음 수집이 끝나면 한다. */
  | { state: "waiting" }
  /** 실패했다. `final`이면 더 하지 않는다. */
  | { state: "failed"; error: string; final: boolean }
  /** 컨테이너가 시작하지 못해 로그가 없다. */
  | { state: "nolog" }
  /** 24시간이 지나도록 분석하지 못했다. */
  | { state: "old" };

/** 이전 결과를 둔 채 다시 받는 중인지와, 다시 받지 못한 이유. `since`는 하는 중이면 시작한 시각이다. */
export function redoOf(row: Row | undefined, now: Date) {
  const running = !!row?.redo_started_at && now.getTime() - Date.parse(row.redo_started_at) <= EXPIRES;
  // 앱이 도중에 꺼지면 시작한 시각만 남는다.
  return { running, error: running ? null : (row?.redo_error ?? (row?.redo_started_at ? "failed" : null)), since: running ? row!.redo_started_at! : null };
}

export function analysisOf(run: Pick<Run, "started_at" | "stopped_at">, row: Row | undefined, now: Date): Analysis {
  if (row?.status === "DONE") return { state: "done", title: row.title ?? "" };
  const expired = row?.status === "ANALYZING" && now.getTime() - Date.parse(row.started_at) > EXPIRES;
  if ((row?.status === "ANALYZING" && !expired) || redoOf(row, now).running) return { state: "analyzing" };
  if (!run.started_at) return { state: "nolog" };
  const old = now.getTime() - Date.parse(run.stopped_at) > DAY;
  if (row && (row.attempts >= MAX_ATTEMPTS || row.status === "FAILED")) {
    return { state: "failed", error: row.error ?? "failed", final: old || row.attempts >= MAX_ATTEMPTS };
  }
  return { state: old ? "old" : "waiting" };
}

/** 기다리면 결과가 나올 수 있는지. */
export const isUnfinished = (analysis: Analysis) =>
  analysis.state === "analyzing" || analysis.state === "waiting" || (analysis.state === "failed" && !analysis.final);

const nameOf = (run: Run) => run.job_name ?? run.schedule_name ?? "이름을 모르는 배치";

/** 분석 결과를 읽지 못했을 때. SQL을 아직 실행하지 않았으면 테이블이 없다. */
function logError(what: string, error: { code: string }) {
  console.error(`${what} 조회 실패`, error.code);
}

/**
 * `now`까지 24시간 동안 실패한 실행. 최근 것부터 `LIST_LIMIT`건. 조회에 실패하면 null.
 * 로그인한 사람의 권한으로 읽는다. `getAllowedUser()`로 확인한 뒤에 부른다.
 */
export async function getFailures(env: string, now: Date) {
  const supabase = await createClient();
  const since = new Date(now.getTime() - DAY).toISOString();
  // 분석은 실행이 끝난 뒤에 시작하므로 같은 시각부터 보면 된다. 실행을 기다리지 않고 함께 읽는다.
  const analyses = supabase
    .from("analyses")
    .select("task_id, status, attempts, started_at, error, title")
    .eq("env", env)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .overrideTypes<Row[], { merge: false }>();
  const failed = supabase
    .from("runs")
    .select(RUN)
    .eq("env", env)
    .eq("status", "FAILED")
    .gte("stopped_at", since)
    .lt("stopped_at", now.toISOString())
    .order("stopped_at", { ascending: false })
    .limit(LIST_LIMIT + 1)
    .overrideTypes<Run[], { merge: false }>();
  const [{ data: runs, error }, rows] = await Promise.all([failed, analyses]);
  if (error) return logError("실패한 실행", error), null;
  if (runs.length === 0) return { items: [], more: false, unread: false };

  const shown = runs.slice(0, LIST_LIMIT);
  if (rows.error) logError("원인 분석", rows.error);
  const byTask = new Map((rows.data ?? []).map((row) => [row.task_id, row]));
  return {
    items: shown.map((run) => ({
      id: run.task_id,
      name: nameOf(run),
      stoppedAt: new Date(run.stopped_at),
      analysis: analysisOf(run, byTask.get(run.task_id), now),
    })),
    more: runs.length > LIST_LIMIT,
    /** 분석 결과를 읽지 못해 무엇이 분석됐는지 모른다. */
    unread: rows.error !== null,
  };
}

const list = <T,>(value: unknown, ok: (item: T) => boolean) =>
  Array.isArray(value) ? (value as (T | null)[]).filter((item): item is T => item !== null && ok(item)) : [];

/** 실패한 실행 하나와 분석 결과. 없으면 null, 조회에 실패하면 "error". */
export async function getFailure(env: string, id: string) {
  const now = new Date();
  const supabase = await createClient();
  const [run, analysis] = await Promise.all([
    supabase.from("runs").select(RUN).match({ env, task_id: id, status: "FAILED" }).maybeSingle().overrideTypes<Run, { merge: false }>(),
    supabase.from("analyses").select("*").match({ env, task_id: id }).maybeSingle(),
  ]);
  if (run.error) return logError("실패한 실행", run.error), "error";
  if (!run.data) return null;
  if (analysis.error) logError("원인 분석", analysis.error);

  const { points, unknowns, confirmed, evidence, model, finished_at, prompt, source_kind, source_repo, source_ref, source_built } = analysis.data ?? {};
  const isRef = (ref: unknown) => typeof (ref as { file?: unknown } | null)?.file === "string" && typeof (ref as { line?: unknown }).line === "number";
  return {
    name: nameOf(run.data),
    stoppedAt: new Date(run.data.stopped_at),
    /** AWS가 준 종료 정보. */
    ended: { exit_code: run.data.exit_code, stop_code: run.data.stop_code, stop_reason: run.data.stop_reason } satisfies Failure,
    analysis: analysisOf(run.data, analysis.data ?? undefined, now),
    redo: redoOf(analysis.data ?? undefined, now),
    /** 컨테이너가 시작해 분석할 로그가 있는지. */
    hasLog: run.data.started_at !== null,
    unread: analysis.error !== null,
    // 테이블은 아무 JSON이나 담을 수 있어, 화면이 깨지지 않게 모양이 맞는 것만 쓴다.
    points: list<Point>(points, ({ text, lines }) => typeof text === "string" && Array.isArray(lines)),
    /** 다시 실행하라는 뜻으로 보여 뺀 문장의 수는 첫 설명에 들어 있다. */
    unknowns: list<string>(unknowns, (text) => typeof text === "string"),
    /** 소스로 확인한 점. 소스를 보지 않았으면 null. */
    confirmed: Array.isArray(confirmed)
      ? list<Confirmed>(confirmed, ({ text, refs }) => typeof text === "string" && Array.isArray(refs) && refs.every(isRef))
      : null,
    /** 이 기능이 생기기 전에 분석했으면 null. */
    prompt: typeof prompt === "string" ? prompt : null,
    /** 참조한 저장소. `ref`가 없으면 연결은 돼 있었지만 로그의 코드를 찾지 못한 것이다. */
    source:
      typeof source_repo === "string" && Object.hasOwn(REPO_KINDS, String(source_kind))
        ? { kind: source_kind as RepoKind, repo: source_repo, ref: typeof source_ref === "string" ? source_ref : null, built: source_built === true }
        : null,
    evidence: list<Evidence>(evidence, ({ n, text }) => typeof n === "number" && typeof text === "string"),
    model: typeof model === "string" ? model : null,
    analyzedAt: finished_at ? new Date(finished_at) : null,
  };
}
