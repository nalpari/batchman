"use client";

import Image from "next/image";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createClient } from "@/lib/supabase/client";
import styles from "./login.module.css";

type Returned = "ready" | "cancelled" | "denied" | "signedout";

const STATE: Record<
  Returned | "loading",
  { label: string; notice?: { title: string; body: string; ok?: boolean } }
> = {
  ready: { label: "Google 계정으로 로그인" },
  loading: { label: "Google로 이동하는 중" },
  signedout: {
    label: "Google 계정으로 로그인",
    notice: { title: "로그아웃했습니다", body: "다시 보려면 로그인하세요.", ok: true },
  },
  cancelled: {
    label: "Google 계정으로 로그인",
    notice: {
      title: "로그인을 마치지 못했습니다",
      body: "Google 창을 닫았거나 연결이 끊겼습니다. 다시 시도해 주세요.",
    },
  },
  denied: {
    label: "다른 Google 계정으로 로그인",
    notice: {
      title: "이 계정은 들어올 수 없습니다",
      body: "허용된 계정으로 다시 로그인하거나 관리자에게 권한을 요청하세요.",
    },
  },
};

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
const hashHasError = () => new URLSearchParams(window.location.hash.slice(1)).has("error");

export function Login({ returned }: { returned: Returned }) {
  const [loading, setLoading] = useState(false);
  // `#error=...`는 서버에 오지 않고, 리다이렉트를 거쳐도 주소에 남아 여기까지 온다.
  const hashError = useSyncExternalStore(subscribeHash, hashHasError, () => false);

  // 뒤로 가기로 돌아오면 브라우저가 떠날 때의 화면을 되살려 "이동하는 중"이 남는다.
  useEffect(() => {
    const reset = () => setLoading(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  const state = loading ? "loading" : returned === "ready" && hashError ? "cancelled" : returned;
  const { label, notice } = STATE[state];

  async function signIn() {
    if (loading) return;
    setLoading(true);
    const { error } = await createClient().auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        // 없으면 Google이 방금 거절된 계정으로 바로 다시 로그인시킬 수 있다.
        queryParams: { prompt: "select_account" },
      },
    });
    if (error) setLoading(false);
  }

  return (
    <main
      className={`${styles.main} ${notice && !notice.ok ? styles.bad : ""}`}
      data-state={state}
    >
      <div className={styles.left}>
        <h1>
          지난밤 배치,
          <br />다 돌았을까요?
        </h1>
        <p className={styles.sub}>
          로그인하면 실행 결과와 멈춘 이유, 고치는 순서를 볼 수 있습니다.
        </p>
        <div
          className={`${styles.error} ${notice?.ok ? styles.ok : ""}`}
          role="alert"
          hidden={!notice}
        >
          {notice && (
            <>
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <circle cx="9" cy="9" r="9" fill="currentColor" />
                <path
                  d={notice.ok ? "M5 9.2l2.8 2.8L13 6.5" : "M9 4.5v5M9 12.2v1.3"}
                  fill="none"
                  stroke="#fff"
                  strokeWidth="2"
                />
              </svg>
              <span>
                <b>{notice.title}</b>
                {notice.body}
              </span>
            </>
          )}
        </div>
        <button className={styles.google} type="button" aria-disabled={loading} onClick={signIn}>
          <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          </svg>
          <span className={styles.wait} aria-hidden="true" />
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <div className={styles.object} aria-hidden="true">
        <Image
          src="/login/key.webp"
          alt=""
          width={1000}
          height={1000}
          sizes="(max-width: 860px) 340px, 50vw"
          loading="eager"
        />
        <Image
          className={styles.red}
          src="/login/key-fail.webp"
          alt=""
          width={1000}
          height={1000}
          sizes="(max-width: 860px) 340px, 50vw"
          loading="eager"
        />
      </div>
    </main>
  );
}
