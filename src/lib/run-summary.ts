export type RunCount = { job: string | null; status: string; runs: number };

export type RunSummary = {
  failedJobs: number;
  total: number;
  succeeded: number;
  stopped: number;
  unknown: number;
};

/** 잡·상태별 실행 수를 첫 화면의 숫자로 바꾼다. 중지된 실행과 결과를 모르는 실행은 전체에도 실패에도 넣지 않는다. */
export function summarize(counts: RunCount[]): RunSummary {
  const sum = (status: string) =>
    counts.filter((c) => c.status === status).reduce((n, c) => n + c.runs, 0);

  const succeeded = sum("SUCCEEDED");
  return {
    // 같은 잡이 여러 번 실패해도 하나다. 이름을 모르는 실패는 모두 합쳐 하나로 센다.
    failedJobs: new Set(counts.filter((c) => c.status === "FAILED").map((c) => c.job)).size,
    total: succeeded + sum("FAILED"),
    succeeded,
    stopped: sum("STOPPED"),
    unknown: sum("UNKNOWN"),
  };
}

const STALE_AFTER = 30 * 60_000;

export function isStale(lastCollectedAt: Date, now: Date) {
  return now.getTime() - lastCollectedAt.getTime() > STALE_AFTER;
}
