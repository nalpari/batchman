import { createClient } from "@/lib/supabase/server";
import { summarize } from "./run-summary";

const DAY = 24 * 60 * 60_000;

/**
 * 지난 24시간의 실행 요약. 조회에 실패하면 null.
 * 로그인한 사람의 권한으로 읽는다. `getAllowedUser()`로 확인한 뒤에 부른다.
 */
export async function getRecentRuns(env: string) {
  const now = new Date();
  const supabase = await createClient();
  const [counts, environment] = await Promise.all([
    supabase.rpc("run_counts", {
      p_env: env,
      p_since: new Date(now.getTime() - DAY).toISOString(),
    }),
    supabase.from("environments").select("last_collected_at").eq("code", env).maybeSingle(),
  ]);

  const error = counts.error ?? environment.error;
  if (error) {
    console.error("실행 기록 조회 실패", { code: error.code, message: error.message });
    return null;
  }

  const last = environment.data?.last_collected_at;
  return { summary: summarize(counts.data), lastCollectedAt: last ? new Date(last) : null, now };
}
