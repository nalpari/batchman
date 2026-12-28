"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import type { analyzeProgress } from "@/lib/analyze";
import { ask } from "./aws-login";

const SECOND = 1_000;
/** 이 PC가 분석하는 중이면 자주, 아니면 뜸하게 묻는다. */
const INTERVAL = 5 * SECOND;
const IDLE = 15 * SECOND;
/** 다른 PC가 끝낸 것은 물어서 알 수 없어, 끝나지 않은 것이 보이면 이 간격으로 화면을 새로 받는다. 다 쓰면 멈춘다. */
const RECHECK = [0.5, 1, 2, 5, 10].map((minutes) => minutes * 60 * SECOND);
/** 이어서 답을 못 받거나, 새로 받아도 화면이 그대로면 이만큼만 더 해 본다. */
const PATIENCE = 3;

type Progress = ReturnType<typeof analyzeProgress>;
/** 진행은 화면의 분석 결과를 읽기 전에 확인한 것이다. `unfinished`는 화면에 보이는, 끝나지 않은 실행의 ID를 이은 것. 다시 받는 중이면 `ID@시작한 시각`이다. */
type Props = Progress & { unfinished: string };

/** 분석이 끝나거나 숨겼던 탭을 다시 보면 화면을 새로 받는다. */
export function AnalysisWatch({ running, done, at, unfinished }: Props) {
  const router = useRouter();
  /** 화면을 새로 받아도 이어서 센다. 아니면 끝없이 새로 받는다. */
  const tries = useRef(0);
  const known = useRef<string[]>([]);

  useEffect(() => {
    const ids = unfinished.split(",").filter(Boolean);
    // 처음 보는 실패나 새로 시작한 다시 받기가 있으면 처음부터 다시 확인한다.
    if (ids.some((id) => !known.current.includes(id))) tries.current = 0;
    known.current = [...new Set([...known.current, ...ids])];
    if (!running && !unfinished) return;

    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let since = Date.now();
    let lost = 0;
    let same = 0;
    const refresh = () => startTransition(() => router.refresh());
    const check = async () => {
      const answer = document.hidden ? null : await ask<Progress>({ action: "analyzed" });
      if (stopped) return;
      if (answer && "error" in answer) {
        // 한 번 끊긴 것일 수 있다. 이어서 못 받으면 서버가 꺼졌거나 로그인이 풀린 것이다.
        if (++lost >= PATIENCE) return;
      } else if (answer) {
        lost = 0;
        if (answer.done !== done && same < PATIENCE) {
          same++;
          refresh();
        } else if (!answer.running) {
          if (!unfinished || tries.current >= RECHECK.length) return;
          if (Date.now() - since >= RECHECK[tries.current]) {
            tries.current++;
            since = Date.now();
            refresh();
          }
        }
      }
      timer = setTimeout(check, answer && "running" in answer && answer.running ? INTERVAL : IDLE);
    };
    timer = setTimeout(check, INTERVAL);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [router, running, done, at, unfinished]);

  // 숨긴 사이에 다른 PC가 모은 기록이 있을 수 있다. 수집은 하지 않는다.
  useEffect(() => {
    let hidden = document.hidden;
    const look = () => {
      if (hidden && !document.hidden) startTransition(() => router.refresh());
      hidden = document.hidden;
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [router]);
  return null;
}
