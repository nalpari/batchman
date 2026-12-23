import type { RunCount } from "./run-summary";

export type Failure = {
  exit_code: number | null;
  stop_code: string | null;
  stop_reason: string | null;
};

/** `run_lanes()`의 한 행. 배치 하나의 실행을 끝난 순서로 담는다. 시각은 1970년부터 센 초. */
export type LaneRow = {
  job: string | null;
  runs: [status: string, startedAt: number, stoppedAt: number][];
  last_failure: Failure | null;
};

/** 30분 한 칸. `unknown`은 아직 수집하지 않았거나 결과를 모르는 칸이라, 실행이 없는 `empty`와 다르다. */
export type Cell = { state: "ok" | "failed" | "empty" | "unknown"; text: string };

export type Lane = {
  name: string;
  cells: Cell[];
  /** 끝까지 돌았거나 실패한 실행 수. */
  total: number;
  failures: number;
  stopped: number;
  unknown: number;
  /** 가장 최근 실패의 시각과 이유. 실패가 없으면 null. */
  last: { at: string; reason: string } | null;
};

const DAY = 24 * 60 * 60;
const CELL = 30 * 60;
const CELLS = DAY / CELL;
const KST = 9 * 60 * 60;

const seconds = (date: Date) => date.getTime() / 1000;

const clock = (at: number) => new Date((at + KST) * 1000).toISOString().slice(11, 16);

const day = (at: number) => Math.floor((at + KST) / DAY);

/** 지난 24시간은 이틀에 걸치므로 어제면 어제라고 적는다. */
const clockWithDay = (at: number, now: Date) =>
  `${day(at) < day(seconds(now)) ? "어제 " : ""}${clock(at)}`;

/** 칸의 시작 시각들. 정각과 30분에 맞추고, 마지막 칸이 지금을 포함한다. */
function cellStarts(now: Date) {
  const end = Math.ceil(seconds(now) / CELL) * CELL;
  return Array.from({ length: CELLS }, (_, i) => end - (CELLS - i) * CELL);
}

/** 실행을 끝난 시각의 칸에 나눠 담는다. 24시간의 앞쪽 끝에 남는 몇 분은 첫 칸에 합친다. */
function toCells(runs: LaneRow["runs"], now: Date, lastCollectedAt: Date | null): Cell[] {
  const starts = cellStarts(now);
  const collected = lastCollectedAt ? seconds(lastCollectedAt) : -Infinity;
  const byCell = Map.groupBy(runs, ([, , at]) => Math.max(0, Math.floor((at - starts[0]) / CELL)));

  return starts.map((start, i) => {
    const from = i === 0 ? seconds(now) - DAY : start;
    const last = i === CELLS - 1;
    const to = last ? seconds(now) : start + CELL;
    // 칸의 모양과 글이 이 판정을 함께 쓴다. 분 단위는 글에 적을 때만 쓴다.
    const complete = collected >= to;
    // 칸이 시작한 분에 수집을 마쳤으면 "08:00까지 수집"이라고 적어도 뜻이 없다.
    const until = !complete && collected > from && clock(collected) !== clock(from) ? clock(collected) : null;
    const inCell = byCell.get(i) ?? [];
    const count = (wanted: string) => inCell.filter(([status]) => status === wanted).length;
    const [failed, stopped, unknown] = [count("FAILED"), count("STOPPED"), count("UNKNOWN")];
    const total = count("SUCCEEDED") + failed;

    const found = [
      total > 0 && `${total}번 실행`,
      failed > 0 && `${failed}번 실패`,
      stopped > 0 && `${stopped}번 중지`,
      unknown > 0 && `${unknown}번 결과 모름`,
    ].filter(Boolean);

    return {
      state: failed > 0 ? "failed" : total + stopped > 0 ? "ok" : unknown > 0 || !complete ? "unknown" : "empty",
      text: [
        `${clockWithDay(from, now)}~${last ? "지금" : clock(to)}`,
        found.join(", ") || (complete || until ? "실행 없음" : "수집 전"),
        until && `${until}까지 수집`,
      ]
        .filter(Boolean)
        .join(" · "),
    };
  });
}

/**
 * `now`부터 끝난 실행을 뺀다. 기준 시각을 잡고 조회하는 사이에 저장된 실행이 섞일 수 있다.
 * 끝난 시각은 소수를 버린 초라서 `now`도 초 단위로 맞춰야 정확하다.
 */
export const endedBefore = (rows: LaneRow[], now: Date): LaneRow[] =>
  rows.map((row) => {
    const runs = row.runs.filter(([, , stoppedAt]) => stoppedAt < seconds(now));
    const lastFailure = (list: LaneRow["runs"]) => list.findLast(([status]) => status === "FAILED");
    // 가장 최근 실패가 빠졌으면 종료 정보도 버린다. 남은 실패의 것이 아니다.
    const same = lastFailure(runs) === lastFailure(row.runs);
    return { ...row, runs, last_failure: same ? row.last_failure : null };
  });

export const toCounts = (rows: LaneRow[]): RunCount[] =>
  rows.flatMap(({ job, runs }) => runs.map(([status]) => ({ job, status, runs: 1 })));

/** AWS의 종료 정보를 짧은 글로 바꾼다. */
export function failureReason({ exit_code, stop_code, stop_reason }: Failure) {
  if (stop_reason?.startsWith("OutOfMemory")) return "메모리가 부족해 강제로 종료됨";
  if (stop_code === "TaskFailedToStart") {
    const error = stop_reason?.match(/^\w+(?:Error|Exception)\b/)?.[0];
    return error ? `시작하지 못함 (${error})` : "시작하지 못함";
  }
  if (stop_code && stop_code !== "EssentialContainerExited") return `AWS가 중단시킴 (${stop_code})`;
  if (exit_code === null) return "종료 정보 없음";
  if (exit_code === 137) return "강제로 종료됨 (종료 코드 137)";
  return `종료 코드 ${exit_code}`;
}

/** 배치별 줄. 실패가 있는 배치는 최근에 실패한 것부터. 끝까지 돌거나 실패한 실행이 없는 배치는 뺀다. */
export function toLanes(rows: LaneRow[], now: Date, lastCollectedAt: Date | null) {
  const failed: { lane: Lane; at: number }[] = [];
  const passed: Lane[] = [];

  for (const { job, runs, last_failure } of rows) {
    const count = (wanted: string) => runs.filter(([status]) => status === wanted).length;
    const failures = count("FAILED");
    const lane = {
      name: job ?? "이름을 모르는 배치",
      cells: toCells(runs, now, lastCollectedAt),
      total: count("SUCCEEDED") + failures,
      failures,
      stopped: count("STOPPED"),
      unknown: count("UNKNOWN"),
    };

    const last = runs.findLast(([status]) => status === "FAILED");
    if (last) {
      const at = last[2];
      const reason = last_failure ? failureReason(last_failure) : "종료 정보 없음";
      failed.push({ lane: { ...lane, last: { at: clockWithDay(at, now), reason } }, at });
    } else if (lane.total > 0) {
      passed.push({ ...lane, last: null });
    }
  }

  return { failed: failed.sort((a, b) => b.at - a.at).map(({ lane }) => lane), passed };
}

/** 한국 시간으로 3시간마다의 눈금과 그 시각에 시작하는 칸. */
export const hourTicks = (now: Date) =>
  cellStarts(now).flatMap((start, cell) => {
    const hour = ((start + KST) % DAY) / 3600;
    return hour % 3 === 0 ? [{ cell, label: `${hour}시` }] : [];
  });
