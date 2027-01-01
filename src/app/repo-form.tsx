"use client";

import { useRouter } from "next/navigation";
import { type SubmitEvent, useState, useTransition } from "react";
import type { RepoResult } from "@/lib/repo";
import { REPO_KINDS, type RepoKind } from "@/lib/repo-client";
import { ask } from "./aws-login";
import { Busy } from "./busy";
import styles from "./settings.module.css";

const ERROR = {
  address: "저장소 주소가 아닙니다. 아래 예시처럼 적으세요.",
  notfound: "저장소를 찾지 못했습니다. 주소와 읽을 권한을 확인하세요. 비공개 GitHub 저장소는 토큰이 있어야 보입니다.",
  denied: "이 저장소의 코드를 읽을 권한이 없습니다.",
  empty: "저장소에 아직 커밋이 없습니다.",
  aws: "이 저장소의 AWS 계정에 로그인되어 있지 않습니다. 먼저 AWS에 로그인하세요.",
  token: "토큰이 거절됐습니다. 값과 만료일을 확인하세요.",
  limited: "GitHub에 물을 수 있는 횟수를 다 썼습니다. 잠시 뒤에 하거나 토큰을 넣으세요.",
  unreachable: "저장소에 연결하지 못했습니다. 네트워크를 확인하고 다시 하세요.",
  vault: "이 PC의 자격 증명 저장소를 쓰지 못해 바꾸지 않았습니다.",
  setup: "배치 설정에서 AWS 계정을 확인하지 못했습니다. 설정의 배치 설정을 확인하세요.",
  live: "라이브에만 쓰는 AWS 계정의 저장소는 연결하지 않습니다.",
  changed: "그사이 연결이 바뀌었습니다. 지금 연결을 확인하고 다시 누르세요.",
  failed: "저장소를 확인하지 못했습니다. 다시 하세요.",
  lost: "batchman이 답하지 않습니다. 새로고침한 뒤 다시 하세요.",
};
const DOING = { repo: "저장소 연결 중", "repo-off": "저장소 연결 끊는 중", "repo-code": "저장 중" };
const EXAMPLE: Record<RepoKind, string> = {
  codecommit: "https://git-codecommit.ap-northeast-2.amazonaws.com/v1/repos/sample-app",
  github: "https://github.com/sample-org/sample-app",
};

/** 이 PC에서 연결한 저장소. 토큰은 받지 않는다. */
export type Connected = { id: string; kind: RepoKind; name: string } | null;

/** 저장소를 읽지 못하는 이유. */
export type RepoProblem = keyof typeof ERROR;

/** `team`은 팀 설정에 있는 저장소의 이름, `code`는 분석할 때 코드도 보는지, `problem`은 지금 보는 저장소를 읽지 못하는 이유. */
export function RepoForm({ repo, team, code, problem }: { repo: Connected; team: string | null; code: boolean; problem?: RepoProblem }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [kind, setKind] = useState<RepoKind>(repo?.kind ?? "codecommit");
  const [error, setError] = useState<keyof typeof ERROR>();
  const [doing, setDoing] = useState("");
  const [sending, setSending] = useState(false);
  const busy = sending || refreshing;

  async function send(body: { action: keyof typeof DOING } & Record<string, unknown>) {
    setDoing(DOING[body.action]);
    setSending(true);
    setError(undefined);
    const result = await ask<RepoResult>({ ...body, id: repo?.id });
    setSending(false);
    if ("error" in result) {
      setError(result.error);
      if (result.error !== "changed") return;
    }
    startRefresh(() => router.refresh());
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const [address, token] = [...form.querySelectorAll("input")].map((input) => input.value);
    const secret = form.querySelector<HTMLInputElement>("input[type=password]");
    if (secret) secret.value = ""; // 보낸 토큰을 화면에 남기지 않는다.
    void send({ action: "repo", kind, address, token: kind === "github" ? token : "" });
  }

  return (
    <div className={styles.repo}>
      <p role="status">
        {busy ? <Busy>{doing}</Busy> : !code ? "코드를 보지 않습니다. 로그만 AI에 보냅니다." : repo ? `참조 중: ${REPO_KINDS[repo.kind]} · ${repo.name}` : team ? `참조 중: ${REPO_KINDS.codecommit} · ${team} (팀 설정)` : "연결한 저장소가 없습니다."}
      </p>
      {code && problem && !busy && (
        <p className={styles.error}>
          지금은 로그만 보고 분석합니다. {!repo && problem === "notfound" ? "팀 설정(CODE_REPO)의 저장소를 찾지 못했습니다. 이름만 적었으면 ARN으로 적어야 할 수 있습니다." : ERROR[problem]}
        </p>
      )}
      <div className={styles.switch}>
        <div>
          <b id="code">코드도 함께 보기</b>
          <button type="button" role="switch" aria-checked={code} aria-labelledby="code" aria-describedby="code-help" disabled={busy} onClick={() => send({ action: "repo-code", on: !code })} />
        </div>
        <p id="code-help">실패를 분석할 때 오류가 난 줄의 앞뒤만 비밀 값을 가려 AI에 보냅니다. 끄면 코드를 읽지도 보내지도 않습니다. 이 PC에만 적용됩니다.</p>
      </div>
      <details open={!team || repo !== null}>
        <summary>다른 저장소 쓰기</summary>
        <div className={styles.kinds} role="group" aria-label="저장소 종류">
          {(Object.keys(REPO_KINDS) as RepoKind[]).map((one) => (
            <button key={one} type="button" className={one === kind ? "btn" : "btn line"} aria-pressed={one === kind} disabled={busy} onClick={() => (setKind(one), setError(undefined))}>
              {REPO_KINDS[one]}
            </button>
          ))}
        </div>
        <form key={kind} onSubmit={submit} autoComplete="off">
          {/* name을 붙이지 않는다. 스크립트 없이 제출되어도 토큰이 주소에 실리지 않는다. */}
          <label>
            저장소 주소
            <input type="text" autoComplete="off" spellCheck={false} required disabled={busy} />
          </label>
          <code>{EXAMPLE[kind]}</code>
          {kind === "github" ? (
            <>
              <label>
                토큰 (비공개 저장소만)
                <input type="password" autoComplete="off" disabled={busy} />
              </label>
              <p>코드 읽기(Contents: Read-only) 권한만 있으면 됩니다. 이 PC의 자격 증명 저장소에 둡니다.</p>
            </>
          ) : (
            <p>AWS에 로그인한 것으로 읽습니다. 이 PC에서만 팀 설정보다 먼저 씁니다.</p>
          )}
          <div className={styles.actions}>
            <button className="btn" type="submit" disabled={busy}>
              {busy ? <Busy>확인 중</Busy> : "연결"}
            </button>
            {repo && (
              <button className="btn line" type="button" disabled={busy} onClick={() => send({ action: "repo-off" })}>
                연결 끊기
              </button>
            )}
          </div>
        </form>
      </details>
      {error && (
        <p className={styles.error} role="alert">
          {ERROR[error]}
        </p>
      )}
    </div>
  );
}
