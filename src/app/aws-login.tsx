"use client";

import { useRouter } from "next/navigation";
import { type SubmitEvent, useEffect, useState, useTransition } from "react";
import type { AwsStatus } from "@/lib/aws";
import type { AwsLoginResult } from "@/lib/aws-login";
import type { Env } from "@/lib/envs";
import styles from "./aws-status.module.css";
import { Busy } from "./busy";

const LABEL = {
  connected: "AWS 연결됨",
  disconnected: "AWS 연결 안 됨",
  failed: "AWS 확인 실패",
  mismatch: "다른 AWS 계정",
};

/** 답을 기다리는 동안 머리글에 보일 글. 없는 동작은 짧아 연결 상태를 그대로 둔다. */
const DOING = new Map([
  ["sso", "AWS 로그인 중"],
  ["key", "AWS 로그인 중"],
  ["disconnect", "AWS 연결 끊는 중"],
]);

const ERROR = {
  busy: "다른 AWS 로그인을 처리하는 중입니다. 잠시 뒤 다시 시도하세요.",
  "no-cli": "이 PC에 AWS CLI가 없습니다. 설치하고 batchman을 다시 켠 뒤 시도하세요.",
  "no-profile": "고른 프로필이 이 PC에 없습니다. 창을 다시 열어 고르세요.",
  timeout: "5분 안에 로그인하지 않아 멈췄습니다. 다시 시도하세요.",
  cancelled: "로그인을 그만뒀습니다.",
  refused: "AWS가 이 키를 받아들이지 않았습니다. 두 값을 확인하세요. ASIA로 시작하는 임시 키는 쓸 수 없습니다.",
  "sso-only": "이 환경은 AWS 프로필을 따로 쓰므로 Key를 받지 않습니다. SSO로 로그인하세요.",
  account: "이 환경에 정한 AWS 계정의 키인지 확인되지 않아 저장하지 않았습니다.",
  unreachable: "AWS에 물어보지 못해 키를 저장하지 않았습니다. 네트워크를 확인하고 다시 시도하세요.",
  changed: "그사이 연결이 바뀌어 끊지 않았습니다. 지금 연결을 확인하고 다시 누르세요.",
  "key-left": "저장한 키를 지우지 못해 그대로 뒀습니다. 이 PC의 자격 증명 저장소를 확인하고 다시 시도하세요.",
  failed: "처리하지 못했습니다. 다시 시도하세요.",
  lost: "batchman이 답하지 않습니다. 새로고침한 뒤 다시 시도하세요.",
};
type Failure = { error: keyof typeof ERROR };

/** 서버가 가장 오래 걸리는 Key 확인(8초)보다 넉넉하게 기다린다. SSO 로그인은 나눠 물으므로 걸리지 않는다. */
const ASK_TIMEOUT = 30_000;

export async function ask<T = AwsLoginResult>(body: object): Promise<T | { error: "lost" }> {
  try {
    const response = await fetch("/aws", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASK_TIMEOUT), // 본문을 읽는 동안에도 적용된다.
    });
    return await response.json();
  } catch {
    return { error: "lost" };
  }
}

type View = "choose" | "sso" | "key" | "forget" | "waiting";

export function AwsLogin({ env, state, method, name, id, keyLeft, otherAccount, ssoOnly, badAccount, pending }: AwsStatus & { env: Env["key"]; pending: boolean }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [open, setOpen] = useState(pending);
  const [view, setView] = useState<View>(pending ? "waiting" : "choose");
  const [profiles, setProfiles] = useState<string[]>([]);
  const [left, setLeft] = useState<{ tag: string | null; last4?: string }>();
  const [error, setError] = useState<Failure["error"]>();
  const [sending, setSending] = useState(false);
  const [action, setAction] = useState(pending ? "sso" : "");
  const busy = sending || refreshing;
  const doing = view === "waiting" ? DOING.get("sso") : busy && DOING.get(action);

  function show(next: View) {
    setError(undefined);
    setView(next);
  }

  /** 끝났으면 상태를 새로 확인하고, 실패했으면 이유를 보인다. */
  function settle(result: AwsLoginResult | Failure, back: View) {
    if ("pending" in result) return show("waiting");
    const error = "error" in result ? result.error : undefined;
    setError(error);
    setView(error && error !== "changed" ? back : "choose");
    if (error && error !== "changed") return;
    if (!error) setOpen(false);
    startRefresh(() => router.refresh());
  }

  async function send(body: { action: string } & Record<string, unknown>, back: View) {
    setAction(body.action);
    setSending(true);
    setError(undefined);
    const result = await ask(body);
    setSending(false);
    settle(result, back);
  }

  async function openSso() {
    setAction("profiles");
    setSending(true);
    const result = await ask<{ profiles: string[] }>({ action: "profiles" });
    setSending(false);
    if ("error" in result) return setError(result.error);
    setProfiles(result.profiles);
    show("sso");
  }

  /** 무엇을 지우는지 확인받도록 저장소에 남은 키를 먼저 물어본다. */
  async function openLeft() {
    setAction("left");
    setSending(true);
    const result = await ask<{ tag: string | null; last4?: string } | { error: "key-left" }>({ action: "left" });
    setSending(false);
    if ("error" in result) return setError(result.error);
    setLeft(result);
    show("forget");
  }

  function submitKey(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const [accessKeyId, secretAccessKey] = [...form.querySelectorAll("input")].map((input) => input.value);
    form.reset(); // 보낸 키를 화면에 남기지 않는다.
    void send({ action: "key", accessKeyId, secretAccessKey, env }, "key");
  }

  useEffect(() => {
    if (view !== "waiting") return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      const result = await ask({ action: "progress" });
      if (stopped) return;
      if ("pending" in result) timer = setTimeout(poll, 2_000);
      else settle(result, "choose");
    };
    timer = setTimeout(poll, 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 기다리기 시작할 때 한 번만 건다.
  }, [view]);

  const connected = state === "connected";
  const label = method ? `${method === "sso" ? "SSO" : "Key"} · ${name}` : name;
  /** 지금 연결이 아니라 전에 저장한 키를 지우는 화면. */
  const leftover = view === "forget" && method !== "key";
  const back = (
    <button className="btn line" type="button" disabled={busy} onClick={() => show("choose")}>
      뒤로
    </button>
  );

  return (
    <details className={`${styles.help} ${styles.sheet}`} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      {/* 하는 중에는 접거나 펴지 못하게 한다. 키보드로 눌러도 click이 온다. SSO 창을 기다릴 때는 오래 걸릴 수 있어 막지 않는다. */}
      <summary className={styles.status} aria-disabled={busy} aria-busy={busy || view === "waiting"} onClick={(event) => busy && event.preventDefault()}>
        <i className={connected ? styles.on : styles.off} aria-hidden="true" />
        {doing ? <Busy>{doing}</Busy> : badAccount ? "AWS 계정 설정 오류" : LABEL[state]}{" "}
        {connected && !doing && <span className={styles.profile}>({label})</span>}{" "}
        {(!doing || !busy) && <u>{doing ? "보기" : connected ? "연결 끊기" : "로그인"}</u>}
      </summary>
      <div aria-live="off">
        {view === "waiting" ? (
          <>
            <p>브라우저에 뜬 AWS 창에서 로그인을 마치세요. 끝나면 여기에 반영됩니다.</p>
            <div className={styles.actions}>
              <button className="btn line" type="button" disabled={busy} onClick={() => send({ action: "cancel" }, "choose")}>
                그만두기
              </button>
            </div>
          </>
        ) : connected || view === "forget" ? (
          <>
            <p>
              {leftover
                ? `전에 저장한 키를 지울까요?${left?.last4 ? ` (****${left.last4})` : ""}`
                : `${connected ? "AWS 연결을 끊을까요?" : "저장한 키를 지울까요?"} (${label})`}
            </p>
            <p>
              {leftover
                ? "batchman이 이 PC에 저장한 키가 있으면 지웁니다. 지금 연결은 그대로 둡니다."
                : method === "key"
                  ? "이 PC에 저장한 키를 지웁니다. 다시 쓰려면 키를 새로 입력해야 합니다."
                  : "batchman에서만 끊습니다. 이 PC의 AWS 로그인은 그대로 남습니다."}
            </p>
            <div className={styles.actions}>
              <button className="btn" type="button" disabled={busy} onClick={() => send({ action: leftover ? "forget" : "disconnect", method, name, id, tag: leftover ? left?.tag : undefined }, view)}>
                {connected && !leftover ? "연결 끊기" : "키 지우기"}
              </button>
              <button className="btn line" type="button" disabled={busy} onClick={() => (view === "forget" ? show("choose") : setOpen(false))}>
                취소
              </button>
            </div>
          </>
        ) : view === "sso" ? (
          profiles.length ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send({ action: "sso", profile: event.currentTarget.querySelector("select")?.value, env }, "sso");
              }}
            >
              <label>
                SSO 프로필
                <select defaultValue={name && profiles.includes(name) ? name : profiles[0]} disabled={busy} autoFocus>
                  {profiles.map((profile) => (
                    <option key={profile}>{profile}</option>
                  ))}
                </select>
              </label>
              <p>로그인을 누르면 브라우저에 AWS 로그인 창이 뜹니다.</p>
              <div className={styles.actions}>
                <button className="btn" type="submit" disabled={busy}>
                  {busy ? <Busy>로그인 중</Busy> : "로그인"}
                </button>
                {back}
              </div>
            </form>
          ) : (
            <>
              <p>이 PC에 SSO 프로필이 없습니다.</p>
              <p>
                AWS CLI를 설치하고 터미널에서 이 명령으로 프로필을 만든 뒤 다시 여세요.
                <code>aws configure sso</code>
              </p>
              <div className={styles.actions}>{back}</div>
            </>
          )
        ) : view === "key" && !ssoOnly ? (
          <form onSubmit={submitKey} autoComplete="off">
            {/* name을 붙이지 않는다. 스크립트 없이 제출되어도 키가 주소에 실리지 않는다. */}
            <label>
              Access Key ID
              <input type="password" autoComplete="off" required disabled={busy} autoFocus />
            </label>
            <label>
              Secret Access Key
              <input type="password" autoComplete="off" required disabled={busy} />
            </label>
            <p>AWS가 받아들이면 이 PC의 자격 증명 저장소에 저장합니다.</p>
            <div className={styles.actions}>
              <button className="btn" type="submit" disabled={busy}>
                {busy ? <Busy>로그인 중</Busy> : "로그인"}
              </button>
              {back}
            </div>
          </form>
        ) : (
          <>
            {state === "failed" ? (
              <p>AWS에 물어보지 못해 연결됐는지 알 수 없습니다. 네트워크를 확인하고 새로고침하세요.</p>
            ) : badAccount ? (
              <p>.env.local의 BATCH_{env.toUpperCase()}_ACCOUNT 값이 12자리 숫자가 아닙니다. 고치고 batchman을 다시 켜세요.</p>
            ) : state === "mismatch" ? (
              <p>연결한 AWS 계정이 이 환경에 정한 계정(BATCH_{env.toUpperCase()}_ACCOUNT)과 다릅니다. 프로필을 확인하거나 맞는 계정으로 로그인하세요.</p>
            ) : (
              <p>
                {otherAccount
                  ? "이 환경은 다른 AWS 계정이라 저장한 Key로는 볼 수 없습니다. SSO로 로그인하세요."
                  : ssoOnly
                    ? "이 환경은 AWS 프로필을 따로 쓰므로 SSO로만 로그인합니다."
                    : "AWS에 로그인할 방법을 고르세요."}
              </p>
            )}
            {label && <p>지금 설정: {label}</p>}
            <div className={styles.actions}>
              <button className="btn" type="button" disabled={busy} onClick={openSso}>
                SSO 로그인
              </button>
              {!ssoOnly && (
                <button className="btn" type="button" disabled={busy} onClick={() => show("key")}>
                  Key 로그인
                </button>
              )}
              {/* 통하지 않게 된 키도 지울 수 있어야 한다. */}
              {method === "key" && (
                <button className="btn line" type="button" disabled={busy} onClick={() => show("forget")}>
                  저장한 키 지우기
                </button>
              )}
            </div>
          </>
        )}
        {keyLeft && view === "choose" && (
          <>
            <p>전에 저장한 키가 이 PC에 남아 있을 수 있습니다.</p>
            <div className={styles.actions}>
              <button className="btn line" type="button" disabled={busy} onClick={openLeft}>
                남은 키 지우기
              </button>
            </div>
          </>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {ERROR[error]}
          </p>
        )}
      </div>
    </details>
  );
}
