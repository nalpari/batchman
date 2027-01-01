import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EcsRun, LogRun, UnknownRun } from "./runs.ts";

const CHUNK = 500;

/** Postgres가 받지 않는 글자(NUL, 짝이 없는 서로게이트)를 뺀다. 한 행에만 있어도 묶음 저장이 모두 실패한다. */
const storable = <T extends object>(row: T) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value]),
  );

/** 접근 규칙을 건너뛰는 secret 키로 쓴다. 터미널 수집기만 쓴다. */
export const createStore = (url: string, secretKey: string) =>
  storeWith(createClient(url, secretKey, { auth: { persistSession: false } }));

/** 받은 클라이언트의 권한으로 읽고 쓴다. */
export function storeWith(db: SupabaseClient) {
  function check({ error }: { error: { message: string } | null }) {
    if (error) throw new Error(`Supabase 저장 실패: ${error.message}`);
  }

  async function save(runs: (EcsRun | LogRun | UnknownRun)[], ignoreDuplicates: boolean) {
    const collected_at = new Date().toISOString();
    for (let i = 0; i < runs.length; i += CHUNK) {
      const rows = runs.slice(i, i + CHUNK).map((run) => storable({ ...run, collected_at }));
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
            .update(storable({ ...result, collected_at }))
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
      const { data, error } = await db
        .from("environments")
        .update({ last_collected_at: at.toISOString(), last_error: null })
        .eq("code", env)
        .select("code");
      check({ error });
      // 권한이 없거나 행이 없으면 오류 없이 아무것도 바뀌지 않는다.
      if (data?.length !== 1) throw new Error("Supabase 저장 실패: 수집 시각이 바뀌지 않았습니다.");
    },

    /** `reason`은 분류한 이름이다. 허용된 사람은 모두 읽을 수 있어 오류 원문을 넣지 않는다. */
    async markFailed(env: string, reason: string) {
      check(await db.from("environments").update({ last_error: reason }).eq("code", env));
    },
  };
}

export type Store = ReturnType<typeof storeWith>;
