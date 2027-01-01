import { createClient } from "@/lib/supabase/server";
import { endedBefore, toCounts } from "./run-lanes";
import { summarize } from "./run-summary";

const DAY = 24 * 60 * 60_000;

/** 이 PC의 시계가 데이터베이스보다 느릴 수 있는 만큼. 이보다 앞선 수집 시각은 시계가 빠른 PC가 남긴 것이다. */
const CLOCK_GAP = 5 * 60_000;

/** 화면의 기준 시각. 실행의 끝난 시각이 초 단위라 초 단위로 맞춘다. */
export const currentTime = () => new Date(Math.floor(Date.now() / 1000) * 1000);

/**
 * `now`까지 24시간의 실행 기록. 조회에 실패하면 null.
 * 숫자와 도표가 어긋나지 않도록 한 번 조회한 결과로 둘 다 만든다.
 * 로그인한 사람의 권한으로 읽는다. `getAllowedUser()`로 확인한 뒤에 부른다.
 */
export async function getRecentRuns(env: string, now: Date) {
  const supabase = await createClient();
  const [lanes, environment] = await Promise.all([
    supabase.rpc("run_lanes", {
      p_env: env,
      p_since: new Date(now.getTime() - DAY).toISOString(),
    }),
    supabase.from("environments").select("last_collected_at").eq("code", env).maybeSingle(),
  ]);

  const error = lanes.error ?? environment.error;
  if (error) {
    console.error("실행 기록 조회 실패", error.code);
    return null;
  }

  const rows = endedBefore(lanes.data, now);
  const written = environment.data?.last_collected_at;
  const last = written ? new Date(written) : null;
  return {
    rows,
    summary: summarize(toCounts(rows)),
    // 미래의 시각이면 언제 수집했는지 모르는 것이다.
    lastCollectedAt: last && last.getTime() - now.getTime() <= CLOCK_GAP ? last : null,
    now,
  };
}
