"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useEffectEvent, useRef, useState } from "react";
import { type AiChoice, type AiId, AIS, choose, type Effort, modelName, modelOf } from "@/lib/ai-models";
import type { AiState } from "@/lib/ai-programs";
import type { aiSettings, saveAi } from "@/lib/analyze";
import type { RepoResult } from "@/lib/repo";
import { type Section, useSettingsStore } from "@/lib/settings-store";
import { AI_MARKS } from "./ai-marks";
import { ask, ENV_SQL } from "./aws-login";
import { Busy } from "./busy";
import { type Connected, RepoForm, type RepoProblem } from "./repo-form";
import styles from "./settings.module.css";

const SECTIONS: [Section, string][] = [
  ["ai", "AI 모델"],
  ["repo", "코드 저장소"],
  ["batch", "배치 설정"],
  ["about", "정보"],
];
const STATE: Record<AiState | "checking", string> = { ok: "사용 가능", install: "설치 필요", login: "로그인 필요", unknown: "확인 못 함", checking: "확인 중" };
const DEPTH: Record<Effort, string> = { low: "낮음", medium: "보통", high: "높음" };
const subscribe = (program: string) => `이 PC에서 ${program}에 구독 계정으로 로그인한 뒤 다시 확인하세요. API 키로 로그인한 것은 쓰지 않습니다.`;
/** 설치하거나 로그인할 프로그램. 뒤에 조사를 붙여 둔다. */
const TODO: Record<AiId, Record<"install" | "login", string>> = {
  claude: { install: "이 PC에 Claude Code를 설치한 뒤 다시 확인하세요.", login: subscribe("Claude Code") },
  gpt: { install: "이 PC에 Codex를 설치한 뒤 다시 확인하세요.", login: subscribe("Codex") },
  gemini: { install: "이 PC에 Antigravity CLI를 설치한 뒤 다시 확인하세요.", login: subscribe("Antigravity") },
  grok: { install: "이 PC에 Grok CLI를 설치한 뒤 다시 확인하세요.", login: subscribe("Grok CLI") },
};
const FAILED = {
  choice: "고를 수 없는 모델이라 저장하지 않았습니다. 새로고침한 뒤 다시 고르세요.",
  changed: "그사이 모델이 바뀌어 생각 깊이를 저장하지 않았습니다. 지금 모델을 확인하고 다시 고르세요.",
  failed: "저장하지 못했습니다. 다시 고르세요.",
  lost: "답을 받지 못해 저장된 값을 다시 읽었습니다. 맞는지 확인하세요.",
  unsure: "batchman이 답하지 않아 저장됐는지 알 수 없습니다. 새로고침해 확인하세요.",
};

type Ai = ReturnType<typeof aiSettings>;
type Value = { choice: AiChoice | null; auto: boolean };
type Props = {
  ai: Ai;
  repo: Connected;
  /** 팀 설정에 있는 저장소의 이름. */
  team: string | null;
  /** 분석할 때 코드도 보는지. */
  code: boolean;
  /** 배치 설정의 표가 없거나 읽지 못했으면 그 이유. */
  envProblem: "sql" | "unread" | null;
  /** 환경마다 빠진 항목의 이름. 값은 넘기지 않는다. `note`는 빠진 것이 없을 때 "준비됨" 대신 보일 글. */
  envs: { name: string; missing: string[]; note?: string }[];
  version: string;
};

/** 분석이 막힌 자리에서 설정의 AI 모델을 여는 버튼. */
export function OpenSettings({ blocked }: { blocked: NonNullable<Ai["blocked"]> }) {
  const open = useSettingsStore((state) => state.open);
  return (
    <button className="btn line" type="button" onClick={() => open("ai")}>
      {blocked === "nochoice" ? "AI를 골라 주세요" : "AI 설정 열기"}
    </button>
  );
}

export function Settings({ ai, repo, team, code, envProblem, envs, version }: Props) {
  const router = useRouter();
  const section = useSettingsStore((state) => state.section);
  const open = useSettingsStore((state) => state.open);
  const close = useSettingsStore((state) => state.close);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  /** 화면에 보이는 값. 저장되기 전에 먼저 바꾼다. */
  const [value, setValue] = useState<Value>({ choice: ai.choice, auto: ai.auto });
  const [company, setCompany] = useState<AiId>(ai.choice?.ai ?? "claude");
  const [states, setStates] = useState<Partial<Record<AiId, AiState | "checking">>>({});
  const [error, setError] = useState<keyof typeof FAILED>();
  const [repoProblem, setRepoProblem] = useState<RepoProblem>();
  /** 서버에서 마지막으로 확인한 값. */
  const saved = useRef(value);
  /** 차례를 기다리는 저장과 조회. 한 줄로 세워, 늦게 온 답이 새 값을 덮지 않게 한다. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** 아직 답을 받지 못한 저장의 수. 남아 있으면 고른 값을 그대로 보인다. */
  const waiting = useRef(0);
  const refresh = () => startTransition(() => router.refresh());

  const show = () => {
    if (!waiting.current) setValue(saved.current);
  };
  /** 저장된 값을 다시 읽는다. 읽었으면 true. */
  async function load() {
    const now = await ask<Ai>({ action: "ai" });
    const read = "auto" in now;
    if (read) saved.current = { choice: now.choice, auto: now.auto };
    show();
    return read;
  }

  /** `change`만 보낸다. 다른 탭에서 바꾼 나머지를 이 탭의 옛 값으로 되돌리지 않는다. 저장한 뒤에는 서버의 값을 보인다. */
  function save(next: Value, change: { choice: AiChoice } | { depth: AiChoice } | { auto: boolean }) {
    waiting.current++;
    setValue(next);
    setError(undefined);
    queue.current = queue.current.then(async () => {
      const result = await ask<ReturnType<typeof saveAi>>({ action: "ai-save", ...change });
      waiting.current--;
      if ("error" in result) {
        const read = await load();
        setError(result.error === "lost" && !read ? "unsure" : result.error);
        if (result.error === "failed") return;
      } else {
        saved.current = { choice: result.choice, auto: result.auto };
        show();
      }
      refresh();
    });
  }

  /** `again`은 사람이 누른 것. 막힌 것이 풀렸는지 화면을 새로 받는다. */
  async function check(id: AiId, again: boolean) {
    const result = await ask<{ state: AiState }>({ action: "ai-check", ai: id, again });
    const state = "state" in result ? result.state : "unknown";
    setStates((now) => ({ ...now, [id]: state }));
    // 열 때의 확인으로도 설치나 로그인 문제는 풀린다.
    if (again || (state === "ok" && id === value.choice?.ai && (ai.blocked === "install" || ai.blocked === "login"))) refresh();
  }

  function recheck() {
    setStates((now) => ({ ...now, [company]: "checking" }));
    void check(company, true);
  }

  /** 다른 탭에서 바꿨을 수 있어 열 때와 이 탭으로 돌아올 때 다시 읽는다. */
  const reread = useEffectEvent(() => {
    queue.current = queue.current.then(load);
  });
  /** 전에 본 상태를 그대로 두고 뒤에서 확인한다. */
  const look = useEffectEvent(() => {
    for (const { id } of AIS) void check(id, false);
  });
  const opened = section !== null;
  useEffect(() => {
    if (!opened) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    // `next dev`가 effect를 두 번 돌려도 한 번만 확인한다.
    const timer = setTimeout(() => {
      reread();
      look();
    });
    const back = () => reread();
    window.addEventListener("focus", back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", back);
    };
  }, [opened]);

  /** 보는 저장소를 읽을 수 있는지는 그 항목을 볼 때 확인한다. */
  const watched = section === "repo" && code && (repo?.id ?? team);
  useEffect(() => {
    if (!watched) return;
    let left = false;
    const timer = setTimeout(async () => {
      const result = await ask<RepoResult>({ action: "repo-check" });
      if (!left) setRepoProblem("error" in result ? result.error : undefined);
    });
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [watched]);

  function closed() {
    // 적던 토큰을 화면에 남기지 않는다.
    for (const input of dialog.current?.querySelectorAll<HTMLInputElement>("input[type=password]") ?? []) input.value = "";
    close();
    button.current?.focus();
  }

  const { choice, auto } = value;
  const pick = (choice: AiChoice) => save({ choice, auto }, { choice });
  const deepen = (depth: AiChoice) => save({ choice: depth, auto }, { depth });
  const { models } = AIS.find(({ id }) => id === company)!;
  const state = states[company] ?? "checking";
  const problem = state === "install" || state === "login" ? state : null;
  const limited = ai.blocked === "limit" && company === choice?.ai;
  const efforts = choice?.ai === company ? (modelOf(choice.ai, choice.model)?.efforts ?? []) : [];
  const depth = choice?.effort ? efforts.indexOf(choice.effort) : -1;

  return (
    <>
      <button ref={button} type="button" className={styles.open} aria-haspopup="dialog" onClick={() => open("ai")}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 2h4l.7 2.6 2 .95 2.6-.85 2 3.5-1.9 1.9v3.8l1.9 1.9-2 3.5-2.6-.85-2 .95L14 22h-4l-.7-2.6-2-.95-2.6.85-2-3.5 1.9-1.9v-3.8L2.7 8.2l2-3.5 2.6.85 2-.95Z" />
          <circle cx="12" cy="12" r="3.4" />
        </svg>
        설정
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby="settings" onClose={closed}>
        <header>
          <h2 id="settings">설정</h2>
          <button type="button" className={styles.close} onClick={() => dialog.current?.close()}>
            닫기
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <path d="M3 3l12 12M3 15 15 3" />
            </svg>
          </button>
        </header>
        <div className={styles.layout}>
          <nav aria-label="설정 항목">
            {SECTIONS.map(([id, name]) => (
              <button key={id} type="button" aria-current={id === section ? "true" : undefined} onClick={() => open(id)}>
                {name}
              </button>
            ))}
          </nav>
          <div className={styles.content}>
            <section hidden={section !== "ai"}>
              <div className={styles.heading}>
                <h3>AI 모델</h3>
                <span role="status">{choice ? modelName(choice) : "아직 고르지 않음"}</span>
              </div>
              <div className={styles.picker}>
                <div className={styles.companies} role="group" aria-label="AI 회사">
                  {AIS.map(({ id, name }) => (
                    <button key={id} type="button" aria-pressed={id === company} onClick={() => setCompany(id)}>
                      {AI_MARKS[id]}
                      <span>{name}<small>{STATE[states[id] ?? "checking"]}</small></span>
                    </button>
                  ))}
                </div>
                <div className={styles.options}>
                  {company === "grok" && <p>한 번 분석하는 데 1~2분 걸리고 무료 한도가 적습니다. Cursor 계정으로 로그인했다면 자동 실행이 약관에 어긋날 수 있습니다.</p>}
                  {limited && <p className={styles.error}>이 AI의 구독 한도가 찼습니다. 다른 AI를 고르거나, 한도가 풀린 뒤 다시 확인하세요.</p>}
                  {problem ? (
                    <div className={styles.todo}>
                      <h4>{STATE[problem]}</h4>
                      <p>{TODO[company][problem]}</p>
                    </div>
                  ) : (
                    <>
                      {state === "unknown" && <p>지금 쓸 수 있는지 확인하지 못했습니다. 네트워크를 확인하고 다시 확인하세요.</p>}
                      <div role="group" aria-label="모델">
                        {models.map(({ id, name }) => {
                          const chosen = choice?.ai === company && choice.model === id;
                          return (
                            <button key={id} type="button" aria-pressed={chosen} onClick={() => pick(choose(company, id, choice?.effort))}>
                              {name}
                              {chosen && (
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                  <path d="m4 12 5 5L20 6" />
                                </svg>
                              )}
                            </button>
                          );
                        })}
                      </div>
                      {choice && depth >= 0 && (
                        <label className={styles.depth}>
                          <span>
                            생각 깊이 <output>{DEPTH[efforts[depth]]}</output>
                          </span>
                          <input
                            type="range"
                            aria-label="생각 깊이"
                            min={0}
                            max={efforts.length - 1}
                            step={1}
                            value={depth}
                            aria-valuetext={DEPTH[efforts[depth]]}
                            style={{ "--amount": `${(depth / (efforts.length - 1)) * 100}%` } as React.CSSProperties}
                            onChange={({ currentTarget }) => deepen({ ...choice, effort: efforts[Number(currentTarget.value)] })}
                          />
                          <span className="dim" aria-hidden="true">
                            <span>{DEPTH[efforts[0]]}</span>
                            <span>{DEPTH[efforts.at(-1)!]}</span>
                          </span>
                        </label>
                      )}
                    </>
                  )}
                </div>
              </div>
              {error && (
                <p className={styles.error} role="alert">
                  {FAILED[error]}
                </p>
              )}
              <div className={styles.auto}>
                <div>
                  <b id="auto">실패한 배치 자동 분석</b>
                  <button type="button" role="switch" aria-checked={auto} aria-labelledby="auto" aria-describedby="auto-help" onClick={() => save({ choice, auto: !auto }, { auto: !auto })} />
                </div>
                <p id="auto-help">배치가 실패하면 고른 AI가 원인을 미리 찾아 둡니다. 내 AI 구독 한도를 씁니다.</p>
              </div>
              <div className={styles.foot}>
                <p>가린 로그와 관련 코드 일부를 고른 회사에 보냅니다. 학습에 쓰는지는 그 AI 계정의 설정을 따릅니다.</p>
                <button className="btn line" type="button" disabled={state === "checking"} onClick={recheck}>
                  {state === "checking" ? <Busy>확인 중</Busy> : "다시 확인"}
                </button>
              </div>
            </section>
            <section hidden={section !== "repo"}>
              <h3>코드 저장소</h3>
              <RepoForm key={repo?.id} repo={repo} team={team} code={code} problem={repoProblem} />
            </section>
            <section hidden={section !== "batch"}>
              <h3>배치 설정</h3>
              {envProblem === "sql" ? (
                <p>
                  배치 설정의 표가 아직 없습니다. 관리자가 Supabase의 SQL Editor에서 이 파일을 실행해야 합니다.
                  <code>{ENV_SQL}</code>
                </p>
              ) : envProblem === "unread" ? (
                <p>배치 설정을 읽지 못했습니다. 네트워크를 확인하고 새로고침하세요.</p>
              ) : (
                <dl>
                  {envs.map(({ name, missing, note }) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>
                        {missing.length === 0 ? (
                          (note ?? "준비됨")
                        ) : (
                          <>
                            <b>빠진 항목</b>
                            {missing.map((one) => (
                              <span key={one}>{one}</span>
                            ))}
                          </>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
            <section hidden={section !== "about"}>
              <h3>정보</h3>
              <dl>
                <div>
                  <dt>현재 버전</dt>
                  <dd>{version}</dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
      </dialog>
    </>
  );
}
