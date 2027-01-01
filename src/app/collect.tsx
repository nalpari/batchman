"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useEffectEvent, useRef, useState } from "react";
import type { AwsStatus } from "@/lib/aws";
import type { collectFailures, CollectResult } from "@/lib/collect";
import { type Env, findEnv } from "@/lib/envs";
import { ask, ENV_SQL } from "./aws-login";
import styles from "./aws-status.module.css";

const MINUTE = 60_000;
/** 자동 수집은 매시 0분, 10분, 20분…에 한다. 한 번만 하게 하는 것은 데이터베이스다. */
const SLOT = 10 * MINUTE;
/** 여러 PC가 한꺼번에 묻지 않게 이 안에서 조금씩 늦춘다. */
const SPREAD = 20_000;
/** 이보다 늦었으면(숨겨진 탭, 절전) 지난 것을 메우지 않고 다음 때를 기다린다. */
const LATE = MINUTE;
/** 상태를 확인하지 못했을 때 다시 확인하기까지의 간격. 다 쓰면 탭을 다시 볼 때까지 멈춘다. */
const RECHECK = [0.5, 1, 2, 5, 10].map((n) => n * MINUTE);

type Settled = Extract<CollectResult, { envs: unknown }>["envs"][number]["result"];
type Result = Exclude<CollectResult, { pending: true }> | { error: "lost" };

const SKIPPED = {
  running: "다른 사람이 수집하고 있습니다.",
  recent: "방금 수집해서 다시 하지 않았습니다.",
};
const ERROR = {
  setup: "수집 설정이 필요합니다.",
  unread: "배치 설정을 읽지 못해 수집하지 않았습니다. 잠시 뒤 다시 하세요.",
  closed: "이 환경은 앱에서 수집하도록 열려 있지 않습니다.",
  key: "로그인한 Key가 이 환경의 AWS 계정이 아니어서 수집하지 않았습니다. SSO로 로그인하세요.",
  account: "이 환경에 정한 AWS 계정이 아니어서 수집하지 않았습니다.",
  aws: "AWS 로그인이 풀려 수집하지 못했습니다.",
  unreachable: "AWS에 연결하지 못해 수집하지 못했습니다.",
  denied: "이 AWS 로그인에는 수집할 권한이 없습니다.",
  config: "수집 설정이 AWS와 맞지 않습니다.",
  save: "수집한 기록을 저장하지 못했습니다.",
  unfinished: "기록은 저장했지만 수집을 마쳤다고 남기지 못했습니다.",
  timeout: "수집이 너무 오래 걸려 멈췄습니다.",
  changed: "그사이 AWS 연결이 바뀌어 수집하지 않았습니다.",
  cancelled: "AWS 연결이 바뀌어 수집을 멈췄습니다.",
  failed: "수집하지 못했습니다.",
  lost: "batchman이 답하지 않습니다.",
};
const count = (n: number) => n.toLocaleString("ko-KR");

function describe(result: Settled | { error: "lost" }) {
  if ("error" in result) return ERROR[result.error];
  if ("skipped" in result) return SKIPPED[result.skipped];
  return [
    `실행 ${count(result.saved)}건 확인`,
    result.restored > 0 && `로그에서 ${count(result.restored)}건 확인`,
    result.unread > 0 && `결과 모름 ${count(result.unread)}건`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** `runs.ts`처럼 5분 넘게 앞선 시각은 시계가 빠른 PC가 남긴 것이라 언제인지 모르는 것으로 본다. */
export function ago(at: number | null, now: number) {
  if (at === null || at - now > 5 * MINUTE) return "수집한 적 없음";
  const minutes = Math.floor((now - at) / MINUTE);
  if (minutes < 1) return "방금 수집";
  if (minutes < 60) return `${minutes}분 전 수집`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간 전 수집` : `${Math.floor(hours / 24)}일 전 수집`;
}

/** `ms`만큼 쉰다. `signal`이 끝나면 타이머를 지우고 바로 돌아온다. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });

const spread = () => Math.random() * SPREAD;
const nextSlot = (now: number) => (Math.floor(now / SLOT) + 1) * SLOT + spread();

/** 다음에 자동으로 수집할 시각. 아직 정하지 않았으면 0. 환경을 바꾸면 컴포넌트가 새로 생기므로 밖에 둔다. 안에 두면 그때가 막 지난 사이에 한 차례를 건너뛴다. */
export const schedule = { due: 0 };

type Props = {
  /** 보고 있는 환경. 수집은 설정한 환경을 모두 한다. */
  env: Env["key"];
  state: AwsStatus["state"];
  /** 화면에 보이는 AWS 로그인. 수집을 시작할 때 서버의 것과 같은지 확인한다. */
  login: Pick<AwsStatus, "method" | "name" | "id">;
  /** 수집하기 전에 할 일. `missingSetup()`의 값이다. */
  missing: string[] | "env-sql" | "sql" | "closed" | "unknown" | null;
  /** 지금 수집할 수 있는 환경이 하나라도 있는지. */
  ready: boolean;
  /** 마지막 수집에서 실패한 환경. 화면을 새로 열어도 보이게 서버가 준다. */
  failures: ReturnType<typeof collectFailures>;
  /** 화면을 만들 때 이 PC에서 이미 돌고 있던 수집의 `job`. */
  collecting: string | null;
  /** 마지막 수집 시각과 기준 시각. 실행 기록을 조회하지 못했으면 null. */
  collected: { at: number | null; now: number } | null;
};

export function Collect({ env, state, login, missing, ready, failures, collecting, collected }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(collecting !== null);
  const [result, setResult] = useState<Result>();
  const [clock, setClock] = useState(0);
  /** `busy`는 다시 그려야 바뀌므로 겹쳐 부르는 것은 이 값으로 막는다. */
  const running = useRef(false);
  /** 기다리는 수집. 컴포넌트가 사라졌다 다시 생기면 이어서 묻는다. */
  const job = useRef(collecting);
  /** 지금 진행을 묻는 차례. 새로 수집하면 나머지 환경도 그쪽이 묻는다. */
  const turn = useRef<object>(undefined);
  const mounted = useRef<AbortController>(undefined);
  const recheck = useRef({ tries: 0, at: 0 });

  const unsure = ((state === "failed" || missing === "unknown") && !ready) || !collected;

  /** `auto`이면 건너뛴 이유를 보이지 않는다. 사용자가 누르지 않았기 때문이다. */
  async function follow(body: object, auto: boolean) {
    const signal = mounted.current?.signal;
    if (running.current || !signal) return;
    running.current = true;
    const mine = (turn.current = {});
    const stopped = () => signal.aborted || turn.current !== mine;
    const seen = new Set<Env["key"]>();
    setBusy(true);
    let answer = await ask<CollectResult>(body);
    while (!stopped() && "pending" in answer) {
      job.current = answer.job;
      const { done = [], running: left = [] } = answer;
      // 보고 있는 환경이 끝났으면 다른 환경을 기다리지 않고 보이고, 나머지는 끝나는 대로 더한다.
      if (done.length > seen.size && !left.includes(env)) settle({ envs: done }, auto, seen);
      await pause(2_000, signal);
      if (!stopped()) answer = await ask<CollectResult>({ action: "collected", job: answer.job });
    }
    if (stopped() || "pending" in answer) return;
    job.current = null;
    settle(answer, auto, seen);
  }
  /** 끝난 것을 보이고 다시 수집할 수 있게 한다. `seen`은 이 수집에서 이미 보인 환경이다. */
  function settle(settled: Result, auto: boolean, seen: Set<Env["key"]>) {
    running.current = false;
    const added = "envs" in settled ? settled.envs.filter(({ env }) => !seen.has(env)) : [];
    for (const { env } of added) seen.add(env);
    // 다른 PC가 하는 중이거나 이 PC의 시계가 빨라 일찍 물었다.
    const waits = added.flatMap(({ result }) => ("skipped" in result ? result.retryIn : []));
    if (auto && waits.length) schedule.due = Date.now() + Math.min(...waits) * 1000 + spread();
    const error = "error" in settled ? settled.error : null;
    // 새 숫자가 올 때까지 "수집 중..."으로 두고 함께 바꾼다.
    startTransition(() => {
      setBusy(false);
      setClock(Date.now());
      setResult(auto && "envs" in settled ? { envs: settled.envs.filter(({ result }) => !("skipped" in result)) } : settled);
      // 실패해도 일부는 저장됐거나 AWS 로그인이 바뀌었을 수 있어 화면을 새로 받는다.
      // 다른 사람이 수집하는 중이어도 이 PC의 원인 분석은 시작됐을 수 있다.
      if (error !== "lost") router.refresh();
    });
  }
  const start = (auto: boolean) => follow({ action: "collect", auto, login }, auto);

  /** 연결을 끊은 것이 아니라 확인하지 못한 것이면 정해 둔 횟수만 화면을 새로 받는다. */
  function checkAgain(now: number) {
    const { tries, at } = recheck.current;
    if (tries >= RECHECK.length) return MINUTE;
    if (!at) recheck.current.at = now + RECHECK[tries];
    else if (now >= at) {
      recheck.current = { tries: tries + 1, at: now + (RECHECK[tries + 1] ?? 0) };
      startTransition(() => router.refresh());
    }
    return recheck.current.at - now;
  }

  /** 지금 할 일을 하고, 다음에 확인할 때까지의 시간을 돌려준다. */
  const tick = useEffectEvent(() => {
    const now = Date.now();
    if (document.hidden || running.current) return MINUTE;
    if (unsure) return checkAgain(now);
    recheck.current = { tries: 0, at: 0 };
    if (!ready) {
      schedule.due = 0;
      return MINUTE;
    }
    if (!schedule.due || now > schedule.due + LATE) schedule.due = nextSlot(now);
    if (now < schedule.due) return schedule.due - now;
    schedule.due = nextSlot(now);
    void start(true);
    return MINUTE;
  });

  useEffect(() => {
    const life = new AbortController();
    mounted.current = life;
    running.current = false;
    const resume = setTimeout(() => {
      if (job.current) void follow({ action: "collected", job: job.current }, false);
      else setBusy(false);
    });
    return () => {
      clearTimeout(resume);
      life.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 나타나고 사라질 때만 한다.
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      clearTimeout(timer);
      setClock(Date.now());
      timer = setTimeout(wake, Math.min(MINUTE, Math.max(1, tick())));
    };
    const show = () => {
      if (document.hidden) return;
      if (recheck.current.tries >= RECHECK.length) recheck.current = { tries: 0, at: 0 };
      wake();
    };
    // 화면을 그린 뒤에 확인한다. `next dev`가 effect를 두 번 돌려도 한 번만 부른다.
    timer = setTimeout(wake);
    document.addEventListener("visibilitychange", show);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", show);
    };
  }, [ready, unsure, busy]);

  // 조회에 실패했다는 것은 제목이 알린다. 위의 타이머만 남겨 다시 확인한다.
  if (!collected) return null;
  // 보고 있는 환경의 결과는 할 일이 없으면 바로 보이고, 다른 환경은 실패했을 때만 펼쳐 볼 수 있게 알린다. 요청이 통째로 실패했으면 언제나 보인다.
  const envs: { env: Env["key"]; result: Settled }[] = result ? ("envs" in result ? result.envs : []) : failures.map(({ env, error }) => ({ env, result: { error } }));
  const own = result && "error" in result ? result : !missing && envs.find((one) => one.env === env)?.result;
  const others = envs.flatMap(({ env: key, result }) => (key !== env && "error" in result ? [{ name: findEnv(key)!.name, result }] : []));
  return (
    <div className={styles.collect} aria-live="off">
      {own && !busy && (
        <p role="status" className={"error" in own ? styles.error : undefined}>
          {describe(own)}
        </p>
      )}
      {others.length > 0 && !busy && (
        <details className={styles.help}>
          <summary className={styles.error}>
            <u>{others.map(({ name }) => name).join(", ")} 수집 안 됨</u>
          </summary>
          <div>
            {others.map(({ name, result }) => (
              <p key={name}>
                {name}: {describe(result)}
              </p>
            ))}
          </div>
        </details>
      )}
      <p>{ago(collected.at, Math.max(clock, collected.now))}</p>
      {missing && (
          <details className={styles.help}>
            <summary>
              <u>{missing === "unknown" ? "수집할 수 있는지 확인하지 못했습니다" : "수집 설정이 필요합니다"}</u>
            </summary>
            <div>
              {missing === "sql" || missing === "env-sql" ? (
                <>
                  <p>Supabase의 SQL Editor에서 이 파일을 실행한 뒤 새로고침하세요.</p>
                  <code>{missing === "sql" ? "supabase/migrations/20261224052000_app_collect.sql" : ENV_SQL}</code>
                </>
              ) : missing === "unknown" ? (
                <p>Supabase가 답하지 않았습니다. 잠시 뒤 저절로 다시 확인합니다.</p>
              ) : missing === "closed" ? (
                <p>이 환경은 앱에서 수집하도록 열려 있지 않습니다. 관리자에게 알려 주세요.</p>
              ) : (
                <>
                  <p>Supabase의 배치 설정(env 표)에 이 값이 없거나 모양이 틀립니다. 관리자에게 알려 주세요.</p>
                  {missing.map((name) => (
                    <code key={name}>{name}</code>
                  ))}
                </>
              )}
            </div>
          </details>
      )}
      {ready && (
        <button className="btn line" type="button" disabled={busy} onClick={() => start(false)}>
          {busy ? "수집 중..." : "지금 수집"}
        </button>
      )}
    </div>
  );
}
