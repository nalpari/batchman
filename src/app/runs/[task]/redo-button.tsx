"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { RedoResult } from "@/lib/analyze";
import { ask } from "../../aws-login";
import { Busy } from "../../busy";
import styles from "./cause.module.css";

// 서버가 준 이름으로 찾으므로 객체 대신 Map을 쓴다.
const WHY = new Map([
  ["running", "이 실행은 이미 분석하는 중입니다. 끝나면 화면에 나옵니다."],
  ["missing", "분석할 수 없는 실행입니다. 새로고침해 확인하세요."],
  ["busy", "이 PC가 다른 실행을 분석하는 중입니다. 끝난 뒤 다시 누르세요."],
  ["blocked", "고른 AI를 쓸 수 없습니다. 설정의 AI 모델에서 확인하세요."],
  ["setup", "배치 설정에 빠진 것이 있습니다. 첫 화면에서 확인하세요."],
  ["unread", "배치 설정을 읽지 못했습니다. 잠시 뒤에 다시 누르세요."],
  ["key", "로그인한 Key가 이 환경의 AWS 계정이 아닙니다. 첫 화면에서 SSO로 로그인하세요."],
  ["aws", "AWS에 연결돼 있지 않습니다. 첫 화면에서 연결한 뒤 다시 누르세요."],
  ["account", "연결한 AWS 계정이 이 환경에 정한 계정이 아닙니다. 첫 화면에서 확인하세요."],
  ["unreachable", "AWS에 물어보지 못했습니다. 네트워크를 확인하고 다시 누르세요."],
  ["ai", "고른 AI를 쓸 수 있는지 확인하지 못했습니다. 잠시 뒤에 다시 누르세요."],
  ["sql", "Supabase의 SQL Editor에서 supabase/migrations/20261228013000_analyses.sql을 다시 실행해야 합니다."],
  ["closed", "이 환경은 앱에서 분석하지 못하게 닫혀 있습니다."],
  ["cancelled", "그사이 AWS 연결이나 고른 AI가 바뀌어 시작하지 않았습니다. 다시 누르세요."],
  ["lost", "batchman이 답하지 않습니다. 새로고침한 뒤 다시 누르세요."],
]);

/** `running`은 어느 PC든 이 실행을 다시 받는 중인지. 끝나면 `AnalysisWatch`가 화면을 새로 받는다. */
export function RedoButton({ task, env, done, running }: { task: string; env: string; done: boolean; running: boolean }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  /** 버튼이 꺼지기 전에 또 눌린 것을 막는다. */
  const asking = useRef(false);
  const busy = sending || refreshing || running;

  async function redo() {
    if (asking.current) return;
    asking.current = true;
    setSending(true);
    setError("");
    const result = await ask<RedoResult>({ action: "redo", task, env });
    asking.current = false;
    setSending(false);
    if ("skipped" in result && result.skipped === "limit") {
      return setError(`모든 PC를 합쳐 10분에 5건까지만 분석합니다. ${Math.ceil(result.retryIn / 60)}분 뒤에 다시 누르세요.`);
    }
    const reason = "skipped" in result ? result.skipped : "error" in result ? result.error : null;
    if (reason) setError(WHY.get(reason) ?? "시작하지 못했습니다. 잠시 뒤에 다시 누르세요.");
    if (!reason || reason === "running" || reason === "blocked") startRefresh(() => router.refresh());
  }

  return (
    <div className={styles.redo}>
      <button className="btn line" type="button" disabled={busy} onClick={redo}>
        {busy ? <Busy>다시 받는 중</Busy> : done ? "AI 결과 다시 받기" : "AI로 분석하기"}
      </button>
      <p>로그를 다시 읽고 AI에 물어 구독 한도를 씁니다. 배치는 실행하지 않습니다.</p>
      {error && !running && (
        <p className={styles.redoError} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
