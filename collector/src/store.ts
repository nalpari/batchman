import { createClient } from "@supabase/supabase-js";
import type { EcsRun, LogRun, UnknownRun } from "./runs.ts";

const CHUNK = 500;

export function createStore(url: string, secretKey: string) {
  const db = createClient(url, secretKey, { auth: { persistSession: false } });

  function check({ error }: { error: { message: string } | null }) {
    if (error) throw new Error(`Supabase 저장 실패: ${error.message}`);
  }

  async function save(runs: (EcsRun | LogRun | UnknownRun)[], ignoreDuplicates: boolean) {
    const collected_at = new Date().toISOString();
    for (let i = 0; i < runs.length; i += CHUNK) {
      const rows = runs.slice(i, i + CHUNK).map((run) => ({ ...run, collected_at }));
      check(await db.from("runs").upsert(rows, { onConflict: "env,task_id", ignoreDuplicates }));
    }
  }

  return {
    async lastCollectedAt(env: string) {
      const { data, error } = await db
        .from("environments")
        .select("last_collected_at")
        .eq("code", env)
        .maybeSingle();
      if (error) throw new Error(`Supabase 조회 실패: ${error.message}`);
      if (!data) throw new Error(`environments 테이블에 ${env}이(가) 없습니다.`);
      return data.last_collected_at ? new Date(data.last_collected_at) : null;
    },

    saveEcsRuns: (runs: EcsRun[]) => save(runs, false),

    /** 종료 코드가 없는 기록이므로 이미 있는 기록을 덮어쓰지 않는다. */
    addMissingRuns: (runs: (LogRun | UnknownRun)[]) => save(runs, true),

    /** 결과를 몰랐던 기록만 로그에서 찾은 결과로 바꾼다. ECS에서 읽은 기록은 건드리지 않는다. */
    async resolveRuns(runs: LogRun[]) {
      const collected_at = new Date().toISOString();
      for (const { env, task_id, ...result } of runs) {
        check(
          await db
            .from("runs")
            .update({ ...result, collected_at })
            .match({ env, task_id, status: "UNKNOWN" }),
        );
      }
    },

    /** 결과를 모르는 실행의 태스크 ID와 끝난 것을 처음 알아챈 시각. */
    async unknownRuns(env: string, since: Date) {
      const { data, error } = await db
        .from("runs")
        .select("task_id, stopped_at")
        .eq("env", env)
        .eq("status", "UNKNOWN")
        .gte("stopped_at", since.toISOString());
      if (error) throw new Error(`Supabase 조회 실패: ${error.message}`);
      return new Map(data.map((run) => [run.task_id as string, new Date(run.stopped_at)]));
    },

    async markCollected(env: string, at: Date) {
      check(
        await db
          .from("environments")
          .update({ last_collected_at: at.toISOString(), last_error: null })
          .eq("code", env),
      );
    },

    async markFailed(env: string, reason: string) {
      check(
        await db.from("environments").update({ last_error: reason.slice(0, 500) }).eq("code", env),
      );
    },
  };
}

export type Store = ReturnType<typeof createStore>;
